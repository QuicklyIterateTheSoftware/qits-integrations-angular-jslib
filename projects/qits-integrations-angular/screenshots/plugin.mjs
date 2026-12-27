/**
 * The Vitest plugin that records, during a browser run, every reference screenshot a
 * `toMatchScreenshot` call resolves, per spec file. The run is the source of truth: a name made in
 * a loop, an `it.each` table or a template string is recorded exactly as Vitest resolves it.
 *
 * It wraps `browser.expect.toMatchScreenshot.resolveScreenshotPath` (Vitest's default, or the
 * app's own), which Vitest calls on the Node side for every comparison, and adds a reporter that
 * writes the record when the run ends.
 *
 * With the `freezes` option it also writes the screenshot freezes (ticket qits-1947,
 * `freezes.mjs`): it registers the browser commands `freezeScreenshots()` sends them to (in its
 * Vite `config` hook, see there), and the
 * same reporter writes them at the end of the run. The outcomes `recordOutcomes()` sends after each
 * test (`qitsOutcomes`, ticket qits-2003) go into the same manifest. `qitsColorScheme` (ticket
 * qits-2083) emulates `prefers-color-scheme` for `freezeScreenshots({ colorSchemes })`, and
 * `qitsOfflineOptOut` (ticket qits-2151) takes a spec's `offlineShotsNotTaken()`.
 *
 * With the `refs` option (ticket qits-3418) a reference may be in the working tree only as its hash,
 * `<refs>/<path of the reference>.ref` (`sha256:<hex> <bytes>`, written by `qits artifacts baselines
 * push`), so a run needs no download of the baselines first. See {@link matchByHash}.
 *
 * With `refs` and `QITS_BASELINES_CHANGED_ONLY=true` (ticket qits-5506) a run writes no picture and no
 * freeze whose bytes their `.ref` names already.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { platform } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  CHANGED_ONLY_ENV,
  DEFAULT_RECORD,
  DEFAULT_SCREENSHOT_DIRECTORY,
  RECORD_VERSION,
  REF_SUFFIX,
  fileHash,
  isRefOf,
  readRef,
  toPosix,
  unchangedFreezesPath,
} from './record.mjs';
import {
  FREEZE_COLOR_SCHEME_COMMAND,
  RESET_COLOR_SCHEME,
  FREEZE_COMMAND,
  FREEZE_ROUTES_COMMAND,
  OFFLINE_OPT_OUT_COMMAND,
  OUTCOMES_COMMAND,
  SHOT_BOX_COMMAND,
  freezeWriter,
} from './freezes.mjs';

/** Vitest's own default (`@vitest/browser`, `defaultOptions.resolveScreenshotPath`). */
const vitestDefault = ({
  arg,
  ext,
  root,
  screenshotDirectory,
  testFileDirectory,
  testFileName,
  browserName,
}) =>
  resolve(
    root,
    testFileDirectory,
    screenshotDirectory,
    testFileName,
    `${arg}-${browserName}-${platform()}${ext}`,
  );

/**
 * The `qitsColorScheme` command (ticket qits-2083): emulates `prefers-color-scheme` on the page the
 * tests run in, `'light'` or `'dark'`, or resets it with `'reset'` ({@link RESET_COLOR_SCHEME}).
 * Not with `null`: Vitest 5's browser tester reads `"selector" in args[0]` of every command whose
 * first argument is an object, and `typeof null` is `'object'`, so a `null` throws a `TypeError` in
 * the browser before it is sent. Vitest 4 sends it; refusing it here keeps the Vitest 4 runs
 * (`vitest-run.test.mjs`) a guard for Vitest 5. Only the Playwright provider has a `page` with
 * `emulateMedia` (in Vitest 4 and 5 alike); any other fails the shot naming the fix.
 */
export async function emulateColorScheme(context, scheme) {
  if (scheme !== RESET_COLOR_SCHEME && scheme !== 'light' && scheme !== 'dark') {
    throw new Error(
      `screenshot freezes: ${FREEZE_COLOR_SCHEME_COMMAND} takes 'light', 'dark' or ` +
        `'${RESET_COLOR_SCHEME}', not ${JSON.stringify(scheme)}` +
        (scheme === null ? " (Vitest 5's browser tester throws on a null command argument)." : '.'),
    );
  }
  const page = context?.page;
  if (!page || typeof page.emulateMedia !== 'function') {
    throw new Error(
      `screenshot freezes: freezeScreenshots({ colorSchemes }) emulates prefers-color-scheme ` +
        `through Playwright, but the browser provider${context?.provider?.name ? ` '${context.provider.name}'` : ''} ` +
        'has no page to emulate it on. Use the playwright provider (@vitest/browser-playwright), ' +
        'or drop the colorSchemes option.',
    );
  }
  await page.emulateMedia({ colorScheme: scheme === RESET_COLOR_SCHEME ? null : scheme });
  return null;
}

const WRAPPED = Symbol.for('qits.screenshotReferences.wrapped');
const HASHED = Symbol.for('qits.screenshotReferences.hashed');

/** Vitest's browser command behind `toMatchScreenshot`, and the one it captures with. */
export const MATCHER_COMMAND = '__vitest_screenshotMatcher';
const CAPTURE_COMMAND = '__vitest_takeScreenshot';

/** Vitest's own defaults for a capture (`@vitest/browser`, `defaultOptions`). */
const DEFAULT_MATCHER_OPTIONS = {
  comparatorName: 'pixelmatch',
  screenshotOptions: {
    animations: 'disabled',
    caret: 'hide',
    fullPage: false,
    maskColor: '#ff00ff',
    omitBackground: false,
    scale: 'device',
  },
  screenshotDirectory: DEFAULT_SCREENSHOT_DIRECTORY,
};

const isPlainObject = (value) =>
  value !== null &&
  typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

/** Vitest's `deepMerge`: plain objects merge key by key, everything else replaces. */
function deepMerge(target, ...sources) {
  for (const source of sources) {
    if (!isPlainObject(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (isPlainObject(value))
        target[key] = deepMerge(isPlainObject(target[key]) ? target[key] : {}, value);
      else target[key] = value;
    }
  }
  return target;
}

/** Vitest's `sanitize` of a screenshot name (`@vitest/browser`). */
function sanitize(input, keepPaths) {
  if (!keepPaths) {
    return input
      .replace(/\s+/g, '-')
      .replace(/[^\w-]+/g, '')
      .replace(/-{2,}/g, '-');
  }
  return input
    .split('/')
    .map((part) => sanitize(part, false))
    .join('/');
}

/** Playwright's `enclosingIntRect`: the whole pixels an element's box covers. */
function wholePixels({ x, y, width, height }) {
  const left = Math.floor(x + 1e-3);
  const top = Math.floor(y + 1e-3);
  return {
    x: left,
    y: top,
    width: Math.ceil(x + width - 1e-3) - left,
    height: Math.ceil(y + height - 1e-3) - top,
  };
}

/** Playwright page → the box of the shot about to be taken: `{ name, box }`. */
const shotBoxes = new WeakMap();

/**
 * The `qitsShotBox` command: where the element of the shot `name` lies in the test page, which
 * `freezeScreenshots()` knows at once and Playwright takes two round trips to find out. Named, so a
 * box can only ever serve its own shot.
 */
export function setShotBox(context, name, box) {
  if (context?.page) shotBoxes.set(context.page, { name, box });
  return null;
}

/** Playwright page → its DevTools session, one for all captures; `null` where there is none. */
const devtools = new WeakMap();

function devtoolsOf(page) {
  if (!devtools.has(page)) {
    // Only Chromium has one; any other browser rejects.
    const session = Promise.resolve()
      .then(() => page.context().newCDPSession(page))
      .catch(() => null);
    devtools.set(page, session);
  }
  return devtools.get(page);
}

/**
 * The bytes of one capture of an element that lies whole inside the page's viewport, or `null` when
 * this cannot take it (not Chromium through Playwright, a shot with options of its own, an element
 * that is larger, scrolled away or not drawn); Vitest's own capture command takes that one.
 *
 * It is the DevTools call Playwright's own screenshot ends in, with the same clip, without what
 * Playwright does around it (qits-5204): waiting until the element has the same box in two frames,
 * scrolling it into view, and a style sheet put into the page and taken out again. The page has
 * settled before the shot (`freezeScreenshots()`). The caller keeps the bytes only when their hash
 * is the reference's, so a capture that came too early, or that needed that style sheet, can only
 * miss and be taken again by Vitest, never pass.
 */
async function captureInView(context, name, element, screenshotOptions) {
  const page = context.page;
  if (typeof page?.context !== 'function' || typeof page.viewportSize !== 'function') return null;
  if (!element?.selector || typeof context.iframe?.locator !== 'function') return null;
  const { mask, style, omitBackground, scale } = screenshotOptions;
  if (mask || style || omitBackground || scale !== 'device') return null;
  const viewport = page.viewportSize();
  const given = shotBoxes.get(page);
  shotBoxes.delete(page);
  const box =
    given?.name === name ? given.box : await context.iframe.locator(element.selector).boundingBox();
  if (!viewport || !box || !(box.width > 0 && box.height > 0)) return null;
  const clip = { ...wholePixels(box), scale: 1 };
  const inView =
    clip.x >= 0 &&
    clip.y >= 0 &&
    clip.x + clip.width <= viewport.width &&
    clip.y + clip.height <= viewport.height;
  const session = inView ? await devtoolsOf(page) : null;
  if (!session) return null;
  const { data } = await session.send('Page.captureScreenshot', {
    format: 'png',
    clip,
    captureBeyondViewport: false,
  });
  return Buffer.from(data, 'base64');
}

/**
 * The hash fast path of `toMatchScreenshot` (ticket qits-3418), for a reference that is in the
 * working tree only as its `.ref`. Vitest's matcher needs the old image: it reads the reference
 * file and, when the first capture is byte-identical to it, passes with that one capture. Without
 * the file it captures until two captures agree, and writes the second. This does what Vitest does
 * with the file, from the hash: one capture with the options Vitest would use; when its SHA-256 and
 * size are the ones the `.ref` names, those are the reference's bytes, so it writes them as the
 * reference file and passes, as Vitest's byte-identical match does. Anything else returns `null`
 * and Vitest's own matcher runs as if this did not exist: a reference file already there, no
 * `.ref`, another comparator, or a capture with other bytes (a changed page, which Vitest then
 * captures and compares or writes as always). So the fast path never passes a shot Vitest would not
 * pass, and a missed fast path costs one capture.
 *
 * With `changedOnly` (ticket qits-5506) a capture with the reference's bytes passes without being
 * written: the store holds them.
 */
export async function matchByHash(
  context,
  name,
  testName,
  options,
  refs,
  { changedOnly = false } = {},
) {
  const project = context?.project;
  const testPath = context?.testPath;
  if (!project || !testPath || typeof context.triggerCommand !== 'function') return null;
  const config = project.config;
  const resolved = deepMerge(
    {},
    DEFAULT_MATCHER_OPTIONS,
    config.browser?.expect?.toMatchScreenshot ?? {},
    options ?? {},
  );
  if (resolved.comparatorName !== 'pixelmatch') return null;
  const resolveScreenshotPath = resolved.resolveScreenshotPath ?? vitestDefault;
  const root = project.serializedConfig?.root ?? config.root;
  const fromName = extname(name);
  // Vitest takes only PNG: a name's own extension is used when it is `.png`, else `png`.
  const extension = 'png';
  const path = resolveScreenshotPath({
    arg: sanitize(
      relative('/', join('/', fromName.endsWith(extension) ? basename(name, fromName) : name)),
      true,
    ),
    ext: `.${extension}`,
    platform: platform(),
    root,
    screenshotDirectory:
      config.browser?.expect?.toMatchScreenshot?.screenshotDirectory ??
      DEFAULT_SCREENSHOT_DIRECTORY,
    attachmentsDir: config.attachmentsDir ? relative(root, config.attachmentsDir) : undefined,
    testFileDirectory: relative(root, dirname(testPath)),
    testFileName: basename(testPath),
    testName: sanitize(testName ?? '', false),
    browserName: config.browser?.name,
    project,
  });
  if (existsSync(path)) return null;
  const ref = readRef(join(root, refs, `${toPosix(relative(root, path))}${REF_SUFFIX}`));
  // `UPDATE_SNAPSHOT=all`: a new or changed picture is written (see below).
  const updating = project.serializedConfig?.snapshotOptions?.updateSnapshot === 'all';
  if (ref === null && !updating) return null;
  const same = (bytes) => isRefOf(ref, bytes);
  const quick = await captureInView(context, name, options?.element, resolved.screenshotOptions);
  if (ref === null && quick === null) return null;
  let bytes = quick;
  let outcome = 'matched-immediately';
  if (!same(bytes)) {
    // Not taken, or not the reference: Vitest's own capture decides, as it did before the quick one.
    const { buffer } = await context.triggerCommand(
      CAPTURE_COMMAND,
      `${Date.now()}-${basename(path)}`,
      {
        ...resolved.screenshotOptions,
        save: false,
        element: options?.element,
        target: options?.target,
      },
    );
    bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
    if (!same(bytes)) {
      // Vitest writes a new reference once two captures in a row are equal, and decodes and compares
      // each for that, which takes several times as long (qits-5204: every picture, when the frame
      // around the pages changes). These two are in a row: with the same bytes, it is written here.
      if (!updating || quick === null || !quick.equals(bytes)) return null;
      outcome = 'update-reference';
    }
  }
  if (changedOnly && outcome === 'matched-immediately') return { pass: true, outcome };
  // Not synchronously (qits-5204): this process answers every browser page of the run, and all of them
  // stood still while a slow disk took one picture. Only the shot itself waits for its file.
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  return { pass: true, outcome };
}

/**
 * Puts {@link matchByHash} in front of Vitest's matcher on one project's browser server, once. The
 * project's own commands come before the ones every project shares, where Vitest keeps its matcher.
 */
function hashMatcherOn(project, refs, changedOnly) {
  const server = project?.browser;
  if (!server || typeof server.registerCommand !== 'function' || server[HASHED]) return;
  const vitestMatcher =
    server.commands?.[MATCHER_COMMAND] ?? server.parent?.commands?.[MATCHER_COMMAND];
  if (typeof vitestMatcher !== 'function') return;
  server[HASHED] = true;
  server.registerCommand(MATCHER_COMMAND, async (context, name, testName, options) => {
    const matched = await matchByHash(context, name, testName, options, refs, {
      changedOnly,
    });
    return matched ?? vitestMatcher(context, name, testName, options);
  });
}

/** A file passed when every test in it ran and passed: a skip or a failure leaves names unseen. */
function complete(testModule) {
  if (testModule.state() !== 'passed') return false;
  if ((testModule.errors?.() ?? []).length > 0) return false;
  for (const test of testModule.children.allTests()) {
    if (test.result().state !== 'passed') return false;
  }
  return true;
}

/** The number of tests in a module whose result is `skipped`. */
function skippedTests(testModule) {
  let skipped = 0;
  for (const test of testModule.children.allTests()) {
    if (test.result().state === 'skipped') skipped++;
  }
  return skipped;
}

/** `.only` in a module's source: it marks the module's other tests skipped, like a filter. */
function declaresOnly(testModule) {
  const flag = testModule.task?.containsOnly; // Vitest 5 rolls it up on the file
  if (typeof flag === 'boolean') return flag;
  try {
    return /\b(?:it|test|describe|suite)(?:\.\w+)*\.only\b/.test(
      readFileSync(testModule.moduleId, 'utf8'),
    );
  } catch {
    return true;
  }
}

/** Whether a run narrowed the tests inside files: `-t`, `--tags-filter`. */
function filteredByConfig(config) {
  if (!config) return false;
  return (
    !!config.testNamePattern || (Array.isArray(config.tagsFilter) && config.tagsFilter.length > 0)
  );
}

/**
 * Whether a module's freezes may be replaced by this run (ticket qits-1947): nothing failed, and
 * every test that did not pass was skipped by its own declaration. The run must not have narrowed
 * the tests inside the module (`-t`, tags, lines, ids, `.only`), because that marks the other tests
 * skipped too, and their freezes would be deleted. Unlike {@link complete}, a spec with a
 * permanent `it.skip` still freezes its passing shots.
 */
export function completeForFreezes(testModule, { filtered = false } = {}) {
  if (filtered) return false;
  const state = testModule.state();
  if (state !== 'passed' && state !== 'skipped') return false;
  if ((testModule.errors?.() ?? []).length > 0) return false;
  if (filteredByConfig(testModule.project?.config)) return false;
  if (declaresOnly(testModule)) return false;
  for (const test of testModule.children.allTests()) {
    const result = test.result();
    if (result.state === 'passed') continue;
    // With every filter ruled out, a skipped test skipped itself: `it.skip`, `it.todo`, a false
    // `skipIf`/`runIf`, `ctx.skip()`. Failed or pending (never ran) is not complete.
    if (result.state !== 'skipped') return false;
  }
  return true;
}

/**
 * @param {{ record?: string, refs?: string,
 *   freezes?: boolean | { dir?: string, routeSpecs?: RegExp, routes?: string } }} [options]
 *   `record`: the file to write, relative to the project root (default
 *   `node_modules/.cache/@qits/angular/screenshot-references.json`). `freezes`: write the screenshot
 *   freezes too, to `dir` (default `src/testing/browser/freezes`), naming the route for the specs
 *   `routeSpecs` matches (default the page and layout specs under `src/app/routes/`,
 *   `DEFAULT_ROUTE_SPECS`); `routes` is the routes directory the manifest's declared outcomes are
 *   scoped by (default `src/app/routes`). `refs`: the directory, relative to the root, with a
 *   `<path>.ref` per reference kept out of git (ticket qits-3418, such as `.baselines`); a reference
 *   that is there only as its `.ref` is then matched by hash ({@link matchByHash}).
 */
export function screenshotReferences(options = {}) {
  const recordOption = options.record ?? DEFAULT_RECORD;
  const refs = options.refs;
  const changedOnly = !!refs && process.env[CHANGED_ONLY_ENV] === 'true';
  const freezeOptions =
    options.freezes === true ? {} : options.freezes ? options.freezes : undefined;
  let freezes;
  /** spec path (relative, posix) → Set of reference paths (relative, posix) */
  const seen = new Map();
  let root;
  let screenshotDirectory = DEFAULT_SCREENSHOT_DIRECTORY;
  let reporterAdded = false;
  let vitestInstance;
  /** Module ids the run narrowed itself (a spec with lines, ids, a name pattern or tags). */
  let narrowed = new Set();

  const makeWriter = (at) =>
    freezeWriter({
      root: at,
      ...freezeOptions,
      refs,
      changedOnly,
      unchanged: unchangedFreezesPath(resolve(at, recordOption)),
    });
  /** The writer, made with the root configureVitest saw (or, failing that, the command's project's). */
  const writerFor = (context) => (freezes ??= makeWriter(root ?? context.project.config.root));
  const freezeCommands = freezeOptions && {
    [FREEZE_COMMAND]: async (context, payload) => {
      await writerFor(context).add(context.testPath, payload);
      return null;
    },
    [FREEZE_ROUTES_COMMAND]: (context, routes) => {
      writerFor(context).setRoutes(routes);
      return null;
    },
    [OUTCOMES_COMMAND]: (context, records) => {
      writerFor(context).addOutcomes(context.testPath, records);
      return null;
    },
    [FREEZE_COLOR_SCHEME_COMMAND]: emulateColorScheme,
    [SHOT_BOX_COMMAND]: setShotBox,
    [OFFLINE_OPT_OUT_COMMAND]: (context, optOut) => {
      writerFor(context).addOfflineOptOut(context.testPath, optOut);
      return null;
    },
  };

  const reporter = {
    onTestRunStart(specifications = []) {
      if (refs)
        for (const project of vitestInstance?.projects ?? [])
          hashMatcherOn(project, refs, changedOnly);
      seen.clear();
      freezes?.start();
      narrowed = new Set();
      for (const spec of specifications) {
        if (
          spec.testLines?.length ||
          spec.testIds?.length ||
          spec.testNamePattern ||
          spec.testTagsFilter
        ) {
          narrowed.add(spec.moduleId);
        }
      }
    },
    onTestRunEnd(testModules) {
      if (root === undefined) return;
      const runFiltered =
        filteredByConfig(vitestInstance?.config) ||
        filteredByConfig(vitestInstance?.configOverride);
      const forFreezes = (testModule) =>
        completeForFreezes(testModule, {
          filtered: runFiltered || narrowed.has(testModule.moduleId),
        });
      const specs = {};
      for (const testModule of testModules) {
        const spec = toPosix(relative(root, testModule.moduleId));
        const passed = complete(testModule);
        specs[spec] = {
          sha256: fileHash(testModule.moduleId),
          complete: passed,
          // Every test that did not pass skipped itself (ticket qits-2107): the orphan check judges
          // the references those tests cannot own, and leaves the rest to them.
          ...(!passed && forFreezes(testModule) ? { skipped: skippedTests(testModule) } : {}),
          references: [...(seen.get(spec) ?? [])].sort(),
        };
      }
      // The colour schemes this run's freeze payloads carried, read before the freezes are written.
      const runSchemes = freezes?.colorSchemes();
      const colorSchemes =
        runSchemes === undefined
          ? {}
          : { colorSchemes: runSchemes && runSchemes.map((scheme) => scheme.toLowerCase()) };
      const file = isAbsolute(recordOption) ? recordOption : join(root, recordOption);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        `${JSON.stringify({ version: RECORD_VERSION, screenshotDirectory, ...colorSchemes, specs }, null, 2)}\n`,
      );
      freezes?.end(testModules, forFreezes);
    },
  };

  return {
    name: 'qits:screenshot-references',
    // The freeze commands are registered in the config, before any server starts: Vitest 5 copies
    // `browser.commands` once, when it makes the browser server, and that happens before the
    // configureVitest hooks run (Vitest 4 read them later). Vite merges this into the user's
    // `test.browser.commands`, so the app's own commands stay. With the Angular builder, the
    // runnerConfig's plugins become the test project's plugins, so this runs for that project.
    config() {
      if (!freezeCommands) return undefined;
      return { test: { browser: { commands: { ...freezeCommands } } } };
    },
    configureVitest({ vitest, project }) {
      const browser = project.config.browser;
      if (!browser?.enabled) return;
      root ??= project.config.root;
      vitestInstance ??= vitest;
      if (refs) hashMatcherOn(project, refs, changedOnly);
      screenshotDirectory = browser.screenshotDirectory ?? DEFAULT_SCREENSHOT_DIRECTORY;

      browser.expect ??= {};
      const matcher = (browser.expect.toMatchScreenshot ??= {});
      const inner = matcher.resolveScreenshotPath ?? vitestDefault;
      if (!inner[WRAPPED]) {
        const wrapped = (data) => {
          const path = inner(data);
          const spec = toPosix(join(data.testFileDirectory, data.testFileName));
          const references = seen.get(spec) ?? new Set();
          references.add(toPosix(relative(data.root, path)));
          seen.set(spec, references);
          return path;
        };
        wrapped[WRAPPED] = true;
        matcher.resolveScreenshotPath = wrapped;
      }

      if (freezeCommands) {
        freezes ??= makeWriter(root);
        // Already there from config(), unless the plugin was added past the config hooks.
        browser.commands ??= {};
        for (const [name, command] of Object.entries(freezeCommands)) {
          browser.commands[name] ??= command;
        }
      }

      // Vitest builds its reporters from the resolved config after every configureVitest hook.
      if (!reporterAdded) {
        reporterAdded = true;
        vitest.config.reporters.push(reporter);
      }
    },
  };
}
