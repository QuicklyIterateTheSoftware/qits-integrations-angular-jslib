// node --test: the screenshot record, the orphan finder and the CLI, on throwaway app trees under
// <repo>/tmp (git-ignored). The plugin is driven with stand-ins for Vitest's objects here; the
// real Vitest run is in vitest-run.test.mjs (pnpm test:browser, needs Chromium).
import { after, describe, it } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { strict as assert } from 'node:assert';
import { screenshots } from '../cli.mjs';
import {
  COLOR_SCHEMES,
  FREEZE_COLOR_SCHEME_COMMAND,
  RESET_COLOR_SCHEME,
  colorSchemeGaps,
  completeForFreezes,
  NETWORKS,
  OFFLINE_OPT_OUT_COMMAND,
  OUTBOX_STATES,
  offlineGaps,
  declaredOutcomes,
  findOrphans,
  freezeFile,
  freezeSlug,
  pruneOrphans,
  readFreezeManifest,
  screenshotReferences,
} from '../index.mjs';
import { manifestText } from '../freezes.mjs';
import { DEFAULT_RECORD, fileHash } from '../record.mjs';
import { MATCHER_COMMAND, emulateColorScheme, matchByHash, setShotBox } from '../plugin.mjs';
import {
  checkedRoutes,
  forwardRoutes,
  libraryOutcomes,
  frozenMarks,
  outcomeGaps,
  pageRoutes,
  readOutcomes,
} from '../outcomes.mjs';
import {
  LIBRARY_OUTCOMES,
  REGENERATE,
  libraryOutcomesText,
} from '../../../../scripts/library-outcomes.mjs';

mkdirSync('tmp', { recursive: true });
const base = mkdtempSync(join(process.cwd(), 'tmp', 'screenshots-'));
after(() => rmSync(base, { recursive: true, force: true }));

let apps = 0;
/** A fresh app tree with `files` (path → content). */
function app(files) {
  const root = join(base, `app-${++apps}`);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const SPEC = 'src/app/card/card.browser.spec.ts';
const shot = (spec, name) => {
  const slash = spec.lastIndexOf('/');
  return `${spec.slice(0, slash)}/__screenshots__/${spec.slice(slash + 1)}/${name}-chromium-linux.png`;
};

/**
 * Writes the record a run would write: `specs` maps a spec to its references (or options), `top`
 * adds top-level fields (`colorSchemes`).
 */
function writeRecord(root, specs, path = DEFAULT_RECORD, top = {}) {
  const record = { version: 1, screenshotDirectory: '__screenshots__', ...top, specs: {} };
  for (const [spec, entry] of Object.entries(specs)) {
    const {
      references,
      complete = true,
      skipped,
      sha256 = fileHash(join(root, spec)),
    } = Array.isArray(entry) ? { references: entry } : entry;
    record.specs[spec] = {
      sha256,
      complete,
      ...(skipped === undefined ? {} : { skipped }),
      references,
    };
  }
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), JSON.stringify(record));
}

describe('findOrphans', () => {
  it('finds the references of a deleted spec without a record', () => {
    const root = app({
      [SPEC]: 'spec',
      [shot(SPEC, 'card')]: 'png',
      [shot('src/app/gone/gone.browser.spec.ts', 'a')]: 'png',
      [shot('src/app/gone/gone.browser.spec.ts', 'b')]: 'png',
    });
    const { orphans, unchecked, recordProblem } = findOrphans({ root, record: DEFAULT_RECORD });
    assert.deepEqual(
      orphans.map((o) => [o.path, o.reason, o.spec]),
      [
        [
          shot('src/app/gone/gone.browser.spec.ts', 'a'),
          'spec-gone',
          'src/app/gone/gone.browser.spec.ts',
        ],
        [
          shot('src/app/gone/gone.browser.spec.ts', 'b'),
          'spec-gone',
          'src/app/gone/gone.browser.spec.ts',
        ],
      ],
    );
    assert.deepEqual(unchecked, [{ spec: SPEC, why: 'no recorded browser run' }]);
    assert.equal(recordProblem, 'no recorded browser run');
  });

  it('finds a reference the recorded run did not ask for, and keeps the ones it did', () => {
    const root = app({
      [SPEC]: 'spec',
      [shot(SPEC, 'card')]: 'png',
      [shot(SPEC, 'card-old-name')]: 'png',
      [shot(SPEC, 'menu/open')]: 'png',
    });
    writeRecord(root, { [SPEC]: [shot(SPEC, 'card'), shot(SPEC, 'menu/open')] });
    const { orphans, unchecked } = findOrphans({ root, record: DEFAULT_RECORD });
    assert.deepEqual(orphans, [
      {
        path: shot(SPEC, 'card-old-name'),
        directory: 'src/app/card/__screenshots__',
        spec: SPEC,
        reason: 'unused',
      },
    ]);
    assert.deepEqual(unchecked, []);
  });

  it('does not judge a spec that did not pass completely, changed, or did not run', () => {
    const other = 'src/app/list/list.browser.spec.ts';
    const third = 'src/app/tree/tree.browser.spec.ts';
    const root = app({
      [SPEC]: 'spec',
      [other]: 'spec',
      [third]: 'spec',
      [shot(SPEC, 'old')]: 'png',
      [shot(other, 'old')]: 'png',
      [shot(third, 'old')]: 'png',
    });
    writeRecord(root, {
      [SPEC]: { references: [], complete: false },
      [other]: { references: [], sha256: 'a different file' },
    });
    const { orphans, unchecked } = findOrphans({ root, record: DEFAULT_RECORD });
    assert.deepEqual(orphans, []);
    assert.deepEqual(unchecked, [
      { spec: SPEC, why: 'not every test in it passed in the recorded browser run' },
      { spec: other, why: 'it changed since the recorded browser run' },
      { spec: third, why: 'the recorded browser run did not run it' },
    ]);
  });

  // Ticket qits-2107: a spec whose other tests skipped themselves.
  /** SPEC with references a-light, a-dark, a and b-light; the run asked for a-light and a-dark. */
  function skipping(entry = {}, top) {
    const root = app({
      [SPEC]: 'spec',
      [shot(SPEC, 'a-light')]: 'png',
      [shot(SPEC, 'a-dark')]: 'png',
      [shot(SPEC, 'a')]: 'png',
      [shot(SPEC, 'b-light')]: 'png',
    });
    writeRecord(
      root,
      {
        [SPEC]: {
          references: [shot(SPEC, 'a-light'), shot(SPEC, 'a-dark')],
          complete: false,
          skipped: 1,
          ...entry,
        },
      },
      DEFAULT_RECORD,
      top,
    );
    return findOrphans({ root, record: DEFAULT_RECORD });
  }

  it('finds a reference without a colour scheme in a spec whose other tests skip themselves', () => {
    const { orphans, unchecked } = skipping({}, { colorSchemes: ['light', 'dark'] });
    assert.deepEqual(orphans, [
      {
        path: shot(SPEC, 'a'),
        directory: 'src/app/card/__screenshots__',
        spec: SPEC,
        reason: 'unschemed',
      },
    ]);
    // b-light ends in a scheme: the skipped test may take it.
    assert.deepEqual(unchecked, [{ spec: SPEC, why: '1 skipped test(s) may own 1 reference(s)' }]);
    // Every reference unused is unschemed: no spec left unchecked.
    const root = app({
      [SPEC]: 'spec',
      [shot(SPEC, 'a-light')]: 'png',
      [shot(SPEC, 'old')]: 'png',
      [shot(SPEC, 'menu/old')]: 'png',
    });
    writeRecord(
      root,
      { [SPEC]: { references: [shot(SPEC, 'a-light')], complete: false, skipped: 3 } },
      DEFAULT_RECORD,
      { colorSchemes: ['light'] },
    );
    const found = findOrphans({ root, record: DEFAULT_RECORD });
    assert.deepEqual(
      found.orphans.map((o) => [o.path, o.reason]),
      [
        [shot(SPEC, 'menu/old'), 'unschemed'],
        [shot(SPEC, 'old'), 'unschemed'],
      ],
    );
    assert.deepEqual(found.unchecked, []);
  });

  it('does not judge the unused references of a skipping spec in a run without colour schemes', () => {
    for (const top of [{}, { colorSchemes: null }, { colorSchemes: [] }]) {
      const { orphans, unchecked } = skipping({ skipped: 5 }, top);
      assert.deepEqual(orphans, [], JSON.stringify(top));
      assert.deepEqual(unchecked, [
        { spec: SPEC, why: '5 skipped test(s) may own 2 reference(s)' },
      ]);
    }
  });

  it('does not judge a skipping spec that changed, nor an incomplete one without skipped', () => {
    const colorSchemes = { colorSchemes: ['light', 'dark'] };
    const changed = skipping({ sha256: 'a different file' }, colorSchemes);
    assert.deepEqual(changed.orphans, []);
    assert.deepEqual(changed.unchecked, [
      { spec: SPEC, why: 'it changed since the recorded browser run' },
    ]);
    for (const entry of [{ skipped: undefined }, { skipped: 0 }]) {
      const incomplete = skipping(entry, colorSchemes);
      assert.deepEqual(incomplete.orphans, []);
      assert.deepEqual(incomplete.unchecked, [
        { spec: SPEC, why: 'not every test in it passed in the recorded browser run' },
      ]);
    }
  });

  it('finds a file that lies directly in a screenshot directory', () => {
    const root = app({ 'src/app/__screenshots__/stray.png': 'png' });
    const { orphans } = findOrphans({ root, record: DEFAULT_RECORD });
    assert.deepEqual(
      orphans.map((o) => [o.path, o.reason]),
      [['src/app/__screenshots__/stray.png', 'no-spec']],
    );
  });

  it('does not search node_modules, dist or dot-directories', () => {
    const root = app({
      [shot('node_modules/x/x.browser.spec.ts', 'a')]: 'png',
      [shot('dist/x/x.browser.spec.ts', 'a')]: 'png',
      [shot('.angular/x/x.browser.spec.ts', 'a')]: 'png',
    });
    assert.deepEqual(findOrphans({ root, record: DEFAULT_RECORD }).orphans, []);
  });

  it('reads a record from another path, and says when it is not JSON or of another version', () => {
    const root = app({ [SPEC]: 'spec', [shot(SPEC, 'old')]: 'png', 'bad.json': '{' });
    writeRecord(root, { [SPEC]: [] }, 'out/record.json');
    assert.equal(findOrphans({ root, record: 'out/record.json' }).orphans.length, 1);
    assert.match(findOrphans({ root, record: 'bad.json' }).recordProblem, /not JSON/);
    writeFileSync(join(root, 'v2.json'), JSON.stringify({ version: 2, specs: {} }));
    assert.match(findOrphans({ root, record: 'v2.json' }).recordProblem, /another version/);
  });
});

describe('pruneOrphans', () => {
  it('deletes the orphans and the directories they leave empty, and nothing else', () => {
    const gone = 'src/app/gone/gone.browser.spec.ts';
    const root = app({
      [SPEC]: 'spec',
      [shot(SPEC, 'card')]: 'png',
      [shot(SPEC, 'old/nested')]: 'png',
      [shot(gone, 'a')]: 'png',
      'src/app/gone/README.md': 'kept',
    });
    writeRecord(root, { [SPEC]: [shot(SPEC, 'card')] });
    pruneOrphans(root, findOrphans({ root, record: DEFAULT_RECORD }).orphans);
    assert.ok(existsSync(join(root, shot(SPEC, 'card'))));
    assert.ok(!existsSync(join(root, 'src/app/card/__screenshots__/card.browser.spec.ts/old')));
    assert.ok(!existsSync(join(root, 'src/app/gone/__screenshots__')));
    assert.ok(existsSync(join(root, 'src/app/gone/README.md')));
    assert.deepEqual(findOrphans({ root, record: DEFAULT_RECORD }).orphans, []);
  });
});

describe('references kept out of git as <refs>/<path>.ref (qits-3418)', () => {
  const ref = (path) => `.baselines/${path}.ref`;
  const gone = 'src/app/gone/gone.browser.spec.ts';
  const skipper = 'src/app/list/list.browser.spec.ts';
  /** Hashes only, no files: what a checkout holds before anything is downloaded. */
  const tree = () => {
    const root = app({
      [SPEC]: 'spec',
      [skipper]: 'spec',
      [ref(shot(SPEC, 'card-light'))]: 'sha256:aa 1\n',
      [ref(shot(SPEC, 'old-light'))]: 'sha256:bb 1\n',
      [ref(shot(gone, 'a-light'))]: 'sha256:cc 1\n',
      [ref(shot(skipper, 'held-light'))]: 'sha256:dd 1\n',
      [ref(shot(skipper, 'plain'))]: 'sha256:ee 1\n',
      [shot(skipper, 'shown-light')]: 'png',
      '.baselines/src/testing/browser/freezes/manifest.json.ref': 'sha256:ff 1\n',
    });
    writeRecord(
      root,
      {
        [SPEC]: [shot(SPEC, 'card-light')],
        [skipper]: { references: [shot(skipper, 'shown-light')], complete: false, skipped: 1 },
      },
      DEFAULT_RECORD,
      { colorSchemes: ['light'] },
    );
    return root;
  };

  it('judges a reference that exists only as its .ref like a file', () => {
    const root = tree();
    // Without refs the hashes are not references: only the one file is seen.
    assert.deepEqual(findOrphans({ root, record: DEFAULT_RECORD }).orphans, []);
    const { orphans, unchecked } = findOrphans({
      root,
      record: DEFAULT_RECORD,
      refs: '.baselines',
    });
    assert.deepEqual(
      orphans.map((o) => [o.path, o.reason]),
      [
        [shot(SPEC, 'old-light'), 'unused'],
        [shot(gone, 'a-light'), 'spec-gone'],
        [shot(skipper, 'plain'), 'unschemed'],
      ],
    );
    // The skipped test may own held-light (qits-2107): it is kept.
    assert.deepEqual(unchecked, [
      { spec: skipper, why: '1 skipped test(s) may own 1 reference(s)' },
    ]);
  });

  it("--prune --refs deletes the orphans' .ref files and files, and keeps the rest", () => {
    const root = tree();
    // A file next to its .ref, as after a download.
    mkdirSync(dirname(join(root, shot(SPEC, 'old-light'))), { recursive: true });
    writeFileSync(join(root, shot(SPEC, 'old-light')), 'png');
    const out = [];
    const code = screenshots(['--prune', '--refs', '.baselines'], {
      cwd: root,
      env: { UPDATE_SNAPSHOT: 'all' },
      out: (l) => out.push(l),
      err: (l) => out.push(l),
    });
    assert.equal(code, 0, out.join('\n'));
    assert.match(out.join('\n'), /deleted 3 reference\(s\)/);
    for (const path of [shot(SPEC, 'old-light'), shot(gone, 'a-light'), shot(skipper, 'plain')]) {
      assert.ok(!existsSync(join(root, ref(path))), path);
      assert.ok(!existsSync(join(root, path)), path);
    }
    assert.ok(!existsSync(join(root, '.baselines/src/app/gone/__screenshots__')));
    for (const kept of [
      ref(shot(SPEC, 'card-light')),
      ref(shot(skipper, 'held-light')),
      shot(skipper, 'shown-light'),
      '.baselines/src/testing/browser/freezes/manifest.json.ref',
    ]) {
      assert.ok(existsSync(join(root, kept)), kept);
    }
    assert.deepEqual(findOrphans({ root, record: DEFAULT_RECORD, refs: '.baselines' }).orphans, []);
  });
});

describe('the hash fast path of toMatchScreenshot (qits-3418)', () => {
  const png = Buffer.from('the captured png');
  const refOf = (bytes) =>
    `sha256:${createHash('sha256').update(bytes).digest('hex')} ${bytes.length}\n`;
  const reference = shot(SPEC, 'card-light');
  /** A context like the one Vitest hands a browser command, capturing `captured`. */
  function context(root, captured = png) {
    const calls = [];
    const config = { root, browser: { name: 'chromium', expect: { toMatchScreenshot: {} } } };
    return {
      calls,
      project: { config, serializedConfig: { root } },
      testPath: join(root, SPEC),
      triggerCommand: async (name, ...args) => {
        calls.push([name, ...args]);
        return { buffer: captured, path: null };
      },
    };
  }
  const tree = (files = {}) => app({ [SPEC]: 'spec', ...files });

  it('writes the capture and passes when it has the bytes the .ref names', async () => {
    const root = tree({ [`.baselines/${reference}.ref`]: refOf(png) });
    const ctx = context(root);
    const result = await matchByHash(
      ctx,
      'card-light',
      'card',
      { element: '#x', target: 'element' },
      '.baselines',
    );
    assert.deepEqual(result, { pass: true, outcome: 'matched-immediately' });
    assert.deepEqual(readFileSync(join(root, reference)), png);
    // One capture, with Vitest's default options and the shot's element.
    assert.equal(ctx.calls.length, 1);
    const [command, , captureOptions] = ctx.calls[0];
    assert.equal(command, '__vitest_takeScreenshot');
    assert.deepEqual(captureOptions, {
      animations: 'disabled',
      caret: 'hide',
      fullPage: false,
      maskColor: '#ff00ff',
      omitBackground: false,
      scale: 'device',
      save: false,
      element: '#x',
      target: 'element',
    });
  });

  it('with changedOnly passes a picture the .ref names without writing it (qits-5506)', async () => {
    const root = tree({ [`.baselines/${reference}.ref`]: refOf(png) });
    const run = (captured) =>
      matchByHash(context(root, captured), 'card-light', 'card', {}, '.baselines', {
        changedOnly: true,
      });
    assert.deepEqual(await run(png), { pass: true, outcome: 'matched-immediately' });
    assert.ok(!existsSync(join(root, reference)));
    // Another picture is Vitest's to compare or write, as without the option.
    assert.equal(await run(Buffer.from('another png')), null);
  });

  it("captures with the app's and the shot's screenshot options merged over Vitest's", async () => {
    const root = tree({ [`.baselines/${reference}.ref`]: refOf(png) });
    const ctx = context(root);
    ctx.project.config.browser.expect.toMatchScreenshot = {
      screenshotOptions: { scale: 'css', animations: 'allow' },
    };
    await matchByHash(
      ctx,
      'card-light.png',
      'card',
      { screenshotOptions: { mask: ['.m'], scale: 'device' } },
      '.baselines',
    );
    const [, , captureOptions] = ctx.calls[0];
    assert.equal(captureOptions.scale, 'device');
    assert.equal(captureOptions.animations, 'allow');
    assert.deepEqual(captureOptions.mask, ['.m']);
    assert.ok(existsSync(join(root, reference)), 'a .png name resolves to the same reference');
  });

  describe('the quick capture through DevTools (qits-5204)', () => {
    const inView = { x: 10.4, y: 20, width: 99.8, height: 50 };
    /** The context with a Playwright page whose DevTools capture answers `quick`. */
    function chromium(root, { box = inView, quick = png, session = true, captured } = {}) {
      const ctx = context(root, captured);
      const sent = [];
      let asked = 0;
      const page = {
        viewportSize: () => ({ width: 400, height: 300 }),
        context: () => ({
          newCDPSession: async () => {
            if (!session) throw new Error('CDP session is only available in Chromium');
            return {
              send: async (method, params) => {
                sent.push([method, params]);
                return { data: quick.toString('base64') };
              },
            };
          },
        }),
      };
      const locator = () => ({ boundingBox: async () => (asked++, box) });
      return Object.assign(ctx, { page, iframe: { locator }, sent, asked: () => asked });
    }
    const run = (ctx, options = {}) =>
      matchByHash(
        ctx,
        'card-light',
        'card',
        { element: { selector: '#x' }, target: 'element', ...options },
        '.baselines',
      );
    const withRef = () => tree({ [`.baselines/${reference}.ref`]: refOf(png) });

    it('takes an element in view with one DevTools call, clipped to whole pixels', async () => {
      const root = withRef();
      const ctx = chromium(root);
      assert.deepEqual(await run(ctx), { pass: true, outcome: 'matched-immediately' });
      assert.deepEqual(readFileSync(join(root, reference)), png);
      assert.equal(ctx.calls.length, 0);
      assert.deepEqual(ctx.sent, [
        [
          'Page.captureScreenshot',
          {
            format: 'png',
            clip: { x: 10, y: 20, width: 101, height: 50, scale: 1 },
            captureBeyondViewport: false,
          },
        ],
      ]);
    });

    it('takes the box it was given for this shot, once, and asks Playwright for any other', async () => {
      const root = withRef();
      const ctx = chromium(root);
      setShotBox(ctx, 'card-light', { x: 0, y: 0, width: 5, height: 6 });
      await run(ctx);
      assert.equal(ctx.asked(), 0);
      assert.equal(ctx.sent[0][1].clip.height, 6);
      rmSync(join(root, reference));
      await run(ctx);
      assert.equal(ctx.asked(), 1);
      rmSync(join(root, reference));
      setShotBox(ctx, 'another', { x: 0, y: 0, width: 5, height: 6 });
      await run(ctx);
      assert.equal(ctx.asked(), 2);
      assert.equal(ctx.sent[2][1].clip.height, 50);
    });

    it("leaves what it cannot take to Vitest's own capture", async () => {
      const cases = [
        [{ box: { ...inView, y: -4 } }],
        [{ box: { ...inView, height: 290 } }],
        [{ box: { ...inView, width: 0 } }],
        [{ box: null }],
        [{ session: false }],
        [{}, { screenshotOptions: { mask: ['.m'] } }],
        [{}, { screenshotOptions: { scale: 'css' } }],
        [{}, { screenshotOptions: { omitBackground: true } }],
      ];
      for (const [page, options] of cases) {
        const ctx = chromium(withRef(), page);
        assert.ok(await run(ctx, options), JSON.stringify([page, options]));
        assert.equal(ctx.sent.length, 0, JSON.stringify([page, options]));
        assert.equal(ctx.calls.length, 1);
      }
    });

    it("lets Vitest's own capture decide when the quick one has other bytes", async () => {
      const other = Buffer.from('taken too early');
      const root = withRef();
      const ctx = chromium(root, { quick: other });
      assert.ok(await run(ctx));
      assert.equal(ctx.calls.length, 1);
      assert.deepEqual(readFileSync(join(root, reference)), png);
      const changed = chromium(withRef(), { quick: other, captured: other });
      assert.equal(await run(changed), null);
      assert.equal(changed.calls.length, 1);
    });

    it('writes a changed or new picture in an update run when both captures are equal', async () => {
      const now = Buffer.from('the page looks different now');
      const updating = (root, page) => {
        const ctx = chromium(root, page);
        ctx.project.serializedConfig.snapshotOptions = { updateSnapshot: 'all' };
        return ctx;
      };
      for (const root of [withRef(), tree()]) {
        const ctx = updating(root, { quick: now, captured: now });
        assert.deepEqual(await run(ctx), { pass: true, outcome: 'update-reference' });
        assert.deepEqual(readFileSync(join(root, reference)), now);
      }
      // The page still moves, or there is only one capture: Vitest takes it until it is stable.
      for (const page of [
        { quick: png, captured: now },
        { box: null, captured: now },
      ]) {
        const root = tree();
        assert.equal(await run(updating(root, page)), null);
        assert.ok(!existsSync(join(root, reference)));
      }
      // A compare run never writes a new picture as a reference.
      assert.equal(await run(chromium(tree(), { quick: now, captured: now })), null);
    });
  });

  it('leaves the shot to Vitest when the capture has other bytes, writing nothing', async () => {
    const root = tree({ [`.baselines/${reference}.ref`]: refOf(Buffer.from('the old png')) });
    const ctx = context(root);
    assert.equal(await matchByHash(ctx, 'card-light', 'card', {}, '.baselines'), null);
    assert.equal(ctx.calls.length, 1);
    assert.ok(!existsSync(join(root, reference)));
  });

  it('does not capture when the file is there, there is no .ref, or another comparator is set', async () => {
    const withFile = tree({ [`.baselines/${reference}.ref`]: refOf(png), [reference]: 'png' });
    const noRef = tree();
    const badRef = tree({ [`.baselines/${reference}.ref`]: 'not a reference' });
    for (const root of [withFile, noRef, badRef]) {
      const ctx = context(root);
      assert.equal(await matchByHash(ctx, 'card-light', 'card', {}, '.baselines'), null);
      assert.equal(ctx.calls.length, 0);
    }
    const other = tree({ [`.baselines/${reference}.ref`]: refOf(png) });
    const ctx = context(other);
    assert.equal(
      await matchByHash(ctx, 'card-light', 'card', { comparatorName: 'mine' }, '.baselines'),
      null,
    );
    assert.equal(ctx.calls.length, 0);
  });

  it("records the reference through the app's resolver, like Vitest's matcher does", async () => {
    const root = tree({ [`.baselines/${reference}.ref`]: refOf(png) });
    const ctx = context(root);
    const browser = { enabled: true, ...ctx.project.config.browser };
    const project = { config: { ...ctx.project.config, browser } };
    const vitest = { config: { reporters: [] } };
    screenshotReferences({ refs: '.baselines' }).configureVitest({ vitest, project });
    ctx.project.config = project.config;
    const [reporter] = vitest.config.reporters;
    reporter.onTestRunStart();
    await matchByHash(ctx, 'card-light', 'card', {}, '.baselines');
    reporter.onTestRunEnd([
      {
        moduleId: join(root, SPEC),
        state: () => 'passed',
        errors: () => [],
        children: { allTests: () => [{ result: () => ({ state: 'passed' }) }] },
      },
    ]);
    const record = JSON.parse(readFileSync(join(root, DEFAULT_RECORD), 'utf8'));
    assert.deepEqual(record.specs[SPEC].references, [reference]);
  });

  it("puts itself in front of Vitest's matcher on the project's browser server, once", async () => {
    const root = tree({ [`.baselines/${reference}.ref`]: refOf(Buffer.from('changed')) });
    const vitestCalls = [];
    const parent = {
      commands: { [MATCHER_COMMAND]: async (...args) => (vitestCalls.push(args), { pass: false }) },
    };
    const registered = {};
    const server = {
      parent,
      commands: registered,
      registerCommand: (name, command) => (registered[name] = command),
    };
    const ctx = context(root);
    const project = { config: { root, browser: { enabled: true } }, browser: server };
    const vitest = { config: { reporters: [] }, projects: [project] };
    const plugin = screenshotReferences({ refs: '.baselines' });
    plugin.configureVitest({ vitest, project });
    const installed = registered[MATCHER_COMMAND];
    assert.equal(typeof installed, 'function');
    vitest.config.reporters[0].onTestRunStart();
    assert.equal(registered[MATCHER_COMMAND], installed, 'installed once');
    // A changed page: Vitest's own matcher decides.
    assert.deepEqual(await installed(ctx, 'card-light', 'card', {}), { pass: false });
    assert.equal(vitestCalls.length, 1);
    // Without the option nothing is registered.
    const bare = { ...server, commands: {}, [Symbol.for('x')]: 1 };
    bare.registerCommand = (name, command) => (bare.commands[name] = command);
    screenshotReferences().configureVitest({
      vitest: { config: { reporters: [] } },
      project: { config: { root, browser: { enabled: true } }, browser: bare },
    });
    assert.deepEqual(bare.commands, {});
  });
});

describe('qits-angular screenshots', () => {
  const run = (root, args, env = {}) => {
    const out = [];
    const err = [];
    const code = screenshots(args, {
      cwd: root,
      env,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('--check fails on an orphan, names it and tells the fix', () => {
    const root = app({ [shot('src/app/gone/gone.browser.spec.ts', 'a')]: 'png' });
    const { code, err, out } = run(root, ['--check']);
    assert.equal(code, 1);
    assert.match(err, /1 reference screenshot\(s\) belong to no screenshot test/);
    assert.match(err, /gone\.browser\.spec\.ts\/a-chromium-linux\.png/);
    assert.match(err, /its spec src\/app\/gone\/gone\.browser\.spec\.ts is gone/);
    assert.match(err, /Do not delete them by hand/);
    assert.match(err, /screenshot-baselines --request/);
    assert.match(out, /only references of deleted specs are checked/);
    assert.ok(existsSync(join(root, shot('src/app/gone/gone.browser.spec.ts', 'a'))));
  });

  it('--check passes when every reference is used', () => {
    const root = app({ [SPEC]: 'spec', [shot(SPEC, 'card')]: 'png' });
    writeRecord(root, { [SPEC]: [shot(SPEC, 'card')] });
    const { code, out } = run(root, ['--check']);
    assert.equal(code, 0);
    assert.match(out, /every reference screenshot belongs to a screenshot test/);
  });

  it('--check only lists the orphans in an update run', () => {
    const root = app({ [shot('src/app/gone/gone.browser.spec.ts', 'a')]: 'png' });
    assert.equal(run(root, ['--check'], { UPDATE_SNAPSHOT: 'all' }).code, 0);
    assert.equal(run(root, ['--check'], { UPDATE_SNAPSHOT: 'none' }).code, 1);
  });

  it('--prune deletes the orphans', () => {
    const root = app({ [SPEC]: 'spec', [shot(SPEC, 'card')]: 'png', [shot(SPEC, 'old')]: 'png' });
    writeRecord(root, { [SPEC]: [shot(SPEC, 'card')] });
    const { code, out } = run(root, ['--prune']);
    assert.equal(code, 0);
    assert.match(out, /deleted 1 reference\(s\)/);
    assert.ok(!existsSync(join(root, shot(SPEC, 'old'))));
    assert.ok(existsSync(join(root, shot(SPEC, 'card'))));
  });

  it('--prune deletes a reference without a colour scheme of a spec whose other tests skip themselves', () => {
    const root = app({
      [SPEC]: 'spec',
      [shot(SPEC, 'card-light')]: 'png',
      [shot(SPEC, 'card')]: 'png',
      [shot(SPEC, 'held-dark')]: 'png',
    });
    writeRecord(
      root,
      { [SPEC]: { references: [shot(SPEC, 'card-light')], complete: false, skipped: 1 } },
      DEFAULT_RECORD,
      { colorSchemes: ['light', 'dark'] },
    );
    const { code, out } = run(root, ['--prune', '--verbose']);
    assert.equal(code, 0);
    assert.match(out, /deleted 1 reference\(s\)/);
    assert.match(out, /takes every screenshot in a colour scheme, and this name ends in none/);
    assert.match(out, /card\.browser\.spec\.ts: 1 skipped test\(s\) may own 1 reference\(s\)/);
    assert.ok(!existsSync(join(root, shot(SPEC, 'card'))));
    assert.ok(existsSync(join(root, shot(SPEC, 'card-light'))));
    assert.ok(existsSync(join(root, shot(SPEC, 'held-dark'))));
  });

  it('--verbose lists the specs it did not judge', () => {
    const root = app({ [SPEC]: 'spec', [shot(SPEC, 'card')]: 'png' });
    writeRecord(root, {});
    const { out } = run(root, ['--check', '--verbose']);
    assert.match(out, /card\.browser\.spec\.ts: the recorded browser run did not run it/);
  });

  it('refuses a missing mode, both modes, and an unknown argument', () => {
    const root = app({});
    assert.equal(run(root, []).code, 2);
    assert.equal(run(root, ['--check', '--prune']).code, 2);
    assert.equal(run(root, ['--check', '--nope']).code, 2);
  });
});

describe('screenshotReferences', () => {
  /** Stand-ins for what Vitest hands the plugin and the reporter. */
  function vitestLike(root, browser = { enabled: true }) {
    const vitest = { config: { reporters: [] } };
    const project = { config: { root, browser } };
    return { vitest, project };
  }
  const data = (root, spec, arg) => ({
    arg,
    ext: '.png',
    root,
    platform: 'linux',
    screenshotDirectory: '__screenshots__',
    testFileDirectory: dirname(spec),
    testFileName: spec.slice(spec.lastIndexOf('/') + 1),
    browserName: 'chromium',
  });
  const module = (root, spec, states, moduleState = 'passed') => ({
    moduleId: join(root, spec),
    state: () => moduleState,
    errors: () => [],
    children: { allTests: () => states.map((state) => ({ result: () => ({ state }) })) },
  });

  it('records every resolved reference per spec and writes the record at the end of the run', () => {
    const other = 'src/app/list/list.browser.spec.ts';
    const root = app({ [SPEC]: 'spec', [other]: 'spec' });
    const { vitest, project } = vitestLike(root);
    const plugin = screenshotReferences();
    plugin.configureVitest({ vitest, project });
    plugin.configureVitest({ vitest, project }); // a second project: wrapped and added once

    assert.equal(vitest.config.reporters.length, 1);
    const [reporter] = vitest.config.reporters;
    const resolvePath = project.config.browser.expect.toMatchScreenshot.resolveScreenshotPath;

    reporter.onTestRunStart();
    assert.equal(resolvePath(data(root, SPEC, 'b')), join(root, shot(SPEC, 'b')));
    resolvePath(data(root, SPEC, 'a'));
    resolvePath(data(root, SPEC, 'a'));
    resolvePath(data(root, other, 'x'));
    reporter.onTestRunEnd([
      module(root, SPEC, ['passed', 'passed']),
      module(root, other, ['passed', 'skipped']),
    ]);

    const record = JSON.parse(readFileSync(join(root, DEFAULT_RECORD), 'utf8'));
    assert.deepEqual(record, {
      version: 1,
      screenshotDirectory: '__screenshots__',
      specs: {
        [SPEC]: {
          sha256: fileHash(join(root, SPEC)),
          complete: true,
          references: [shot(SPEC, 'a'), shot(SPEC, 'b')],
        },
        [other]: {
          sha256: fileHash(join(root, other)),
          complete: false,
          skipped: 1,
          references: [shot(other, 'x')],
        },
      },
    });
  });

  it('starts every run afresh and marks a failed module incomplete', () => {
    const root = app({ [SPEC]: 'spec' });
    const { vitest, project } = vitestLike(root);
    screenshotReferences({ record: 'out/r.json' }).configureVitest({ vitest, project });
    const [reporter] = vitest.config.reporters;
    const resolvePath = project.config.browser.expect.toMatchScreenshot.resolveScreenshotPath;
    resolvePath(data(root, SPEC, 'stale'));
    reporter.onTestRunStart();
    reporter.onTestRunEnd([module(root, SPEC, ['passed'], 'failed')]);
    const record = JSON.parse(readFileSync(join(root, 'out/r.json'), 'utf8'));
    assert.deepEqual(record.specs[SPEC].references, []);
    assert.equal(record.specs[SPEC].complete, false);
    assert.equal('skipped' in record.specs[SPEC], false);
    // Without the freezes option the record has no colour schemes.
    assert.equal('colorSchemes' in record, false);
  });

  it('counts the skipped tests of a module whose other tests skip themselves (qits-2107)', () => {
    const root = app({ [SPEC]: "it.skip('held', () => {});" });
    const { vitest, project } = vitestLike(root);
    screenshotReferences().configureVitest({ vitest, project });
    const [reporter] = vitest.config.reporters;
    reporter.onTestRunStart();
    reporter.onTestRunEnd([module(root, SPEC, ['passed', 'skipped', 'skipped', 'passed'])]);
    const record = JSON.parse(readFileSync(join(root, DEFAULT_RECORD), 'utf8'));
    assert.deepEqual(record.specs[SPEC], {
      sha256: fileHash(join(root, SPEC)),
      complete: false,
      skipped: 2,
      references: [],
    });
    // Skipped and failed: not written.
    reporter.onTestRunStart();
    reporter.onTestRunEnd([module(root, SPEC, ['skipped', 'failed'], 'failed')]);
    const failed = JSON.parse(readFileSync(join(root, DEFAULT_RECORD), 'utf8'));
    assert.equal('skipped' in failed.specs[SPEC], false);
  });

  it("wraps the app's own resolver, and keeps its screenshot directory", () => {
    const root = app({});
    const own = ({ root: r, testFileName, arg }) => join(r, 'shots', testFileName, `${arg}.png`);
    const { vitest, project } = vitestLike(root, {
      enabled: true,
      screenshotDirectory: 'shots',
      expect: { toMatchScreenshot: { resolveScreenshotPath: own } },
    });
    screenshotReferences().configureVitest({ vitest, project });
    const [reporter] = vitest.config.reporters;
    reporter.onTestRunStart();
    const resolvePath = project.config.browser.expect.toMatchScreenshot.resolveScreenshotPath;
    assert.equal(
      resolvePath(data(root, SPEC, 'a')),
      join(root, 'shots/card.browser.spec.ts/a.png'),
    );
    reporter.onTestRunEnd([module(root, SPEC, ['passed'])]);
    const record = JSON.parse(readFileSync(join(root, DEFAULT_RECORD), 'utf8'));
    assert.equal(record.screenshotDirectory, 'shots');
    assert.deepEqual(record.specs[SPEC].references, ['shots/card.browser.spec.ts/a.png']);
  });

  it('leaves a project without browser mode alone', () => {
    const root = app({});
    const { vitest, project } = vitestLike(root, { enabled: false });
    screenshotReferences().configureVitest({ vitest, project });
    assert.equal(vitest.config.reporters.length, 0);
    assert.equal(project.config.browser.expect, undefined);
  });
});

describe('screenshot freezes', () => {
  const PAGE = 'src/app/routes/projects/projects.page.browser.spec.ts';
  const CARD = 'src/app/ui/card/card.browser.spec.ts';
  const DIR = 'src/testing/browser/freezes';
  /** A module stand-in: `state` for the module, `tests` the states of its tests. */
  const module = (root, spec, state = 'passed', tests = [state]) => ({
    moduleId: join(root, spec),
    state: () => state,
    errors: () => [],
    children: { allTests: () => tests.map((t) => ({ result: () => ({ state: t }) })) },
  });
  /** A run: `shots` maps a spec to the freezes it sends (name → html), `modules` its outcomes. */
  async function run(
    root,
    { shots = {}, modules, routes, options = { freezes: true }, config = {}, specifications = [] },
  ) {
    const vitest = { config: { reporters: [], ...config } };
    const project = { config: { root, browser: { enabled: true } } };
    screenshotReferences(options).configureVitest({ vitest, project });
    const [reporter] = vitest.config.reporters;
    const { qitsFreeze, qitsFreezeRoutes } = project.config.browser.commands;
    reporter.onTestRunStart(specifications);
    if (routes) qitsFreezeRoutes({}, routes);
    for (const [spec, freezes] of Object.entries(shots)) {
      for (const [name, html] of Object.entries(freezes)) {
        const records = [{ provider: 'qits-projects-service', state: 's', operationId: 'op' }];
        await qitsFreeze(
          { testPath: join(root, spec) },
          {
            name,
            test: `t ${name}`,
            html,
            route: 'projects',
            records,
            assets: [],
          },
        );
      }
    }
    reporter.onTestRunEnd(modules ?? Object.keys(shots).map((spec) => module(root, spec)));
    return project;
  }
  const manifest = (root, dir = DIR) => readFreezeManifest(join(root, dir));
  const read = (root, path) => readFileSync(join(root, DIR, path), 'utf8');
  /** The orphan record the same run wrote. */
  const recorded = (root) => JSON.parse(readFileSync(join(root, DEFAULT_RECORD), 'utf8'));

  it('slugs a name as Vitest slugs a screenshot name', () => {
    assert.equal(freezeSlug('loading'), 'loading');
    assert.equal(freezeSlug('menu/open'), 'menu/open');
    assert.equal(freezeSlug('detail: an epic (2)'), 'detail-an-epic-2');
    assert.equal(freezeSlug('page > lists them 1'), 'page-lists-them-1');
    assert.equal(freezeSlug('../up/x.png'), 'x');
    assert.equal(freezeSlug('/abs/x.jpg'), 'abs/xjpg');
  });

  it("registers the commands in the config hook, beside the app's own", () => {
    const plugin = screenshotReferences({ freezes: true });
    const contributed = plugin.config({ test: { browser: { commands: { own: () => 1 } } } });
    assert.deepEqual(Object.keys(contributed.test.browser.commands), [
      'qitsFreeze',
      'qitsFreezeRoutes',
      'qitsOutcomes',
      'qitsColorScheme',
      'qitsShotBox',
      'qitsOfflineOptOut',
    ]);
    assert.equal(screenshotReferences().config({}), undefined);
    // configureVitest keeps what the config hook registered.
    const root = app({});
    const vitest = { config: { reporters: [] } };
    const commands = { ...contributed.test.browser.commands, own: () => 1 };
    const project = { config: { root, browser: { enabled: true, commands } } };
    plugin.configureVitest({ vitest, project });
    assert.equal(
      project.config.browser.commands.qitsFreeze,
      contributed.test.browser.commands.qitsFreeze,
    );
    assert.equal(typeof project.config.browser.commands.own, 'function');
  });

  it('registers the commands only with the freezes option', () => {
    const root = app({});
    const vitest = { config: { reporters: [] } };
    const project = { config: { root, browser: { enabled: true } } };
    screenshotReferences().configureVitest({ vitest, project });
    assert.equal(project.config.browser.commands, undefined);
  });

  it('writes each freeze, copies its assets and writes the manifest', async () => {
    const root = app({ [PAGE]: 'spec', [CARD]: 'spec', 'src/fonts/inter.woff2': 'font' });
    const font =
      '<style>@font-face { src: url("qits-freeze-asset:/src/fonts/inter.woff2"); }</style>';
    const routes = [{ path: 'projects', fullPath: 'projects' }];
    await run(root, {
      routes,
      shots: {
        [PAGE]: { list: `${font}<p>list</p>`, 'menu/open': '<p>menu</p>' },
        [CARD]: { card: '<img src="qits-freeze-asset:/missing.png">' },
      },
    });
    assert.equal(
      read(root, `${PAGE}/list.html`),
      '<style>@font-face { src: url("../../../../../assets/inter.woff2"); }</style><p>list</p>',
    );
    assert.equal(read(root, 'assets/inter.woff2'), 'font');
    // A same-origin URL that is no file under the root keeps its URL.
    assert.equal(read(root, `${CARD}/card.html`), '<img src="/missing.png">');
    const records = [{ provider: 'qits-projects-service', state: 's', operationId: 'op' }];
    const text = read(root, 'manifest.json');
    assert.ok(text.endsWith('}\n'));
    assert.equal(text, `${JSON.stringify(JSON.parse(text))}\n`);
    assert.deepEqual(manifest(root), {
      routes,
      freezes: [
        {
          file: `${PAGE}/list.html`,
          spec: PAGE,
          test: 't list',
          name: 'list',
          kind: null,
          viewport: null,
          route: 'projects',
          records,
          triggers: [],
        },
        {
          file: `${PAGE}/menu/open.html`,
          spec: PAGE,
          test: 't menu/open',
          name: 'menu/open',
          kind: null,
          viewport: null,
          route: 'projects',
          records,
          triggers: [],
        },
        // Not a page spec: no route.
        {
          file: `${CARD}/card.html`,
          spec: CARD,
          test: 't card',
          name: 'card',
          kind: null,
          viewport: null,
          route: null,
          records,
          triggers: [],
        },
      ],
      byRoute: { projects: [`${PAGE}/list.html`, `${PAGE}/menu/open.html`] },
      outcomes: { declared: [], fired: [] },
    });
    assert.deepEqual(Object.keys(JSON.parse(text).freezes[0]), [
      'file',
      'spec',
      'test',
      'name',
      'kind',
      'viewport',
      'route',
      'records',
      'triggers',
    ]);
  });

  it('keeps the paths a record answered, and writes no key without one (qits-4747)', async () => {
    const root = app({ [PAGE]: 'spec' });
    const project = { config: { root, browser: { enabled: true } } };
    const vitest = { config: { reporters: [] } };
    screenshotReferences({ freezes: true }).configureVitest({ vitest, project });
    const [reporter] = vitest.config.reporters;
    reporter.onTestRunStart([]);
    const op = { provider: 'p', state: 's', operationId: 'op' };
    await project.config.browser.commands.qitsFreeze(
      { testPath: join(root, PAGE) },
      {
        name: 'list',
        test: 't',
        html: '<p>x</p>',
        route: 'projects',
        records: [
          { ...op, paths: ['/api/projects/1/work'] },
          { ...op, state: 'none', paths: [] },
        ],
      },
    );
    reporter.onTestRunEnd([module(root, PAGE)]);
    assert.deepEqual(manifest(root).freezes[0].records, [
      { ...op, paths: ['/api/projects/1/work'] },
      { ...op, state: 'none' },
    ]);
  });

  it('names the route of the page and layout specs under the routes directory only', async () => {
    const LAYOUT = 'src/app/routes/projects/[slug]/work/work.layout.browser.spec.ts';
    const PATTERN = 'src/app/patterns/list/list.page.browser.spec.ts';
    const SHELL = 'src/app/layout/shell/shell.layout.browser.spec.ts';
    const specs = [PAGE, LAYOUT, PATTERN, SHELL];
    const root = app(Object.fromEntries(specs.map((spec) => [spec, 'spec'])));
    await run(root, {
      shots: Object.fromEntries(specs.map((spec) => [spec, { shot: '<p>x</p>' }])),
    });
    const routes = Object.fromEntries(manifest(root).freezes.map((f) => [f.spec, f.route]));
    assert.deepEqual(routes, {
      [PAGE]: 'projects',
      // A routed layout opens its page through the app's routes (qits-1998).
      [LAYOUT]: 'projects',
      // A pattern spec and the shell's mount stand-in routes.
      [PATTERN]: null,
      [SHELL]: null,
    });
    assert.deepEqual(manifest(root).byRoute, {
      projects: [`${LAYOUT}/shot.html`, `${PAGE}/shot.html`],
    });
  });

  it('replaces only what a run saw completely', async () => {
    const gone = 'src/app/gone/gone.browser.spec.ts';
    const root = app({ [PAGE]: 'spec', [CARD]: 'spec', [gone]: 'spec', 'src/a.png': 'png' });
    await run(root, {
      routes: [{ path: 'projects', fullPath: 'projects' }],
      shots: {
        [PAGE]: { list: '<p>1</p>', old: '<img src="qits-freeze-asset:/src/a.png">' },
        [CARD]: { card: '<p>1</p>' },
        [gone]: { g: '<p>1</p>' },
      },
    });
    rmSync(join(root, gone));
    // PAGE ran completely without "old"; CARD failed after a changed shot; no routes were sent.
    await run(root, {
      shots: { [PAGE]: { list: '<p>2</p>' }, [CARD]: { card: '<p>2</p>' } },
      modules: [module(root, PAGE), module(root, CARD, 'failed')],
    });
    assert.equal(read(root, `${PAGE}/list.html`), '<p>2</p>');
    assert.ok(!existsSync(join(root, DIR, PAGE, 'old.html')));
    assert.equal(read(root, `${CARD}/card.html`), '<p>1</p>');
    assert.ok(!existsSync(join(root, DIR, 'src/app/gone')));
    assert.ok(!existsSync(join(root, DIR, 'assets')), 'an asset no freeze uses is deleted');
    assert.deepEqual(
      manifest(root).freezes.map((f) => f.file),
      [`${PAGE}/list.html`, `${CARD}/card.html`],
    );
    assert.deepEqual(manifest(root).routes, [{ path: 'projects', fullPath: 'projects' }]);
  });

  it('replaces the freezes of a spec whose other tests skip themselves', async () => {
    const root = app({ [CARD]: "it.skip('held', () => {});" });
    await run(root, { shots: { [CARD]: { a: '<p>1</p>', old: '<p>1</p>' } } });
    await run(root, {
      shots: { [CARD]: { a: '<p>2</p>' } },
      modules: [module(root, CARD, 'passed', ['passed', 'skipped'])],
    });
    assert.equal(read(root, `${CARD}/a.html`), '<p>2</p>');
    assert.ok(!existsSync(join(root, DIR, CARD, 'old.html')));
    // The orphan record counts the tests that skipped themselves (ticket qits-2107).
    assert.equal(recorded(root).specs[CARD].complete, false);
    assert.equal(recorded(root).specs[CARD].skipped, 1);
    // A module whose only test is skipped is complete too, and has no shots.
    assert.equal(completeForFreezes(module(root, CARD, 'skipped', ['skipped'])), true);
  });

  it('keeps the freezes of a spec the run narrowed, or that failed or did not finish', async () => {
    const narrowedRuns = [
      { config: { testNamePattern: /a/ } },
      { config: { tagsFilter: ['slow'] } },
      { specifications: (root) => [{ moduleId: join(root, CARD), testLines: [3] }] },
      { specifications: (root) => [{ moduleId: join(root, CARD), testIds: ['x'] }] },
      { specifications: (root) => [{ moduleId: join(root, CARD), testNamePattern: /a/ }] },
    ];
    for (const narrowed of narrowedRuns) {
      const root = app({ [CARD]: 'spec' });
      await run(root, { shots: { [CARD]: { a: '<p>1</p>', b: '<p>1</p>' } } });
      await run(root, {
        ...narrowed,
        specifications: narrowed.specifications?.(root) ?? [],
        shots: { [CARD]: { a: '<p>2</p>' } },
        modules: [module(root, CARD, 'passed', ['passed', 'skipped'])],
      });
      assert.equal(read(root, `${CARD}/a.html`), '<p>1</p>', JSON.stringify(narrowed));
      assert.ok(existsSync(join(root, DIR, CARD, 'b.html')));
      // A narrowed run skips tests that may own references: the record does not count them.
      assert.equal('skipped' in recorded(root).specs[CARD], false, JSON.stringify(narrowed));
    }
    const only = app({ [CARD]: "it.only('a', () => {});" });
    await run(only, {
      shots: { [CARD]: { a: '<p>1</p>' } },
      modules: [module(only, CARD, 'passed', ['passed', 'skipped'])],
    });
    assert.equal('skipped' in recorded(only).specs[CARD], false, '.only');
    const root = app({ [CARD]: "it.only('a', () => {});", [PAGE]: 'spec' });
    assert.equal(completeForFreezes(module(root, CARD, 'passed', ['passed', 'skipped'])), false);
    assert.equal(completeForFreezes(module(root, PAGE, 'failed', ['passed', 'failed'])), false);
    assert.equal(completeForFreezes(module(root, PAGE, 'passed', ['passed', 'pending'])), false);
    assert.equal(
      completeForFreezes({ ...module(root, PAGE), task: { containsOnly: true } }),
      false,
      "Vitest 5's containsOnly",
    );
    assert.equal(
      completeForFreezes({ ...module(root, CARD), task: { containsOnly: false } }),
      true,
      'containsOnly wins over the source',
    );
    assert.equal(completeForFreezes(module(root, PAGE), { filtered: true }), false);
  });

  // Ticket qits-2046: what each shot says it shows, and the preset width it was taken at.
  /** Sends `payloads` (beside name and test: kind, viewport) for CARD and ends the run. */
  async function send(root, payloads, modules) {
    const vitest = { config: { reporters: [] } };
    const project = { config: { root, browser: { enabled: true } } };
    screenshotReferences({ freezes: true }).configureVitest({ vitest, project });
    const [reporter] = vitest.config.reporters;
    reporter.onTestRunStart([]);
    for (const payload of payloads) {
      await project.config.browser.commands.qitsFreeze(
        { testPath: join(root, CARD) },
        { test: 't', html: `<p>${payload.name}</p>`, route: null, records: [], ...payload },
      );
    }
    reporter.onTestRunEnd(modules ?? [module(root, CARD)]);
  }

  it('records the kind each shot gave, and null for none or one outside the enum', async () => {
    const root = app({ [CARD]: 'spec' });
    await send(root, [
      { name: 'data', kind: 'DATA' },
      { name: 'empty', kind: 'NO_DATA' },
      { name: 'waiting', kind: 'PENDING' },
      { name: 'refused', kind: 'ERROR' },
      { name: 'unsaid' },
      { name: 'odd', kind: 'data' },
    ]);
    assert.deepEqual(
      manifest(root).freezes.map((f) => [f.name, f.kind, f.viewport]),
      [
        ['data', 'DATA', null],
        ['empty', 'NO_DATA', null],
        ['odd', null, null],
        ['refused', 'ERROR', null],
        ['unsaid', null, null],
        ['waiting', 'PENDING', null],
      ],
    );
  });

  it('names the freeze of a shot at a preset width <name>-<viewport>.html, the name unchanged', async () => {
    const root = app({ [CARD]: 'spec' });
    await send(root, [
      ...['PHONE', 'TABLET', 'DESKTOP'].map((viewport) => ({
        name: 'menu/open',
        kind: 'DATA',
        viewport,
      })),
      { name: 'hover', kind: 'DATA', viewport: 'DESKTOP' },
      // A width outside the enum is a shot at the test's own viewport.
      { name: 'own', kind: 'DATA', viewport: 'WATCH' },
    ]);
    assert.deepEqual(
      manifest(root).freezes.map((f) => [f.file, f.name, f.viewport]),
      [
        [`${CARD}/hover-desktop.html`, 'hover', 'DESKTOP'],
        [`${CARD}/menu/open-desktop.html`, 'menu/open', 'DESKTOP'],
        [`${CARD}/menu/open-phone.html`, 'menu/open', 'PHONE'],
        [`${CARD}/menu/open-tablet.html`, 'menu/open', 'TABLET'],
        [`${CARD}/own.html`, 'own', null],
      ],
    );
    assert.equal(read(root, `${CARD}/menu/open-tablet.html`), '<p>menu/open</p>');
    assert.equal(freezeFile(CARD, 'detail: an epic', 'PHONE'), `${CARD}/detail-an-epic-phone.html`);
    assert.equal(freezeFile(CARD, 'detail: an epic'), `${CARD}/detail-an-epic.html`);
  });

  // Ticket qits-2083: the colour scheme each shot was taken in, with freezeScreenshots({ colorSchemes }).
  const BOTH = ['LIGHT', 'DARK'];

  it('names the freeze of a shot in a colour scheme with the scheme last, and records the option', async () => {
    const root = app({ [CARD]: 'spec' });
    await send(root, [
      ...['PHONE', 'DESKTOP'].flatMap((viewport) =>
        BOTH.map((colorScheme) => ({
          name: 'list',
          kind: 'DATA',
          viewport,
          colorScheme,
          colorSchemes: BOTH,
          colorSchemeReason: null,
        })),
      ),
      // An opt-out: one scheme, its reason recorded; a shot at the test's own viewport.
      {
        name: 'chart',
        kind: 'DATA',
        viewport: null,
        colorScheme: 'LIGHT',
        colorSchemes: BOTH,
        colorSchemeReason: 'no dark palette yet',
      },
      // A scheme outside the enum is no scheme; an empty reason is none.
      {
        name: 'odd',
        kind: 'DATA',
        colorScheme: 'DUSK',
        colorSchemes: BOTH,
        colorSchemeReason: ' ',
      },
    ]);
    const written = manifest(root);
    assert.deepEqual(written.colorSchemes, BOTH);
    assert.deepEqual(Object.keys(written), [
      'routes',
      'colorSchemes',
      'freezes',
      'byRoute',
      'outcomes',
    ]);
    assert.deepEqual(
      written.freezes.map((f) => [f.file, f.name, f.viewport, f.colorScheme, f.colorSchemeReason]),
      [
        [`${CARD}/chart-light.html`, 'chart', null, 'LIGHT', 'no dark palette yet'],
        [`${CARD}/list-desktop-dark.html`, 'list', 'DESKTOP', 'DARK', null],
        [`${CARD}/list-desktop-light.html`, 'list', 'DESKTOP', 'LIGHT', null],
        [`${CARD}/list-phone-dark.html`, 'list', 'PHONE', 'DARK', null],
        [`${CARD}/list-phone-light.html`, 'list', 'PHONE', 'LIGHT', null],
        [`${CARD}/odd.html`, 'odd', null, null, null],
      ],
    );
    assert.deepEqual(Object.keys(written.freezes[0]), [
      'file',
      'spec',
      'test',
      'name',
      'kind',
      'viewport',
      'colorScheme',
      'colorSchemeReason',
      'route',
      'records',
      'triggers',
    ]);
    assert.equal(read(root, `${CARD}/list-phone-dark.html`), '<p>list</p>');
    assert.equal(freezeFile(CARD, 'list', 'PHONE', 'DARK'), `${CARD}/list-phone-dark.html`);
    assert.equal(freezeFile(CARD, 'list', null, 'LIGHT'), `${CARD}/list-light.html`);
    assert.deepEqual(COLOR_SCHEMES, BOTH);
    assert.equal(FREEZE_COLOR_SCHEME_COMMAND, 'qitsColorScheme');
    assert.equal(RESET_COLOR_SCHEME, 'reset');
  });

  it('keeps the colour-scheme option across a run that froze nothing, and drops it with the option', async () => {
    const root = app({ [CARD]: 'spec' });
    const shot = { name: 'list', kind: 'DATA', colorSchemes: BOTH, colorSchemeReason: null };
    await send(
      root,
      BOTH.map((colorScheme) => ({ ...shot, colorScheme })),
    );
    // A run in which CARD did not run: nothing carried the option, the old manifest's stays.
    await send(root, [], []);
    assert.deepEqual(manifest(root).colorSchemes, BOTH);
    assert.deepEqual(
      manifest(root).freezes.map((f) => f.colorScheme),
      ['DARK', 'LIGHT'],
    );
    // A run whose payloads carry no option (the app dropped it): the keys go, as before it.
    await send(root, [{ name: 'list', kind: 'DATA', colorScheme: null, colorSchemes: null }]);
    const written = manifest(root);
    assert.equal('colorSchemes' in written, false);
    assert.deepEqual(
      written.freezes.map((f) => [f.file, 'colorScheme' in f]),
      [[`${CARD}/list.html`, false]],
    );
  });

  it('records the colour schemes the payloads carried in the orphan record (qits-2107)', async () => {
    const root = app({ [CARD]: 'spec' });
    const shot = { name: 'list', kind: 'DATA', colorSchemes: BOTH, colorSchemeReason: null };
    await send(
      root,
      BOTH.map((colorScheme) => ({ ...shot, colorScheme })),
    );
    assert.deepEqual(recorded(root).colorSchemes, ['light', 'dark']);
    assert.deepEqual(Object.keys(recorded(root)), [
      'version',
      'screenshotDirectory',
      'colorSchemes',
      'specs',
    ]);
    // Payloads without the option: null.
    await send(root, [{ name: 'list', kind: 'DATA', colorScheme: null, colorSchemes: null }]);
    assert.equal(recorded(root).colorSchemes, null);
    // A run that sent no payload: absent (the manifest keeps its own).
    await send(root, [], []);
    assert.equal('colorSchemes' in recorded(root), false);
  });

  it('emulates prefers-color-scheme on the Playwright page, and refuses without one', async () => {
    const calls = [];
    const page = { emulateMedia: async (options) => calls.push(options) };
    assert.equal(await emulateColorScheme({ page }, 'dark'), null);
    await emulateColorScheme({ page }, 'reset');
    assert.deepEqual(calls, [{ colorScheme: 'dark' }, { colorScheme: null }]);
    await assert.rejects(
      emulateColorScheme({ provider: { name: 'webdriverio' } }, 'dark'),
      /provider 'webdriverio' has no page to emulate it on\. Use the playwright provider/,
    );
    await assert.rejects(emulateColorScheme({ page }, 'DARK'), /takes 'light', 'dark' or 'reset'/);
    // Vitest 5's tester throws on a null first argument before the command is sent (qits-2083):
    // refused here too, so the browser half's Vitest 4 runs fail the same way if it sends one.
    await assert.rejects(
      emulateColorScheme({ page }, null),
      /not null \(Vitest 5's browser tester throws on a null command argument\)/,
    );
    assert.equal(calls.length, 2);
  });

  it('reads a manifest written before kind and viewport, and writes its kept entries back with null', async () => {
    const root = app({ [PAGE]: 'spec', [CARD]: 'spec' });
    const old = {
      file: `${PAGE}/list.html`,
      spec: PAGE,
      test: 't list',
      name: 'list',
      route: 'projects',
      records: [],
      triggers: ['projects:open'],
    };
    mkdirSync(join(root, DIR, PAGE), { recursive: true });
    writeFileSync(join(root, DIR, PAGE, 'list.html'), '<p>old</p>');
    writeFileSync(
      join(root, DIR, 'manifest.json'),
      `${JSON.stringify({ routes: [], freezes: [old], byRoute: { projects: [old.file] } })}\n`,
    );
    // PAGE did not run: its entry is kept as it was, and reads with the new fields as null.
    await send(root, [{ name: 'card', kind: 'DATA' }]);
    assert.deepEqual(manifest(root).freezes, [
      { ...old, kind: null, viewport: null },
      {
        file: `${CARD}/card.html`,
        spec: CARD,
        test: 't',
        name: 'card',
        kind: 'DATA',
        viewport: null,
        route: null,
        records: [],
        triggers: [],
      },
    ]);
    assert.equal(read(root, `${PAGE}/list.html`), '<p>old</p>');
    assert.deepEqual(manifest(root).byRoute, { projects: [old.file] });
  });

  it('takes another directory and other route specs', async () => {
    const root = app({ [CARD]: 'spec' });
    await run(root, {
      options: { freezes: { dir: 'out/freezes', routeSpecs: /card\.browser\.spec\.ts$/ } },
      shots: { [CARD]: { card: '<p>1</p>' } },
    });
    assert.deepEqual(manifest(root, 'out/freezes').byRoute, {
      projects: [`${CARD}/card.html`],
    });
    assert.deepEqual(manifest(root, 'out/freezes').routes, []);
  });

  // Ticket qits-2141: the data marks (data-qits-source/-item/-field/-derived) a shot shows.
  it('writes the data marks a shot sent, deduplicated and sorted, and no key when it sent none', async () => {
    const root = app({ [CARD]: 'spec' });
    await send(root, [
      {
        name: 'list',
        kind: 'DATA',
        dataMarks: [
          {
            source: 'qits-projects-service#listProjects',
            item: 'id=2',
            field: 'name',
            derived: [],
          },
          {
            source: 'qits-projects-service#listProjects',
            item: 'id=1',
            field: 'name',
            derived: [],
          },
          // A duplicate: collapses with the entry above.
          {
            source: 'qits-projects-service#listProjects',
            item: 'id=1',
            field: 'name',
            derived: [],
          },
          // Only the four fields are kept, and derived is coerced to a string array.
          { source: 'x', item: 'y', field: null, derived: [1, 'a.b'], extra: 'dropped' },
        ],
      },
      { name: 'empty', kind: 'DATA' },
    ]);
    const written = manifest(root);
    assert.deepEqual(
      written.freezes.map((f) => ['dataMarks' in f, f.dataMarks]),
      [
        [false, undefined],
        [
          true,
          [
            {
              source: 'qits-projects-service#listProjects',
              item: 'id=1',
              field: 'name',
              derived: [],
            },
            {
              source: 'qits-projects-service#listProjects',
              item: 'id=2',
              field: 'name',
              derived: [],
            },
            { source: 'x', item: 'y', field: null, derived: ['1', 'a.b'] },
          ],
        ],
      ],
    );
    assert.deepEqual(Object.keys(written.freezes[1]), [
      'file',
      'spec',
      'test',
      'name',
      'kind',
      'viewport',
      'route',
      'records',
      'triggers',
      'dataMarks',
    ]);
  });

  it('keeps the data marks of a freeze kept from a spec the run did not complete', async () => {
    const root = app({ [CARD]: 'spec' });
    const dataMarks = [{ source: 's', item: 'i', field: 'f', derived: [] }];
    await send(root, [{ name: 'list', kind: 'DATA', dataMarks }]);
    assert.deepEqual(manifest(root).freezes[0].dataMarks, dataMarks);
    // A run that failed before any shot: the old entry, and its data marks, are kept as they were.
    await send(root, [], [module(root, CARD, 'failed')]);
    assert.deepEqual(manifest(root).freezes[0].dataMarks, dataMarks);
  });
});

// The outcomes (ticket qits-2003): what the source declares, what the tests reached and showed.
const WORK_CREATE = 'src/app/routes/projects/[slug]/work/create/work-create.page.ts';
const PROJECTS_LAYOUT = 'src/app/routes/projects/projects.layout.ts';
const SHELL = 'src/app/layout/shell.layout.ts';
const MENU = 'src/app/ui/menu/menu.component.ts';
const ROOT_PAGE = 'src/app/routes/home.page.ts';
const BROKEN = 'src/app/routes/broken/broken.page.ts';
const DECLARATIONS = {
  'tsconfig.json': '{ "compilerOptions": { "paths": { "$layout/*": ["src/app/layout/*"] } } }',
  [WORK_CREATE]: `import { Component } from '@angular/core';
import { exit, outcomes, stay } from '@qits/angular';

@Component({ template: '' })
export class WorkCreatePage {
  readonly create = outcomes('create-work-item', {
    refused: stay(),
    created: exit('projects/:slug/work/detail/:id'),
  });
}
`,
  // A renamed import.
  [PROJECTS_LAYOUT]: `import { exit as leave, outcomes as declare } from '@qits/angular';

export class ProjectsLayout {
  readonly nav = declare('project-nav', { home: leave(\`projects\`) });
}
`,
  // A layout under the $layout alias, through a namespace import.
  [SHELL]: `import * as qits from '@qits/angular';

export class ShellLayout {
  readonly session = qits.outcomes('session', { 'signed-out': qits.stay() });
}
`,
  // Outside the routes directory.
  [MENU]: `import { outcomes, stay } from '@qits/angular';

export class Menu {
  readonly menu = outcomes('menu', { open: stay() });
}
`,
  // The routes directory itself is the empty route.
  [ROOT_PAGE]: `import { outcomes, stay } from '@qits/angular';

export class HomePage {
  readonly home = outcomes('home', { greeted: stay() });
}
`,
  [BROKEN]: `import { exit, outcomes, stay } from '@qits/angular';

const name = 'broken';
const path = 'projects';
const key = 'k';
const rest = {};
const other = () => stay();
export class BrokenPage {
  readonly a = outcomes(name, { a: stay() });
  readonly b = outcomes('b', {
    ...rest,
    [key]: stay(),
    c: other(),
    d: exit(path),
    ok: stay(),
  });
}
`,
  // Not counted: a spec, another package's outcomes(), and a file outside src/app.
  'src/app/routes/projects/projects.page.spec.ts': `import { outcomes, stay } from '@qits/angular';
outcomes('spec-only', { x: stay() });
`,
  'src/app/routes/projects/local.ts': `import { outcomes, stay } from './elsewhere';
// @qits/angular
outcomes('not-ours', { x: stay() });
`,
  'src/main.ts': `import { outcomes, stay } from '@qits/angular';
outcomes('main', { x: stay() });
`,
};

describe('declaredOutcomes', () => {
  it('reads page, layout, $layout, outside and renamed declarations, and the unreadable calls', () => {
    const root = app(DECLARATIONS);
    const { declared, unreadable } = declaredOutcomes({ root });
    assert.deepEqual(declared, [
      {
        route: '',
        interaction: 'home',
        outcome: 'greeted',
        kind: 'stay',
        to: null,
        global: false,
        triggered: true,
        file: ROOT_PAGE,
      },
      {
        route: 'broken',
        interaction: 'b',
        outcome: 'ok',
        kind: 'stay',
        to: null,
        global: false,
        triggered: true,
        file: BROKEN,
      },
      {
        route: 'projects',
        interaction: 'project-nav',
        outcome: 'home',
        kind: 'exit',
        to: 'projects',
        global: true,
        triggered: true,
        file: PROJECTS_LAYOUT,
      },
      {
        route: 'projects/:slug/work/create',
        interaction: 'create-work-item',
        outcome: 'created',
        kind: 'exit',
        to: 'projects/:slug/work/detail/:id',
        global: false,
        triggered: true,
        file: WORK_CREATE,
      },
      {
        route: 'projects/:slug/work/create',
        interaction: 'create-work-item',
        outcome: 'refused',
        kind: 'stay',
        to: null,
        global: false,
        triggered: true,
        file: WORK_CREATE,
      },
      {
        route: null,
        interaction: 'menu',
        outcome: 'open',
        kind: 'stay',
        to: null,
        global: true,
        triggered: true,
        file: MENU,
      },
      {
        route: null,
        interaction: 'session',
        outcome: 'signed-out',
        kind: 'stay',
        to: null,
        global: true,
        triggered: true,
        file: SHELL,
      },
    ]);
    assert.deepEqual(unreadable, [
      { file: BROKEN, line: 9, why: 'its interaction is not a string literal' },
      { file: BROKEN, line: 11, why: 'a spread' },
      { file: BROKEN, line: 12, why: 'a computed key' },
      {
        file: BROKEN,
        line: 13,
        why: 'the entry c is not an exit(), stay(), returnTo() or external() call',
      },
      { file: BROKEN, line: 14, why: 'the exit d is not given a string literal' },
    ]);
  });

  it('takes another routes directory', () => {
    const root = app({
      'src/app/pages/projects/[slug]/detail.page.ts': DECLARATIONS[MENU],
    });
    assert.deepEqual(
      declaredOutcomes({ root, routes: 'src/app/pages' }).declared.map((d) => [d.route, d.global]),
      [['projects/:slug', false]],
    );
    assert.deepEqual(
      declaredOutcomes({ root }).declared.map((d) => [d.route, d.global]),
      [[null, true]],
    );
  });

  it('needs no typescript without a declaration, and names it when one needs it', () => {
    const outside = mkdtempSync(join(tmpdir(), 'qits-outcomes-'));
    after(() => rmSync(outside, { recursive: true, force: true }));
    mkdirSync(join(outside, 'src/app'), { recursive: true });
    writeFileSync(join(outside, 'src/app/plain.ts'), 'export const x = 1;\n');
    assert.deepEqual(declaredOutcomes({ root: outside }), { declared: [], unreadable: [] });
    writeFileSync(join(outside, 'src/app/menu.ts'), DECLARATIONS[MENU]);
    assert.throws(
      () => declaredOutcomes({ root: outside }),
      /the package typescript does not resolve/,
    );
  });
});

describe('declaredOutcomes, the other kinds and the triggered option', () => {
  const KINDS_PAGE = 'src/app/routes/sign-in/sign-in.page.ts';

  it('reads returnTo(), external() and { triggered }, and names what it cannot read', () => {
    const root = app({
      [KINDS_PAGE]: `import { exit, external, outcomes, returnTo, stay } from '@qits/angular';

const site = 'idp';
const options = { triggered: false };
export class SignInPage {
  readonly back = outcomes('back', { home: returnTo(), idp: external('idp') }, { triggered: false });
  readonly link = outcomes('link', { open: exit('') }, { triggered: true });
  readonly empty = outcomes('empty', { open: stay() }, {});
  readonly a = outcomes('a', { x: stay() }, options);
  readonly b = outcomes('b', { x: stay() }, { ...options });
  readonly c = outcomes('c', { x: stay() }, { triggered: 0 });
  readonly d = outcomes('d', { x: stay() }, { other: false });
  readonly e = outcomes('e', { x: external(site) });
}
`,
    });
    const { declared, unreadable } = declaredOutcomes({ root });
    const page = (interaction, outcome, kind, to, triggered) => ({
      route: 'sign-in',
      interaction,
      outcome,
      kind,
      to,
      global: false,
      triggered,
      file: KINDS_PAGE,
    });
    assert.deepEqual(declared, [
      page('back', 'home', 'returnTo', null, false),
      page('back', 'idp', 'external', 'idp', false),
      page('empty', 'open', 'stay', null, true),
      page('link', 'open', 'exit', '', true),
    ]);
    const why = 'its options are not an object literal of triggered: true or false';
    assert.deepEqual(unreadable, [
      { file: KINDS_PAGE, line: 9, why },
      { file: KINDS_PAGE, line: 10, why },
      { file: KINDS_PAGE, line: 11, why },
      { file: KINDS_PAGE, line: 12, why },
      { file: KINDS_PAGE, line: 13, why: 'the external x is not given a string literal' },
    ]);
  });

  it('runs over any file list, with another module for the API', () => {
    const ts = createRequire(import.meta.url)('typescript');
    const read = readOutcomes({
      ts,
      files: [
        {
          file: 'src/lib/x.ts',
          text: "import { outcomes, stay } from './api';\noutcomes('x', { y: stay() });\n",
          scope: { route: 'x', global: false },
        },
        {
          file: 'src/lib/z.ts',
          text: "import { outcomes, stay } from '@qits/angular';\noutcomes('z', { y: stay() });\n",
          scope: { route: null, global: true },
        },
      ],
      from: (specifier) => specifier === './api',
    });
    assert.deepEqual(read, {
      declared: [
        {
          route: 'x',
          interaction: 'x',
          outcome: 'y',
          kind: 'stay',
          to: null,
          global: false,
          triggered: true,
          file: 'src/lib/x.ts',
        },
      ],
      unreadable: [],
    });
  });
});

describe('the library’s own outcomes', () => {
  const shipped = libraryOutcomes();
  const strip = ({ provides: _provides, ...entry }) => entry;
  const byInteraction = (...names) =>
    shipped.filter((entry) => names.includes(entry.interaction)).map(strip);

  it(`ships ${LIBRARY_OUTCOMES} as the library's source declares it now (else: ${REGENERATE})`, async () => {
    const committed = readFileSync(new URL(`../../${LIBRARY_OUTCOMES}`, import.meta.url), 'utf8');
    assert.equal(
      committed,
      await libraryOutcomesText(),
      `${LIBRARY_OUTCOMES} is stale: run ${REGENERATE} and commit the file.`,
    );
  });

  it('declares the sign-in callback page, the session expiry and the session guard', () => {
    assert.deepEqual(
      shipped.map((e) => [
        `${e.interaction}:${e.outcome}`,
        e.kind,
        e.to,
        e.triggered,
        e.route,
        e.global,
      ]),
      [
        ['sign-in:failed', 'stay', null, false, 'auth/callback', false],
        ['sign-in:succeeded', 'returnTo', null, false, 'auth/callback', false],
        ['sign-in-failed:restarted', 'exit', '', true, 'auth/callback', false],
        ['session-expired:signedOut', 'external', 'idp', false, null, true],
        ['session-expired:unavailable', 'exit', 'auth/callback', false, null, true],
        ['session-guard:signedOut', 'external', 'idp', false, null, true],
        ['session-guard:unavailable', 'exit', 'auth/callback', false, null, true],
      ],
    );
  });

  it('joins the session expiry to an app that sends platform calls with the bearer', () => {
    const intercepted = app({
      'src/app/app.config.ts': `import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { qitsBearerInterceptor } from '@qits/angular';
export const config = { providers: [provideHttpClient(withInterceptors([qitsBearerInterceptor]))] };
`,
    });
    assert.deepEqual(
      declaredOutcomes({ root: intercepted }).declared,
      byInteraction('session-expired'),
    );
    const fetching = app({
      'src/app/ui/asset.ts': `import { inject } from '@angular/core';
import { QitsBearerFetch } from '@qits/angular';
export class Asset {
  private readonly fetcher = inject(QitsBearerFetch);
}
`,
    });
    assert.deepEqual(
      declaredOutcomes({ root: fetching }).declared,
      byInteraction('session-expired'),
    );
    const neither = app({
      'src/app/app.config.ts': `import { qitsSignedInGuard } from '@qits/angular';
export const guard = qitsSignedInGuard;
`,
    });
    assert.deepEqual(declaredOutcomes({ root: neither }).declared, byInteraction('session-guard'));
  });

  it('joins an app that imports what brings them in, by name or through a namespace', () => {
    const root = app({
      'src/app/app.routes.ts': `import { qitsAuthCallbackRoute, qitsSignedInGuard as signedIn } from '@qits/angular';
export const routes = [qitsAuthCallbackRoute, { path: '', canActivate: [signedIn], children: [] }];
`,
    });
    assert.deepEqual(
      declaredOutcomes({ root }).declared,
      byInteraction('sign-in', 'sign-in-failed', 'session-guard'),
    );
    const namespaced = app({
      'src/app/app.config.ts': `import * as qits from '@qits/angular';
export const config = { providers: [qits.provideQitsBearerSignIn({ clientId: 'x' })] };
`,
    });
    assert.deepEqual(
      declaredOutcomes({ root: namespaced }).declared,
      byInteraction('sign-in', 'sign-in-failed'),
    );
  });

  it('stays out of an app that imports none of it, or only its types, or only in a spec', () => {
    const root = app({
      'src/app/app.config.ts': `import { provideQitsIntegration } from '@qits/angular';
import type { QitsSession } from '@qits/angular';
import { type qitsSignedInGuard } from '@qits/angular';
export const config = { providers: [provideQitsIntegration()] };
`,
      'src/app/app.spec.ts': "import { qitsAuthCallbackRoute } from '@qits/angular';\n",
    });
    assert.deepEqual(declaredOutcomes({ root }), { declared: [], unreadable: [] });
  });

  it('sorts them among the app’s own', () => {
    const root = app({
      [MENU]: DECLARATIONS[MENU],
      [ROOT_PAGE]: `import { outcomes, qitsSignedInGuard, stay } from '@qits/angular';
export const guard = qitsSignedInGuard;
export class HomePage {
  readonly home = outcomes('home', { greeted: stay() });
}
`,
    });
    assert.deepEqual(
      declaredOutcomes({ root }).declared.map((e) => `${e.route}|${e.interaction}:${e.outcome}`),
      [
        '|home:greeted',
        'null|menu:open',
        'null|session-guard:signedOut',
        'null|session-guard:unavailable',
      ],
    );
  });

  it('are gaps when no test reaches them, and ask no screenshot of an untriggered one', () => {
    const declared = byInteraction('sign-in', 'sign-in-failed', 'session-guard');
    assert.deepEqual(outcomeGaps({ declared, unreadable: [], manifest: undefined }), [
      'sign-in:failed (auth/callback): no browser test reaches it.',
      'sign-in:succeeded (auth/callback): no browser test reaches it.',
      'sign-in-failed:restarted (auth/callback): no browser test reaches it.',
      'sign-in-failed:restarted: no screenshot of auth/callback shows its trigger. Add a screenshot test where it is visible, with another provider state if needed (an open menu, a loaded list).',
      'session-guard:signedOut (app-wide): no browser test reaches it.',
      'session-guard:unavailable (app-wide): no browser test reaches it.',
    ]);
    const fired = (interaction, outcome, kind, freeze = null) => ({
      spec: 'src/app/routes/auth.page.browser.spec.ts',
      test: 't',
      route: interaction === 'session-guard' ? 'projects' : 'auth/callback',
      interaction,
      outcome,
      kind,
      freeze,
    });
    const manifest = {
      freezes: [
        {
          file: 'f.html',
          route: 'auth/callback',
          triggers: ['sign-in-failed:restarted'],
        },
      ],
      outcomes: {
        fired: [
          fired('sign-in', 'succeeded', 'returnTo'),
          fired('sign-in', 'failed', 'stay', 'f.html'),
          fired('sign-in-failed', 'restarted', 'exit'),
          fired('session-guard', 'signedOut', 'external'),
          fired('session-guard', 'unavailable', 'exit'),
        ],
      },
    };
    assert.deepEqual(outcomeGaps({ declared, unreadable: [], manifest }), []);
    // A stay still needs its screenshot, untriggered or not.
    manifest.outcomes.fired[1] = fired('sign-in', 'failed', 'stay');
    assert.deepEqual(outcomeGaps({ declared, unreadable: [], manifest }), [
      'sign-in:failed (auth/callback): a stay needs a screenshot after it is reached.',
    ]);
  });
});

describe('outcomes in the freeze manifest', () => {
  const PAGE = 'src/app/routes/projects/[slug]/work/create/work-create.page.browser.spec.ts';
  const CARD = 'src/app/ui/card/card.browser.spec.ts';
  const DIR = 'src/testing/browser/freezes';
  const module = (root, spec, state = 'passed') => ({
    moduleId: join(root, spec),
    state: () => state,
    errors: () => [],
    children: { allTests: () => [{ result: () => ({ state }) }] },
  });
  const fire = (test, outcome, route = 'projects/:slug/work/create') => ({
    interaction: 'create-work-item',
    outcome,
    kind: outcome === 'created' ? 'exit' : 'stay',
    to: null,
    spec: 'ignored: the command context names the spec',
    test,
    route,
  });
  /**
   * A run: `steps` per spec, in order, each
   * `['shot', test, name, outcomes, triggers, viewport?, colorScheme?]` or
   * `['fired', test, ...outcome names]`; `modules` the outcome of each spec (default passed).
   */
  async function run(root, steps, modules) {
    const vitest = { config: { reporters: [] } };
    const project = { config: { root, browser: { enabled: true } } };
    screenshotReferences({ freezes: true }).configureVitest({ vitest, project });
    const [reporter] = vitest.config.reporters;
    const { qitsFreeze, qitsOutcomes } = project.config.browser.commands;
    reporter.onTestRunStart([]);
    for (const [spec, list] of Object.entries(steps)) {
      const context = { testPath: join(root, spec) };
      for (const [what, test, ...rest] of list) {
        if (what === 'fired') {
          qitsOutcomes(
            context,
            rest.map((outcome) => fire(test, outcome)),
          );
        } else {
          const [name, outcomes, triggers, viewport, colorScheme] = rest;
          await qitsFreeze(context, {
            name,
            test,
            html: '<p></p>',
            route: 'projects/:slug/work/create',
            records: [],
            assets: [],
            outcomes,
            triggers,
            kind: 'DATA',
            viewport,
            colorScheme,
            colorSchemes: colorScheme ? ['LIGHT', 'DARK'] : null,
          });
        }
      }
    }
    reporter.onTestRunEnd(modules ?? Object.keys(steps).map((spec) => module(root, spec)));
  }
  const manifest = (root) => readFreezeManifest(join(root, DIR));

  it('lists the declared and fired outcomes, links each fire to the first shot after it, and the triggers', async () => {
    const root = app({ [PAGE]: 'spec', [CARD]: 'spec', [WORK_CREATE]: DECLARATIONS[WORK_CREATE] });
    await run(root, {
      [PAGE]: [
        ['shot', 'creates', 'empty', 0, ['create-work-item:refused', 'create-work-item:created']],
        ['shot', 'refuses', 'before', 0, []],
        ['shot', 'refuses', 'refused', 1, ['create-work-item:created', 'create-work-item:created']],
        ['shot', 'refuses', 'later', 2, []],
        // Sent after the test, as recordOutcomes() does: refused before the "refused" shot, then
        // refused again before "later"; "creates" reached created after its only shot.
        ['fired', 'refuses', 'refused', 'refused', 'refused'],
        ['fired', 'creates', 'created'],
      ],
      [CARD]: [['fired', 'opens', 'refused']],
    });
    const { freezes, outcomes } = manifest(root);
    assert.deepEqual(
      freezes.map((f) => [f.name, f.triggers]),
      [
        ['before', []],
        ['empty', ['create-work-item:created', 'create-work-item:refused']],
        ['later', []],
        ['refused', ['create-work-item:created']],
      ],
    );
    assert.deepEqual(outcomes.declared, declaredOutcomes({ root }).declared);
    assert.equal(outcomes.declared.length, 2);
    const file = (name) => `${PAGE}/${name}.html`;
    assert.deepEqual(outcomes.fired, [
      {
        spec: PAGE,
        test: 'creates',
        route: 'projects/:slug/work/create',
        interaction: 'create-work-item',
        outcome: 'created',
        kind: 'exit',
        freeze: null,
      },
      ...[file('refused'), file('later'), null].map((freeze) => ({
        spec: PAGE,
        test: 'refuses',
        route: 'projects/:slug/work/create',
        interaction: 'create-work-item',
        outcome: 'refused',
        kind: 'stay',
        freeze,
      })),
      // Not a page spec: no route, as for its freezes.
      {
        spec: CARD,
        test: 'opens',
        route: null,
        interaction: 'create-work-item',
        outcome: 'refused',
        kind: 'stay',
        freeze: null,
      },
    ]);
  });

  it('keeps the fired outcomes of a spec a partial run skipped or failed, and drops a gone spec’s', async () => {
    const other = 'src/app/routes/projects/projects.page.browser.spec.ts';
    const gone = 'src/app/routes/gone/gone.page.browser.spec.ts';
    const root = app({ [PAGE]: 'spec', [CARD]: 'spec', [other]: 'spec', [gone]: 'spec' });
    await run(root, {
      [PAGE]: [['fired', 'refuses', 'refused']],
      [CARD]: [['fired', 'opens', 'refused']],
      [other]: [['fired', 'lists', 'refused']],
      [gone]: [['fired', 'goes', 'refused']],
    });
    rmSync(join(root, gone));
    // PAGE ran completely and reached nothing now; CARD failed; `other` did not run.
    await run(root, { [PAGE]: [], [CARD]: [['fired', 'opens', 'created']] }, [
      module(root, PAGE),
      module(root, CARD, 'failed'),
    ]);
    assert.deepEqual(
      manifest(root).outcomes.fired.map((f) => [f.spec, f.test, f.outcome]),
      [
        [other, 'lists', 'refused'],
        [CARD, 'opens', 'refused'],
      ],
    );
  });

  // Ticket qits-2046: a shot at the preset widths is three freezes, PHONE first; the link a
  // reader follows is the DESKTOP one, and the first freeze when the shot has no DESKTOP.
  it("links a fire to the DESKTOP freeze of the first shot after it, else to that shot's first", async () => {
    const root = app({ [PAGE]: 'spec' });
    const widths = (test, name, outcomes, viewports = ['PHONE', 'TABLET', 'DESKTOP']) =>
      viewports.map((viewport) => ['shot', test, name, outcomes, [], viewport]);
    await run(root, {
      [PAGE]: [
        ...widths('refuses', 'before', 0),
        ...widths('refuses', 'refused', 1),
        ...widths('refuses', 'later', 2, ['PHONE', 'TABLET']),
        ['fired', 'refuses', 'refused', 'refused'],
      ],
    });
    assert.deepEqual(
      manifest(root).outcomes.fired.map((f) => f.freeze),
      [`${PAGE}/refused-desktop.html`, `${PAGE}/later-phone.html`],
    );
  });

  // Ticket qits-2083: of a shot's schemes, the link is the first it took (LIGHT unless left out).
  it('links a fire to the first colour scheme of the DESKTOP freeze of the shot after it', async () => {
    const root = app({ [PAGE]: 'spec' });
    const shots = (test, name, outcomes, schemes) =>
      ['PHONE', 'DESKTOP'].flatMap((viewport) =>
        schemes.map((scheme) => ['shot', test, name, outcomes, [], viewport, scheme]),
      );
    await run(root, {
      [PAGE]: [
        ...shots('refuses', 'before', 0, ['LIGHT', 'DARK']),
        ...shots('refuses', 'refused', 1, ['LIGHT', 'DARK']),
        ...shots('refuses', 'later', 2, ['DARK']),
        ['fired', 'refuses', 'refused', 'refused'],
      ],
    });
    assert.deepEqual(
      manifest(root).outcomes.fired.map((f) => f.freeze),
      [`${PAGE}/refused-desktop-light.html`, `${PAGE}/later-desktop-dark.html`],
    );
  });

  it('replaces what a retried test sent before', async () => {
    const root = app({ [PAGE]: 'spec' });
    await run(root, {
      [PAGE]: [
        ['fired', 'refuses', 'refused', 'refused'],
        ['fired', 'refuses', 'created'],
      ],
    });
    assert.deepEqual(
      manifest(root).outcomes.fired.map((f) => f.outcome),
      ['created'],
    );
  });
});

describe('qits-angular screenshots --check, the outcome gaps', () => {
  const PAGE = 'src/app/routes/projects/[slug]/work/create/work-create.page.browser.spec.ts';
  const DIR = 'src/testing/browser/freezes';
  const check = (root, args = [], env = {}) => {
    const out = [];
    const err = [];
    const code = screenshots(['--check', ...args], {
      cwd: root,
      env,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const withManifest = (files, manifest, dir = DIR) =>
    app({ ...files, [`${dir}/manifest.json`]: JSON.stringify(manifest) });
  const freeze = (route, triggers, name = 'x') => ({
    file: `${PAGE}/${name}.html`,
    spec: PAGE,
    test: 't',
    name,
    route,
    records: [],
    triggers,
  });
  const fired = (interaction, outcome, route, freezeFile = null) => ({
    spec: PAGE,
    test: 't',
    route,
    interaction,
    outcome,
    kind: 'stay',
    freeze: freezeFile,
  });
  const CREATE = 'projects/:slug/work/create';
  const declarations = {
    'tsconfig.json': DECLARATIONS['tsconfig.json'],
    [WORK_CREATE]: DECLARATIONS[WORK_CREATE],
    [PROJECTS_LAYOUT]: DECLARATIONS[PROJECTS_LAYOUT],
    [MENU]: DECLARATIONS[MENU],
  };

  it('names an unreached outcome, a stay without a freeze, a trigger no screenshot shows, and an unreadable call', () => {
    const root = withManifest(
      { ...declarations, [BROKEN]: DECLARATIONS[BROKEN] },
      {
        freezes: [
          // On another route: does not show the page's trigger, but the layout's subtree has it.
          freeze('projects/:slug', ['create-work-item:created', 'project-nav:home']),
          freeze(null, ['menu:open'], 'menu'),
        ],
        outcomes: {
          fired: [
            // On its page, but no shot after it.
            fired('create-work-item', 'refused', CREATE),
            // In the layout's subtree, anywhere for the app-wide menu.
            fired('project-nav', 'home', 'projects/:slug'),
            fired('menu', 'open', null, `${PAGE}/menu.html`),
            // On another page: does not reach the page's created.
            fired('create-work-item', 'created', 'projects/:slug'),
          ],
        },
      },
    );
    const { code, err } = check(root);
    assert.equal(code, 0, 'report-only');
    const gaps = err.split('\n');
    assert.match(
      gaps[0],
      /: 11 outcome gap\(s\), report-only \(they fail the check with --enforce-outcomes\):$/,
    );
    assert.deepEqual(gaps.slice(1), [
      '  b:ok (broken): no browser test reaches it.',
      '  b:ok: no screenshot of broken shows its trigger. Add a screenshot test where it is visible, with another provider state if needed (an open menu, a loaded list).',
      '  create-work-item:created (projects/:slug/work/create): no browser test reaches it.',
      '  create-work-item:created: no screenshot of projects/:slug/work/create shows its trigger. Add a screenshot test where it is visible, with another provider state if needed (an open menu, a loaded list).',
      '  create-work-item:refused (projects/:slug/work/create): a stay needs a screenshot after it is reached.',
      '  create-work-item:refused: no screenshot of projects/:slug/work/create shows its trigger. Add a screenshot test where it is visible, with another provider state if needed (an open menu, a loaded list).',
      `  ${BROKEN}:9: an outcomes() call that cannot be read statically (its interaction is not a string literal).`,
      `  ${BROKEN}:11: an outcomes() call that cannot be read statically (a spread).`,
      `  ${BROKEN}:12: an outcomes() call that cannot be read statically (a computed key).`,
      `  ${BROKEN}:13: an outcomes() call that cannot be read statically (the entry c is not an exit(), stay(), returnTo() or external() call).`,
      `  ${BROKEN}:14: an outcomes() call that cannot be read statically (the exit d is not given a string literal).`,
    ]);
  });

  it('checks a layout once for its subtree and an app-wide outcome anywhere', () => {
    const root = withManifest(declarations, {
      freezes: [freeze('projects', ['project-nav:home']), freeze(null, ['menu:open'], 'menu')],
      outcomes: {
        fired: [fired('project-nav', 'home', 'projects'), fired('menu', 'open', null, 'm.html')],
      },
    });
    const { err } = check(root);
    assert.doesNotMatch(err, /project-nav|menu:open/);
    // Outside the layout's subtree, neither fire nor shot counts for it.
    const elsewhere = withManifest(declarations, {
      freezes: [freeze('teams', ['project-nav:home'])],
      outcomes: { fired: [fired('project-nav', 'home', 'teams')] },
    });
    const gaps = check(elsewhere).err;
    assert.match(gaps, /project-nav:home \(projects and below\): no browser test reaches it\./);
    assert.match(
      gaps,
      /project-nav:home: no screenshot of projects or a route below it shows its trigger\./,
    );
    assert.match(gaps, /menu:open \(app-wide\): no browser test reaches it\./);
    assert.match(gaps, /menu:open: no screenshot shows its trigger\./);
    // Checked once, not once per page.
    assert.equal(gaps.match(/project-nav:home \(/g).length, 1);
  });

  it('exits 1 on an outcome gap with --enforce-outcomes, and 0 when there is none', () => {
    const root = withManifest(
      { [MENU]: DECLARATIONS[MENU] },
      { freezes: [], outcomes: { fired: [] } },
    );
    const enforced = check(root, ['--enforce-outcomes']);
    assert.equal(enforced.code, 1);
    assert.match(
      enforced.err,
      /: 2 outcome gap\(s\):\n  menu:open \(app-wide\): no browser test reaches it\./,
    );
    assert.doesNotMatch(enforced.err, /report-only/);
    // An update run lists them and passes.
    const update = check(root, ['--enforce-outcomes'], { UPDATE_SNAPSHOT: 'all' });
    assert.equal(update.code, 0);
    assert.match(update.out, /2 outcome gap\(s\):[\s\S]*This is an update run/);

    const covered = withManifest(
      { [MENU]: DECLARATIONS[MENU] },
      {
        freezes: [freeze(null, ['menu:open'])],
        outcomes: { fired: [fired('menu', 'open', null, `${PAGE}/x.html`)] },
      },
    );
    const passed = check(covered, ['--enforce-outcomes']);
    assert.equal(passed.code, 0);
    assert.equal(passed.err, '');
    assert.match(passed.out, /every declared outcome \(1\) is reached by a test/);
  });

  it('reports nothing for an app without declarations, and says when the manifest is missing', () => {
    const none = app({ 'src/app/app.ts': 'export const x = 1;\n' });
    const quiet = check(none, ['--enforce-outcomes']);
    assert.equal(quiet.code, 0);
    assert.equal(quiet.err, '');
    assert.doesNotMatch(quiet.out, /outcome/);

    const missing = app({ [MENU]: DECLARATIONS[MENU] });
    const { code, err } = check(missing, ['--enforce-outcomes']);
    assert.equal(code, 1);
    assert.match(err, /no freeze manifest at src\/testing\/browser\/freezes\/manifest\.json/);
  });

  it('takes --freezes and --routes', () => {
    const root = withManifest(
      { 'src/app/pages/projects/projects.page.ts': DECLARATIONS[MENU] },
      {
        freezes: [freeze('projects', ['menu:open'])],
        outcomes: { fired: [fired('menu', 'open', 'projects', 'x.html')] },
      },
      'out/freezes',
    );
    assert.equal(
      check(root, ['--enforce-outcomes', '--freezes', 'out/freezes', '--routes', 'src/app/pages'])
        .code,
      0,
    );
    // Without --routes the file is app-wide, which these fires also satisfy; without --freezes no manifest.
    assert.equal(check(root, ['--enforce-outcomes', '--freezes', 'out/freezes']).code, 0);
    assert.equal(check(root, ['--enforce-outcomes']).code, 1);
  });
});

// Ticket qits-2225: a layout's or app-wide trigger is judged per route. Each page route whose frozen
// HTML renders it must list it in the triggers of one of its own freezes.
describe('outcomeGaps, the triggers each route renders (qits-2225)', () => {
  const entry = (interaction, outcome, route, global, triggered = true) => ({
    route,
    interaction,
    outcome,
    kind: 'stay',
    to: null,
    global,
    triggered,
    file: 'src/app/x.ts',
  });
  const MENU_OPEN = entry('menu', 'open', null, true);
  const gap = (name, route) =>
    `${name} (${route}): ${route} renders its trigger, but none of its own screenshots shows it. ` +
    `Add a screenshot of ${route} where it is visible (an open menu, an expanded section).`;
  /** A freezes directory holding `html` (file → content), and the manifest over it. */
  const freezesOf = (html, freezes, routes) => {
    const root = app(Object.fromEntries(Object.entries(html).map(([f, c]) => [`freezes/${f}`, c])));
    return { freezesDir: join(root, 'freezes'), manifest: { routes, freezes } };
  };
  const shot = (route, file, triggers) => ({ file, route, triggers });
  const ROUTES = [
    { path: 'a', fullPath: 'a', entry: true },
    { path: 'b', fullPath: 'b', entry: true },
  ];
  const MENU_HTML =
    '<!doctype html>\n<html><head><style>[data-qits-outcome="menu:styled"] { color: red }</style>' +
    '</head><body><nav title="a > b" data-qits-outcome="menu:open"><a href="#">Open</a></nav>' +
    '</body></html>\n';
  /** The gaps the per-route rule adds: those with `freezesDir` the same call without it lacks. */
  const added = (declared, { freezesDir, manifest }) => {
    const without = outcomeGaps({ declared, unreadable: [], manifest });
    return outcomeGaps({ declared, unreadable: [], manifest, freezesDir }).filter(
      (g) => !without.includes(g),
    );
  };

  it('names the route that renders an app-wide trigger none of its own screenshots shows', () => {
    const html = { 'a.html': MENU_HTML, 'b.html': MENU_HTML, 'b2.html': MENU_HTML };
    const onlyA = freezesOf(
      html,
      [shot('a', 'a.html', ['menu:open']), shot('b', 'b.html', []), shot('b', 'b2.html', [])],
      ROUTES,
    );
    assert.deepEqual(added([MENU_OPEN], onlyA), [gap('menu:open', 'b')]);
    // The old rule saw it shown in scope: no floor gap.
    assert.deepEqual(
      outcomeGaps({ declared: [MENU_OPEN], unreadable: [], manifest: onlyA.manifest }).filter((g) =>
        g.includes('shows its trigger'),
      ),
      [],
    );
    // One of b's screenshots showing it is enough.
    const both = freezesOf(
      html,
      [
        shot('a', 'a.html', ['menu:open']),
        shot('b', 'b.html', []),
        shot('b', 'b2.html', ['menu:open']),
      ],
      ROUTES,
    );
    assert.deepEqual(added([MENU_OPEN], both), []);
  });

  it('asks nothing of a mark not declared, declared triggered: false, or a page’s own', () => {
    const html = {
      'a.html': MENU_HTML,
      'b.html':
        '<html><body><button data-qits-outcome="stray:mark guard:out page:go">x</button></body></html>',
    };
    const declared = [
      MENU_OPEN,
      entry('guard', 'out', null, true, false),
      entry('page', 'go', 'b', false),
    ];
    const frozen = freezesOf(
      html,
      [shot('a', 'a.html', ['menu:open']), shot('b', 'b.html', [])],
      ROUTES,
    );
    assert.deepEqual(added(declared, frozen), []);
    // The page's own entry keeps its single floor gap, not a second one per route.
    assert.deepEqual(
      outcomeGaps({ declared, unreadable: [], ...frozen }).filter((g) => g.startsWith('page:go')),
      [
        'page:go (b): no browser test reaches it.',
        'page:go: no screenshot of b shows its trigger. Add a screenshot test where it is visible, with another provider state if needed (an open menu, a loaded list).',
      ],
    );
  });

  it('keeps a layout’s trigger to its subtree, and the root route is / for a null route', () => {
    const nav = entry('nav', 'home', 'projects', true);
    const html = { 'r.html': '<p data-qits-outcome="nav:home menu:open"></p>' };
    const frozen = freezesOf(
      html,
      [shot(null, 'r.html', []), shot('projects/:id', 'r.html', []), shot('teams', 'r.html', [])],
      [
        { path: '', fullPath: '', entry: true },
        { path: 'projects/:id', fullPath: 'projects/:id', entry: true },
        { path: 'teams', fullPath: 'teams', entry: true },
      ],
    );
    assert.deepEqual(added([nav, MENU_OPEN], frozen), [
      gap('menu:open', '/'),
      gap('menu:open', 'projects/:id'),
      gap('nav:home', 'projects/:id'),
      gap('menu:open', 'teams'),
    ]);
  });

  it('offers nothing without the freezes directory, or from a missing freeze file', () => {
    const frozen = freezesOf(
      { 'a.html': MENU_HTML },
      [shot('a', 'a.html', ['menu:open']), shot('b', 'gone.html', [])],
      ROUTES,
    );
    assert.deepEqual(added([MENU_OPEN], frozen), []);
    const withB = freezesOf({ 'b.html': MENU_HTML }, [shot('b', 'b.html', [])], ROUTES);
    assert.ok(
      outcomeGaps({ declared: [MENU_OPEN], unreadable: [], manifest: withB.manifest }).every(
        (g) => !g.includes('renders its trigger'),
      ),
    );
  });

  it('reads the marks of the frozen tags, decoded, and not the CSS', () => {
    assert.deepEqual(
      [
        ...frozenMarks(
          '<html><head><style>[data-qits-outcome="css:only"]{}</style></head><body>' +
            '<a title="x > &quot;y&quot;" data-qits-outcome=" a:b  c:d&amp;e ">x</a>' +
            '<p>data-qits-outcome="text:only"</p><svg><g data-qits-outcome="svg:g"></g></svg>' +
            '</body></html>',
        ),
      ].sort(),
      ['a:b', 'c:d&e', 'svg:g'],
    );
  });

  it('is named by --check, from the --freezes directory', () => {
    const PAGE = 'src/app/routes/teams/teams.page.browser.spec.ts';
    const DIR = 'src/testing/browser/freezes';
    const freeze = (route, triggers, name) => ({
      file: `${PAGE}/${name}.html`,
      spec: PAGE,
      test: 't',
      name,
      route,
      records: [],
      triggers,
    });
    const root = app({
      [MENU]: DECLARATIONS[MENU],
      [`${DIR}/${PAGE}/home.html`]: MENU_HTML,
      [`${DIR}/${PAGE}/teams.html`]: MENU_HTML,
      [`${DIR}/manifest.json`]: JSON.stringify({
        routes: [
          { path: '', fullPath: '', entry: true },
          { path: 'teams', fullPath: 'teams', entry: true },
        ],
        freezes: [freeze(null, ['menu:open'], 'home'), freeze('teams', [], 'teams')],
        outcomes: {
          fired: [
            {
              spec: PAGE,
              test: 't',
              route: null,
              interaction: 'menu',
              outcome: 'open',
              kind: 'stay',
              freeze: `${PAGE}/home.html`,
            },
          ],
        },
      }),
    });
    const out = [];
    const err = [];
    const code = screenshots(['--check', '--enforce-outcomes'], {
      cwd: root,
      env: {},
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    });
    assert.equal(code, 1);
    assert.deepEqual(err.join('\n').split('\n').slice(1), [`  ${gap('menu:open', 'teams')}`]);
  });
});

// Ticket qits-2049: a checked route (manifest.routes, walking children) that no declared exit
// leads to, and that is not itself an entry point, is its own gap.
describe('qits-angular screenshots --check, unreachable routes and entry points (qits-2049)', () => {
  const PAGE = 'src/app/routes/projects/[slug]/work/create/work-create.page.browser.spec.ts';
  const DIR = 'src/testing/browser/freezes';
  const check = (root, args = [], env = {}) => {
    const out = [];
    const err = [];
    const code = screenshots(['--check', ...args], {
      cwd: root,
      env,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const withManifest = (files, manifest) =>
    app({ ...files, [`${DIR}/manifest.json`]: JSON.stringify(manifest) });
  const freeze = (route, triggers, name = 'x') => ({
    file: `${PAGE}/${name}.html`,
    spec: PAGE,
    test: 't',
    name,
    route,
    records: [],
    triggers,
  });
  const fired = (interaction, outcome, route, freezeFile = null) => ({
    spec: PAGE,
    test: 't',
    route,
    interaction,
    outcome,
    kind: 'stay',
    freeze: freezeFile,
  });
  // The menu's `menu:open` (app-wide) stays fully covered, so the only gap left is the route check.
  const coveredManifest = (routes) => ({
    routes,
    freezes: [freeze(null, ['menu:open'])],
    outcomes: { fired: [fired('menu', 'open', null, `${PAGE}/x.html`)] },
  });

  it('names a route no outcome leads to, and it is not an entry point, with the exact message', () => {
    const root = withManifest(
      { [MENU]: DECLARATIONS[MENU] },
      coveredManifest([{ path: 'create', fullPath: 'create' }]),
    );
    const { code, err } = check(root);
    assert.equal(code, 0, 'report-only');
    assert.match(
      err,
      /\n {2}create: no outcome leads here, and it is not an entry point\. Add the exit that should lead here, or declare it an entry point\.\n?$/,
    );
  });

  it("shows the root route ('') as / in the gap message", () => {
    const root = withManifest(
      { [MENU]: DECLARATIONS[MENU] },
      coveredManifest([{ path: '', fullPath: '' }]),
    );
    const { err } = check(root);
    assert.match(err, /\n {2}\/: no outcome leads here, and it is not an entry point\./);
  });

  it('passes a route reached only by a layout exit, or only by an app-wide exit', () => {
    const NAV = 'src/app/ui/nav/nav.component.ts';
    const navDeclaration = `import { exit, outcomes } from '@qits/angular';

export class Nav {
  readonly go = outcomes('nav-exit', { home: exit('home') });
}
`;
    const root = withManifest(
      { [PROJECTS_LAYOUT]: DECLARATIONS[PROJECTS_LAYOUT], [NAV]: navDeclaration },
      {
        routes: [
          { path: 'projects', fullPath: 'projects' },
          { path: 'home', fullPath: 'home' },
        ],
        freezes: [freeze('projects', ['project-nav:home']), freeze(null, ['nav-exit:home'])],
        outcomes: {
          fired: [fired('project-nav', 'home', 'projects'), fired('nav-exit', 'home', null)],
        },
      },
    );
    const { err } = check(root);
    assert.doesNotMatch(err, /no outcome leads here/);
  });

  it('passes a route declared an entry point even with no inbound exit', () => {
    const root = withManifest(
      { [MENU]: DECLARATIONS[MENU] },
      coveredManifest([{ path: 'auth/callback', fullPath: 'auth/callback', entry: true }]),
    );
    const { err } = check(root);
    assert.doesNotMatch(err, /no outcome leads here/);
  });

  it('does not check a redirect, a wildcard route, or a parent that has children', () => {
    const root = withManifest(
      { [MENU]: DECLARATIONS[MENU] },
      coveredManifest([
        { path: '', fullPath: '', redirectTo: 'projects' },
        { path: '**', fullPath: '**' },
        {
          path: 'projects',
          fullPath: 'projects',
          children: [{ path: ':slug', fullPath: 'projects/:slug' }],
        },
      ]),
    );
    const { err } = check(root);
    // 'projects' is a parent (skipped); its child is checked and unreachable.
    assert.doesNotMatch(err, /\n {2}projects: no outcome leads here/);
    assert.doesNotMatch(err, /\n {2}\/: no outcome leads here/);
    assert.doesNotMatch(err, /\n {2}\*\*: no outcome leads here/);
    assert.match(err, /\n {2}projects\/:slug: no outcome leads here/);
  });

  it('a returnTo or an external outcome adds no inbound edge', () => {
    const RETURN = 'src/app/ui/sign-in/sign-in.component.ts';
    const EXTERNAL = 'src/app/ui/leave/leave.component.ts';
    const root = withManifest(
      {
        [MENU]: DECLARATIONS[MENU],
        [RETURN]: `import { outcomes, returnTo } from '@qits/angular';

export class SignIn {
  readonly back = outcomes('sign-in-again', { done: returnTo() }, { triggered: false });
}
`,
        [EXTERNAL]: `import { external, outcomes } from '@qits/angular';

export class Leave {
  readonly go = outcomes('leave', { idp: external('idp') }, { triggered: false });
}
`,
      },
      coveredManifest([{ path: 'projects', fullPath: 'projects' }]),
    );
    const { err } = check(root);
    assert.match(err, /\n {2}projects: no outcome leads here/);
  });

  it('--enforce-outcomes exits 1 on an unreachable route alone, 0 without it, report-only on stderr', () => {
    const root = withManifest(
      { [MENU]: DECLARATIONS[MENU] },
      coveredManifest([{ path: 'create', fullPath: 'create' }]),
    );
    const plain = check(root);
    assert.equal(plain.code, 0);
    assert.match(plain.err, /report-only/);
    assert.match(plain.err, /create: no outcome leads here/);
    const enforced = check(root, ['--enforce-outcomes']);
    assert.equal(enforced.code, 1);
    assert.match(enforced.err, /create: no outcome leads here/);
    assert.doesNotMatch(enforced.err, /report-only/);
  });

  it('the success line also counts the checked routes', () => {
    const root = withManifest(
      { [MENU]: DECLARATIONS[MENU] },
      coveredManifest([
        { path: '', fullPath: '', redirectTo: 'projects' },
        { path: 'auth/callback', fullPath: 'auth/callback', entry: true },
      ]),
    );
    const { out, err } = check(root, ['--enforce-outcomes']);
    assert.equal(err, '');
    assert.match(
      out,
      /every declared outcome \(1\) is reached by a test and its trigger is shown, and every route \(1\) is led to or an entry point\./,
    );
  });
});

describe('forwards and page routes (qits-2076)', () => {
  const exitEntry = (
    route,
    outcome,
    to,
    { global = false, triggered = false, kind = 'exit' } = {},
  ) => ({
    route,
    interaction: 'forward',
    outcome,
    kind,
    to: kind === 'exit' ? to : null,
    global,
    triggered,
    file: 'src/app/routes/x.ts',
  });
  // A layout whose '' and :tab children only feed it, and which leaves at once (a guard, a redirect
  // computed at run time): both exits are untriggered and declared on the layout's own route.
  const forwardLayout = {
    path: 'go',
    fullPath: 'go',
    children: [
      { path: '', fullPath: 'go', rendersNothing: true },
      { path: ':tab', fullPath: 'go/:tab', entry: true, rendersNothing: true },
    ],
  };
  const layoutOverPage = {
    path: 'settings',
    fullPath: 'settings',
    children: [
      { path: '', fullPath: 'settings', rendersNothing: true },
      { path: 'profile', fullPath: 'settings/profile' },
    ],
  };
  const forwardDeclared = [
    exitEntry('go', 'home', 'projects', { global: true }),
    exitEntry('go', 'tab', 'projects/:slug', { global: true }),
  ];

  it('names a layout over rendersNothing children with only untriggered exits a forward', () => {
    const manifest = { routes: [forwardLayout] };
    assert.deepEqual([...forwardRoutes(manifest, forwardDeclared)], ['go']);
    // A route without children qualifies trivially.
    const leaf = { routes: [{ path: 'leaf', fullPath: 'leaf' }] };
    assert.deepEqual([...forwardRoutes(leaf, [exitEntry('leaf', 'away', 'x')])], ['leaf']);
  });

  it('does not name a layout with a real page child', () => {
    const declared = [exitEntry('settings', 'away', 'projects', { global: true })];
    assert.deepEqual([...forwardRoutes({ routes: [layoutOverPage] }, declared)], []);
  });

  it('does not name a route whose exits come with a triggered outcome, or a stay', () => {
    const manifest = { routes: [forwardLayout] };
    const triggered = [...forwardDeclared, exitEntry('go', 'click', 'x', { triggered: true })];
    assert.deepEqual([...forwardRoutes(manifest, triggered)], []);
    const stay = [...forwardDeclared, exitEntry('go', 'wait', null, { kind: 'stay' })];
    assert.deepEqual([...forwardRoutes(manifest, stay)], []);
    for (const kind of ['returnTo', 'external']) {
      const other = [...forwardDeclared, exitEntry('go', 'other', null, { kind })];
      assert.deepEqual([...forwardRoutes(manifest, other)], [], kind);
    }
  });

  it('ignores route: null declarations, and needs a declaration on the route itself', () => {
    const manifest = { routes: [forwardLayout] };
    const appWide = [exitEntry(null, 'away', 'x', { global: true })];
    assert.deepEqual([...forwardRoutes(manifest, appWide)], []);
    // An untriggered app-wide exit does not disqualify a forward either.
    assert.deepEqual([...forwardRoutes(manifest, [...forwardDeclared, ...appWide])], ['go']);
    // Neither does a stay declared on another route.
    const elsewhere = [...forwardDeclared, exitEntry('settings', 'wait', null, { kind: 'stay' })];
    assert.deepEqual([...forwardRoutes(manifest, elsewhere)], ['go']);
  });

  it('never names a rendersNothing route, a redirect or a wildcard, and reads no flag as absent', () => {
    const routes = [
      { path: 'blank', fullPath: 'blank', rendersNothing: true },
      { path: 'old', fullPath: 'old', redirectTo: 'go' },
      { path: '**', fullPath: '**' },
      // A manifest written before rendersNothing: the children render, as far as it says.
      { path: 'legacy', fullPath: 'legacy', children: [{ path: ':tab', fullPath: 'legacy/:tab' }] },
    ];
    const declared = ['blank', 'old', '**', 'legacy'].map((r) => exitEntry(r, 'away', 'x'));
    assert.deepEqual([...forwardRoutes({ routes }, declared)], []);
    assert.deepEqual([...forwardRoutes(undefined, declared)], []);
  });

  it('pageRoutes drops the rendersNothing rows and a forward’s subtree, from flags or from declared', () => {
    // `leaf` is a forward without children: it is a checked row itself, and no page.
    const leaf = { path: 'leaf', fullPath: 'leaf' };
    const routes = [
      forwardLayout,
      layoutOverPage,
      leaf,
      { path: 'projects', fullPath: 'projects' },
      { path: 'blank', fullPath: 'blank', rendersNothing: true },
    ];
    const declared = [...forwardDeclared, exitEntry('leaf', 'away', 'projects')];
    const paths = (rows) => rows.map((route) => route.fullPath);
    assert.deepEqual(paths(checkedRoutes({ routes })), [
      'go',
      'go/:tab',
      'settings',
      'settings/profile',
      'leaf',
      'projects',
      'blank',
    ]);
    assert.deepEqual([...forwardRoutes({ routes }, declared)], ['go', 'leaf']);
    assert.deepEqual(paths(pageRoutes({ routes }, declared)), ['settings/profile', 'projects']);
    // Without declared, the forward: true flags the writer puts in the manifest decide.
    const flagged = routes.map((route) =>
      route === forwardLayout || route === leaf ? { ...route, forward: true } : route,
    );
    assert.deepEqual(paths(pageRoutes({ routes: flagged })), ['settings/profile', 'projects']);
    // No flags and no declared: no forwards, only the rendersNothing rows go.
    assert.deepEqual(paths(pageRoutes({ routes })), ['settings/profile', 'leaf', 'projects']);
    assert.deepEqual(pageRoutes(undefined), []);
  });

  it('the freeze writer writes forward: true on the forward only, in manifest.json', () => {
    const DIR = 'src/testing/browser/freezes';
    const root = app({
      'src/app/routes/go/go.layout.ts': `import { exit, outcomes } from '@qits/angular';

export class GoLayout {
  readonly forward = outcomes(
    'forward',
    { home: exit('projects'), tab: exit('projects/:slug') },
    { triggered: false },
  );
}
`,
      'src/app/routes/settings/settings.layout.ts': `import { exit, outcomes } from '@qits/angular';

export class SettingsLayout {
  readonly away = outcomes('away', { home: exit('projects') }, { triggered: false });
}
`,
    });
    const vitest = { config: { reporters: [] } };
    const project = { config: { root, browser: { enabled: true } } };
    screenshotReferences({ freezes: true }).configureVitest({ vitest, project });
    const [reporter] = vitest.config.reporters;
    reporter.onTestRunStart([]);
    // A forward flag a stale tree carries is judged again.
    project.config.browser.commands.qitsFreezeRoutes({}, [
      forwardLayout,
      { ...layoutOverPage, forward: true },
    ]);
    reporter.onTestRunEnd([]);
    const manifest = readFreezeManifest(join(root, DIR));
    assert.deepEqual(manifest.routes, [{ ...forwardLayout, forward: true }, layoutOverPage]);
    assert.deepEqual(
      manifest.outcomes.declared.filter((entry) => entry.route === 'go').map((e) => e.triggered),
      [false, false],
    );
    assert.deepEqual(
      pageRoutes(manifest).map((route) => route.fullPath),
      ['settings/profile'],
    );
  });
});

describe('qits-angular screenshots --check, the colour schemes (qits-2083)', () => {
  const PAGE = 'src/app/routes/projects/projects.page.browser.spec.ts';
  const CARD = 'src/app/ui/card/card.browser.spec.ts';
  const DIR = 'src/testing/browser/freezes';
  /** A page freeze (`route` set) of `name` at `viewport` in `colorScheme`. */
  const freeze = (name, viewport, colorScheme, extra = {}) => ({
    file: `${PAGE}/${name}.html`,
    spec: PAGE,
    test: `t ${name}`,
    name,
    kind: 'DATA',
    viewport,
    colorScheme,
    colorSchemeReason: null,
    route: 'projects',
    records: [],
    triggers: [],
    ...extra,
  });
  /** An app whose manifest holds `freezes`, and `colorSchemes` when given. */
  const withManifest = (freezes, colorSchemes) => {
    const root = app({ [PAGE]: 'spec' });
    const manifest = {
      routes: [],
      ...(colorSchemes ? { colorSchemes } : {}),
      freezes,
      byRoute: {},
      outcomes: { declared: [], fired: [] },
    };
    mkdirSync(join(root, DIR), { recursive: true });
    writeFileSync(join(root, DIR, 'manifest.json'), JSON.stringify(manifest));
    return root;
  };
  const check = (root, env = {}) => {
    const out = [];
    const err = [];
    const code = screenshots(['--check'], {
      cwd: root,
      env,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const BOTH = ['LIGHT', 'DARK'];

  it('fails on a page shot missing a scheme, per viewport, and on one taken in none', () => {
    const root = withManifest(
      [
        freeze('list', 'PHONE', 'LIGHT'),
        freeze('list', 'PHONE', 'DARK'),
        freeze('list', 'DESKTOP', 'LIGHT'),
        freeze('menu', null, null),
        // Not a page or layout shot: never held to the schemes.
        { ...freeze('card', null, 'LIGHT'), spec: CARD, route: null },
      ],
      BOTH,
    );
    const { code, err } = check(root);
    assert.equal(code, 1);
    assert.match(err, /2 page or layout shot\(s\) miss a colour scheme:/);
    assert.match(err, new RegExp(`  ${PAGE} 'list' \\[DESKTOP\\]: missing DARK\\n`));
    assert.match(err, new RegExp(`  ${PAGE} 'menu': missing LIGHT, DARK\\n`));
    assert.doesNotMatch(err, /card/);
    assert.match(err, /\{ colorSchemes: \['LIGHT'\], reason: '…' \}/);
    // An update run only lists them.
    const update = check(root, { UPDATE_SNAPSHOT: 'all' });
    assert.equal(update.code, 0);
    assert.match(update.out, /missing DARK[\s\S]*the gaps are listed only/);
  });

  it('passes a shot that opted out of a scheme with a reason, and one taken in every scheme', () => {
    const root = withManifest(
      [
        freeze('list', 'DESKTOP', 'LIGHT'),
        freeze('list', 'DESKTOP', 'DARK'),
        freeze('chart', 'DESKTOP', 'LIGHT', { colorSchemeReason: 'no dark palette yet' }),
      ],
      BOTH,
    );
    const { code, out, err } = check(root);
    assert.equal(code, 0, err);
    assert.match(out, /every page and layout shot is taken in each colour scheme \(LIGHT, DARK\)/);
  });

  it('checks nothing without colorSchemes in the manifest, or without a manifest', () => {
    const root = withManifest([freeze('list', 'DESKTOP', null)]);
    const { code, out, err } = check(root);
    assert.equal(code, 0, err);
    assert.doesNotMatch(`${out}${err}`, /colour scheme/);
    assert.equal(check(app({ [PAGE]: 'spec' })).code, 0);
  });

  it('groups by spec, test, name and viewport, reading missing keys as null', () => {
    assert.deepEqual(colorSchemeGaps(undefined), []);
    assert.deepEqual(colorSchemeGaps({ freezes: [freeze('list', null, null)] }), []);
    assert.deepEqual(
      colorSchemeGaps({
        colorSchemes: ['DARK'],
        freezes: [
          freeze('list', null, 'DARK'),
          // Another test of the same name is its own group; a freeze without the keys has none.
          { ...freeze('list', null, 'LIGHT'), test: 'other' },
          { file: 'x', spec: PAGE, test: 't', name: 'old', route: 'projects' },
        ],
      }),
      [`${PAGE} 'list': missing DARK`, `${PAGE} 'old': missing DARK`],
    );
  });
});

// Ticket qits-2151: freezeScreenshots({ offline: true }) records each shot's connectivity, specs
// opt out with offlineShotsNotTaken(), and --check asks each route for its offline shots.
describe('offline shots in the freeze manifest (qits-2151)', () => {
  const PAGE = 'src/app/routes/notes/notes.page.browser.spec.ts';
  const OTHER = 'src/app/routes/notes/notes-board.page.browser.spec.ts';
  const CARD = 'src/app/ui/card/card.browser.spec.ts';
  const DIR = 'src/testing/browser/freezes';
  const GET = 'qits-notes-service#getNote';
  const RENAME = 'qits-notes-service#renameNote';
  const module = (root, spec, state = 'passed') => ({
    moduleId: join(root, spec),
    state: () => state,
    errors: () => [],
    children: { allTests: () => [{ result: () => ({ state }) }] },
  });
  /**
   * One run: `shots` maps a spec to its payloads (beside name: connectivity, when given), `optOuts`
   * a spec to what its offlineShotsNotTaken() sent; `modules` the run's modules (default: every
   * spec sent from, passed).
   */
  async function run(root, { shots = {}, optOuts = {}, modules }) {
    const vitest = { config: { reporters: [] } };
    const project = { config: { root, browser: { enabled: true } } };
    screenshotReferences({ freezes: true }).configureVitest({ vitest, project });
    const [reporter] = vitest.config.reporters;
    const commands = project.config.browser.commands;
    reporter.onTestRunStart([]);
    for (const [spec, list] of Object.entries(optOuts)) {
      for (const optOut of list)
        commands[OFFLINE_OPT_OUT_COMMAND]({ testPath: join(root, spec) }, optOut);
    }
    for (const [spec, payloads] of Object.entries(shots)) {
      for (const payload of payloads) {
        await commands.qitsFreeze(
          { testPath: join(root, spec) },
          {
            test: `t ${payload.name}`,
            html: `<p>${payload.name}</p>`,
            route: 'notes',
            records: [],
            kind: 'DATA',
            viewport: null,
            colorScheme: null,
            colorSchemes: null,
            colorSchemeReason: null,
            ...payload,
          },
        );
      }
    }
    const specs = new Set([...Object.keys(shots), ...Object.keys(optOuts)]);
    reporter.onTestRunEnd(modules ?? [...specs].map((spec) => module(root, spec)));
  }
  const manifest = (root) => readFreezeManifest(join(root, DIR));
  const connectivity = (network, extra = {}) => ({
    network,
    outbox: [],
    cacheResources: [GET],
    cached: [],
    queueMutations: [RENAME],
    ...extra,
  });

  it('writes no key of the option without it, byte for byte', async () => {
    const root = app({ [PAGE]: 'spec' });
    await run(root, {
      shots: { [PAGE]: [{ name: 'list' }] },
      optOuts: { [PAGE]: [{ reason: 'r', network: true, operations: [] }] },
    });
    const freeze = {
      file: `${PAGE}/list.html`,
      spec: PAGE,
      test: 't list',
      name: 'list',
      kind: 'DATA',
      viewport: null,
      route: 'notes',
      records: [],
      triggers: [],
    };
    // The exact bytes: no offline, connectivity or opt-outs.
    assert.equal(
      readFileSync(join(root, DIR, 'manifest.json'), 'utf8'),
      `${JSON.stringify({
        routes: [],
        shared: { records: [[]], triggers: [[]], dataMarks: [] },
        freezes: [{ ...freeze, records: 0, triggers: 0 }],
        byRoute: { notes: [`${PAGE}/list.html`] },
        outcomes: { declared: [], fired: [] },
      })}\n`,
    );
  });

  it('records the option, each freeze’s connectivity and the specs’ opt-outs with it', async () => {
    const root = app({ [PAGE]: 'spec', [CARD]: 'spec' });
    await run(root, {
      shots: {
        [PAGE]: [
          { name: 'offline', connectivity: connectivity('OFFLINE') },
          {
            name: 'pending',
            connectivity: connectivity('OFFLINE', {
              outbox: [
                { operation: RENAME, state: 'PENDING' },
                // Dropped: a state outside the enum, an entry without an operation.
                { operation: RENAME, state: 'pending' },
                { state: 'FAILED' },
              ],
              // Deduplicated and sorted; anything but a string dropped.
              cacheResources: [GET, 'b#x', GET, 7],
            }),
          },
          // A payload with a network outside the enum records none.
          { name: 'odd', connectivity: { network: 'MAYBE' } },
        ],
        [CARD]: [{ name: 'card', route: null, connectivity: connectivity('ONLINE') }],
      },
      optOuts: {
        [PAGE]: [
          { reason: 'the board is read live', network: true, operations: [RENAME, GET, RENAME] },
        ],
        // Without a reason it is dropped.
        [CARD]: [{ reason: ' ', network: true }],
      },
    });
    const written = manifest(root);
    assert.deepEqual(Object.keys(written), [
      'routes',
      'offline',
      'freezes',
      'byRoute',
      'offlineOptOuts',
      'outcomes',
    ]);
    assert.equal(written.offline, true);
    assert.deepEqual(Object.keys(written.freezes[0]), [
      'file',
      'spec',
      'test',
      'name',
      'kind',
      'viewport',
      'connectivity',
      'route',
      'records',
      'triggers',
    ]);
    assert.deepEqual(
      written.freezes.map((f) => [f.name, f.connectivity]),
      [
        ['odd', null],
        ['offline', connectivity('OFFLINE')],
        [
          'pending',
          connectivity('OFFLINE', {
            // A payload from before qits-2153 names no record: null.
            outbox: [{ operation: RENAME, state: 'PENDING', recordId: null }],
            cacheResources: ['b#x', GET],
          }),
        ],
        ['card', connectivity('ONLINE')],
      ],
    );
    assert.deepEqual(written.offlineOptOuts, [
      { spec: PAGE, reason: 'the board is read live', network: true, operations: [GET, RENAME] },
    ]);
    assert.deepEqual(NETWORKS, ['ONLINE', 'OFFLINE']);
    assert.deepEqual(OUTBOX_STATES, ['PENDING', 'SENDING', 'CONFLICT', 'FAILED']);
    assert.equal(OFFLINE_OPT_OUT_COMMAND, 'qitsOfflineOptOut');
  });

  it('keeps each shot’s store reads and the outbox records, dropping malformed entries (qits-2153)', async () => {
    const root = app({ [PAGE]: 'spec' });
    const LIST = 'qits-notes-service#listNotes';
    await run(root, {
      shots: {
        [PAGE]: [
          {
            name: 'conflict',
            connectivity: connectivity('ONLINE', {
              outbox: [
                { operation: RENAME, state: 'CONFLICT', recordId: 'n1', currentVersion: '2' },
                // A numeric id or version is stringified; a conflict without one says null.
                { operation: RENAME, state: 'CONFLICT', recordId: 7, currentVersion: 3 },
                { operation: RENAME, state: 'CONFLICT', recordId: { id: 'n1' } },
                // Only a conflict carries currentVersion.
                { operation: RENAME, state: 'PENDING', recordId: 'n2', currentVersion: '5' },
              ],
              cached: [
                { operation: LIST, cachedAt: '2026-03-01T10:00:00.000Z' },
                // One per operation: the latest cachedAt; normalised to an ISO instant.
                { operation: GET, cachedAt: '2026-01-01T00:00:00Z' },
                { operation: GET, cachedAt: '2026-02-01T00:00:00.000Z' },
                { operation: GET, cachedAt: '2025-12-31T00:00:00.000Z' },
                // Dropped: no operation, no instant, not an instant, not an object.
                { cachedAt: '2026-01-01T00:00:00.000Z' },
                { operation: 'a#b' },
                { operation: 'a#c', cachedAt: 'yesterday' },
                { operation: 'a#d', cachedAt: 1767225600000 },
                'a#e',
                null,
              ],
            }),
          },
          // A payload without the list records none.
          { name: 'bare', connectivity: { network: 'OFFLINE' } },
        ],
      },
    });
    assert.deepEqual(
      manifest(root).freezes.map((f) => [f.name, f.connectivity]),
      [
        [
          'bare',
          { network: 'OFFLINE', outbox: [], cacheResources: [], cached: [], queueMutations: [] },
        ],
        [
          'conflict',
          connectivity('ONLINE', {
            outbox: [
              { operation: RENAME, state: 'CONFLICT', recordId: 'n1', currentVersion: '2' },
              { operation: RENAME, state: 'CONFLICT', recordId: '7', currentVersion: '3' },
              { operation: RENAME, state: 'CONFLICT', recordId: null, currentVersion: null },
              { operation: RENAME, state: 'PENDING', recordId: 'n2' },
            ],
            cached: [
              { operation: GET, cachedAt: '2026-02-01T00:00:00.000Z' },
              { operation: LIST, cachedAt: '2026-03-01T10:00:00.000Z' },
            ],
          }),
        ],
      ],
    );
    // The keys keep their order: the cached list after the cache resources.
    assert.deepEqual(Object.keys(manifest(root).freezes[1].connectivity), [
      'network',
      'outbox',
      'cacheResources',
      'cached',
      'queueMutations',
    ]);
  });

  it('keeps the option and the opt-outs across a run that froze nothing, and drops them with it', async () => {
    const root = app({ [PAGE]: 'spec', [OTHER]: 'spec' });
    await run(root, {
      shots: { [PAGE]: [{ name: 'offline', connectivity: connectivity('OFFLINE') }] },
      optOuts: { [OTHER]: [{ reason: 'no offline view', network: true }] },
    });
    // A run in which neither spec ran: the old manifest's option, freezes and opt-outs stay.
    await run(root, { modules: [] });
    let written = manifest(root);
    assert.equal(written.offline, true);
    assert.deepEqual(written.freezes[0].connectivity, connectivity('OFFLINE'));
    assert.deepEqual(
      written.offlineOptOuts.map((o) => o.spec),
      [OTHER],
    );
    // OTHER ran completely and sent no opt-out this time: its opt-out goes.
    await run(root, {
      shots: { [PAGE]: [{ name: 'offline', connectivity: connectivity('OFFLINE') }] },
      modules: [module(root, PAGE), module(root, OTHER)],
    });
    assert.deepEqual(manifest(root).offlineOptOuts, []);
    // A failing spec keeps what it had.
    await run(root, { optOuts: { [OTHER]: [{ reason: 'again', network: true }] } });
    await run(root, {
      shots: { [PAGE]: [{ name: 'offline', connectivity: connectivity('OFFLINE') }] },
      optOuts: { [OTHER]: [{ reason: 'not this one' }] },
      modules: [module(root, PAGE), module(root, OTHER, 'failed')],
    });
    assert.deepEqual(
      manifest(root).offlineOptOuts.map((o) => o.reason),
      ['again'],
    );
    // A run whose payloads carry no connectivity (the app dropped the option): the keys go.
    await run(root, { shots: { [PAGE]: [{ name: 'offline' }] } });
    written = manifest(root);
    assert.equal('offline' in written, false);
    assert.equal('offlineOptOuts' in written, false);
    assert.equal('connectivity' in written.freezes[0], false);
  });

  it('writes connectivity null on an entry kept from a run without the option', async () => {
    const root = app({ [PAGE]: 'spec', [OTHER]: 'spec' });
    await run(root, { shots: { [OTHER]: [{ name: 'board' }] } });
    await run(root, {
      shots: { [PAGE]: [{ name: 'offline', connectivity: connectivity('OFFLINE') }] },
    });
    assert.deepEqual(
      manifest(root).freezes.map((f) => [f.name, f.connectivity]),
      [
        ['board', null],
        ['offline', connectivity('OFFLINE')],
      ],
    );
  });
});

describe('offlineGaps and qits-angular screenshots --check (qits-2151)', () => {
  const PAGE = 'src/app/routes/notes/notes.page.browser.spec.ts';
  const OTHER = 'src/app/routes/notes/notes-board.page.browser.spec.ts';
  const LIST = 'src/app/routes/lists/lists.page.browser.spec.ts';
  const DIR = 'src/testing/browser/freezes';
  const GET = 'qits-notes-service#getNote';
  const RENAME = 'qits-notes-service#renameNote';
  const DELETE = 'qits-notes-service#deleteNote';
  /** A freeze of `spec` on `route` with `connectivity`. */
  const freeze = (name, connectivity, { spec = PAGE, route = 'notes' } = {}) => ({
    file: `${spec}/${name}.html`,
    spec,
    test: `t ${name}`,
    name,
    kind: 'DATA',
    viewport: null,
    connectivity,
    route,
    records: [],
    triggers: [],
  });
  const online = (extra = {}) => ({
    network: 'ONLINE',
    outbox: [],
    cacheResources: [GET],
    queueMutations: [RENAME],
    ...extra,
  });
  const offline = (extra = {}) => ({ ...online(extra), network: 'OFFLINE' });
  const held = (operation, state) => ({ outbox: [{ operation, state }] });
  const withManifest = (manifest) => {
    const root = app({ [PAGE]: 'spec' });
    mkdirSync(join(root, DIR), { recursive: true });
    writeFileSync(
      join(root, DIR, 'manifest.json'),
      JSON.stringify({
        routes: [],
        byRoute: {},
        outcomes: { declared: [], fired: [] },
        ...manifest,
      }),
    );
    return root;
  };
  const check = (root, env = {}) => {
    const out = [];
    const err = [];
    const code = screenshots(['--check'], {
      cwd: root,
      env,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('names a route with cache resources and no offline shot, and its mutations’ missing shots', () => {
    assert.deepEqual(offlineGaps({ offline: true, freezes: [freeze('list', online())] }), [
      `notes: no conflict shot of ${RENAME}`,
      'notes: no offline shot',
      `notes: no pending shot of ${RENAME}`,
    ]);
  });

  it('is satisfied by an offline shot, a pending shot and a conflict shot on the route', () => {
    assert.deepEqual(
      offlineGaps({
        offline: true,
        freezes: [
          freeze('offline', offline()),
          freeze('pending', offline(held(RENAME, 'PENDING'))),
          // Another spec on the same route counts for the route.
          freeze('conflict', online(held(RENAME, 'CONFLICT')), { spec: OTHER }),
        ],
      }),
      [],
    );
  });

  it('asks each queue mutation for its own pending and conflict shots', () => {
    assert.deepEqual(
      offlineGaps({
        offline: true,
        freezes: [
          freeze('offline', offline({ queueMutations: [DELETE, RENAME] })),
          freeze('pending', offline(held(RENAME, 'PENDING'))),
          // SENDING and FAILED are neither.
          freeze('sending', online(held(RENAME, 'SENDING'))),
          freeze('failed', online(held(DELETE, 'FAILED'))),
          freeze('conflict', online(held(DELETE, 'CONFLICT'))),
        ],
      }),
      [`notes: no conflict shot of ${RENAME}`, `notes: no pending shot of ${DELETE}`],
    );
  });

  it('asks nothing of a route without offline resources, a freeze without a route, or without the option', () => {
    const plain = { network: 'ONLINE', outbox: [], cacheResources: [], queueMutations: [] };
    assert.deepEqual(
      offlineGaps({
        offline: true,
        freezes: [
          freeze('list', plain, { spec: LIST, route: 'lists' }),
          // Kept from a run without the option, or never written.
          freeze('old', null, { spec: LIST, route: 'lists' }),
          { ...freeze('bare', online(), { spec: LIST, route: 'lists' }), connectivity: undefined },
          freeze('card', online(), { spec: 'src/app/ui/card/card.browser.spec.ts', route: null }),
        ],
      }),
      [],
    );
    assert.deepEqual(offlineGaps({ freezes: [freeze('list', online())] }), []);
    assert.deepEqual(offlineGaps(undefined), []);
  });

  it('is silenced by an opt-out from a spec with a freeze on the route, as far as it reaches', () => {
    const freezes = [freeze('list', online({ queueMutations: [DELETE, RENAME] }))];
    const gaps = (offlineOptOuts) => offlineGaps({ offline: true, freezes, offlineOptOuts });
    assert.deepEqual(gaps([{ spec: PAGE, reason: 'read live', network: true, operations: [] }]), [
      `notes: no conflict shot of ${DELETE}`,
      `notes: no conflict shot of ${RENAME}`,
      `notes: no pending shot of ${DELETE}`,
      `notes: no pending shot of ${RENAME}`,
    ]);
    assert.deepEqual(
      gaps([{ spec: PAGE, reason: 'no conflict UI yet', network: false, operations: [RENAME] }]),
      [
        `notes: no conflict shot of ${DELETE}`,
        'notes: no offline shot',
        `notes: no pending shot of ${DELETE}`,
      ],
    );
    // Neither network nor operations: every gap of the route.
    assert.deepEqual(
      gaps([{ spec: PAGE, reason: 'online only', network: false, operations: [] }]),
      [],
    );
    // A spec with no freeze on the route covers nothing there; one without a reason is none.
    assert.equal(
      gaps([{ spec: LIST, reason: 'elsewhere', network: false, operations: [] }]).length,
      5,
    );
    assert.equal(gaps([{ spec: PAGE, reason: '', network: false, operations: [] }]).length, 5);
  });

  it('fails --check on the gaps, lists them in an update run, and passes a covered manifest', () => {
    const root = withManifest({ offline: true, freezes: [freeze('list', online())] });
    const { code, err } = check(root);
    assert.equal(code, 1);
    assert.match(err, /3 offline shot\(s\) missing:/);
    assert.match(err, /\n {2}notes: no offline shot\n/);
    assert.match(err, new RegExp(`  notes: no pending shot of ${RENAME}`));
    assert.match(err, /offlineShotsNotTaken\(\{ reason: '…' \}\)/);
    const update = check(root, { UPDATE_SNAPSHOT: 'all' });
    assert.equal(update.code, 0);
    assert.match(update.out, /no offline shot[\s\S]*the gaps are listed only/);
    const covered = withManifest({
      offline: true,
      freezes: [freeze('list', online())],
      offlineOptOuts: [{ spec: PAGE, reason: 'online only', network: false, operations: [] }],
    });
    const passed = check(covered);
    assert.equal(passed.code, 0, passed.err);
    assert.match(
      passed.out,
      /every route with offline resources has its offline, pending and conflict shots/,
    );
  });

  it('checks nothing without offline in the manifest', () => {
    const root = withManifest({ freezes: [freeze('list', online())] });
    const { code, out, err } = check(root);
    assert.equal(code, 0, err);
    assert.doesNotMatch(`${out}${err}`, /offline/);
  });
});

// Ticket qits-5383: manifest.json holds each different records, triggers and dataMarks list once.
describe('the repeated lists of the freeze manifest (qits-5383)', () => {
  const PAGE = 'src/app/routes/notes/notes.page.browser.spec.ts';
  const CARD = 'src/app/ui/card/card.browser.spec.ts';
  const MENU_FILE = 'src/app/ui/menu/menu.ts';
  const DIR = 'src/testing/browser/freezes';
  const FILE = `${DIR}/manifest.json`;
  const record = (state) => ({ provider: 'p', state, operationId: 'o' });
  const mark = (item) => ({ source: 'p#o', item, field: null, derived: [] });
  const text = (root) => readFileSync(join(root, FILE), 'utf8');
  /** The form the writer gave before: every list in its freeze, two-space JSON. */
  const oldText = (manifest) => `${JSON.stringify(manifest, null, 2)}\n`;
  /** A run that sends `payloads` of `spec` and completes it. */
  async function run(root, spec, payloads) {
    const vitest = { config: { reporters: [] } };
    const project = { config: { root, browser: { enabled: true } } };
    screenshotReferences({ freezes: true }).configureVitest({ vitest, project });
    const [reporter] = vitest.config.reporters;
    reporter.onTestRunStart([]);
    for (const payload of payloads) {
      await project.config.browser.commands.qitsFreeze(
        { testPath: join(root, spec) },
        { test: 't', html: '<p></p>', route: 'notes', kind: 'DATA', ...payload },
      );
    }
    reporter.onTestRunEnd([
      {
        moduleId: join(root, spec),
        state: () => 'passed',
        errors: () => [],
        children: { allTests: () => [{ result: () => ({ state: 'passed' }) }] },
      },
    ]);
  }
  /** `call()`, and what it warned. */
  async function warned(call) {
    const { warn } = console;
    const lines = [];
    console.warn = (line) => lines.push(line);
    try {
      await call();
    } finally {
      console.warn = warn;
    }
    return lines;
  }
  const check = (root, args = []) => {
    const lines = [];
    const code = screenshots(['--check', ...args], {
      cwd: root,
      env: {},
      out: (l) => lines.push(`out ${l}`),
      err: (l) => lines.push(`err ${l}`),
    });
    return { code, lines };
  };
  // Sent out of order: the sorted freezes are a, b, c, d.
  const SHOTS = [
    { name: 'd', records: [record('two')], triggers: ['m:x'], dataMarks: [mark('1')] },
    { name: 'c', records: [record('one')], triggers: [], dataMarks: [mark('2'), mark('1')] },
    { name: 'b', records: [record('two')], triggers: ['m:x'] },
    { name: 'a', records: [record('two')], triggers: [], dataMarks: [mark('1')] },
  ];

  it('stores each different list once, in the order the sorted freezes first use it', async () => {
    const root = app({ [PAGE]: 'spec' });
    await run(root, PAGE, SHOTS);
    const raw = JSON.parse(text(root));
    assert.deepEqual(Object.keys(raw), ['routes', 'shared', 'freezes', 'byRoute', 'outcomes']);
    assert.equal(
      JSON.stringify(raw.shared),
      JSON.stringify({
        records: [[record('two')], [record('one')]],
        triggers: [[], ['m:x']],
        dataMarks: [[mark('1')], [mark('1'), mark('2')]],
      }),
    );
    assert.deepEqual(
      raw.freezes.map((f) => [f.name, f.records, f.triggers, f.dataMarks]),
      [
        ['a', 0, 0, 0],
        ['b', 0, 1, undefined],
        ['c', 1, 0, 1],
        ['d', 0, 1, 0],
      ],
    );
    assert.ok(!('dataMarks' in raw.freezes[1]), 'no key without a mark');
    assert.deepEqual(Object.keys(raw.freezes[0]).slice(-4), [
      'route',
      'records',
      'triggers',
      'dataMarks',
    ]);
  });

  it('gives the same bytes for the same freezes, without indentation, ending in one newline', async () => {
    const [first, second] = [app({ [PAGE]: 'spec' }), app({ [PAGE]: 'spec' })];
    await run(first, PAGE, SHOTS);
    await run(second, PAGE, [...SHOTS].reverse());
    assert.equal(text(second), text(first));
    assert.equal(text(first), `${JSON.stringify(JSON.parse(text(first)))}\n`);
    // A run that keeps every entry writes the same file again.
    await run(first, CARD, []);
    assert.equal(text(first), text(second));
  });

  it('always has the three keys of shared, and tells lists apart by their JSON, key order too', () => {
    const empty = { routes: [], freezes: [], byRoute: {}, outcomes: {} };
    assert.equal(
      manifestText(empty),
      '{"routes":[],"shared":{"records":[],"triggers":[],"dataMarks":[]},"freezes":[],"byRoute":{},"outcomes":{}}\n',
    );
    const { provider, state, operationId } = record('one');
    const { shared } = JSON.parse(
      manifestText({
        freezes: [
          { file: 'a', records: [{ provider, state, operationId }] },
          { file: 'b', records: [{ state, provider, operationId }] },
        ],
      }),
    );
    assert.equal(shared.records.length, 2);
  });

  it('reads back what the old form held, from either form', async () => {
    const root = app({ [PAGE]: 'spec' });
    await run(root, PAGE, SHOTS);
    const read = readFreezeManifest(join(root, DIR));
    assert.ok(!('shared' in read));
    assert.deepEqual(
      read.freezes.map((f) => [f.name, f.records, f.triggers, f.dataMarks]),
      [
        ['a', [record('two')], [], [mark('1')]],
        ['b', [record('two')], ['m:x'], undefined],
        ['c', [record('one')], [], [mark('1'), mark('2')]],
        ['d', [record('two')], ['m:x'], [mark('1')]],
      ],
    );
    const before = app({ [FILE]: oldText(read) });
    // The same text, so the same keys in the same order.
    assert.equal(oldText(readFreezeManifest(join(before, DIR))), oldText(read));
    assert.equal(manifestText(read), text(root));
  });

  it('keeps the lists of a spec that did not run, from an old and a new file', async () => {
    const root = app({ [PAGE]: 'spec', [CARD]: 'spec' });
    await run(root, PAGE, SHOTS);
    const kept = readFreezeManifest(join(root, DIR));
    const card = { name: 'card', records: [record('three')], triggers: ['m:x'] };
    const results = [];
    for (const content of [oldText(kept), text(root)]) {
      const after = app({ [PAGE]: 'spec', [CARD]: 'spec', [FILE]: content });
      await run(after, CARD, [card]);
      const { freezes } = readFreezeManifest(join(after, DIR));
      assert.deepEqual(
        freezes.filter((f) => f.spec === PAGE),
        kept.freezes,
      );
      assert.deepEqual(freezes.find((f) => f.spec === CARD).records, [record('three')]);
      assert.deepEqual(JSON.parse(text(after)).shared.records, [
        [record('two')],
        [record('one')],
        [record('three')],
      ]);
      results.push(text(after));
    }
    assert.equal(results[0], results[1]);
  });

  /** A manifest with a gap for each of the four checks. */
  const GAPS = {
    routes: [{ path: 'notes', fullPath: 'notes' }],
    colorSchemes: ['LIGHT', 'DARK'],
    offline: true,
    freezes: ['list', 'other'].map((name) => ({
      file: `${PAGE}/${name}.html`,
      spec: PAGE,
      test: 't',
      name,
      kind: 'DATA',
      viewport: null,
      colorScheme: 'LIGHT',
      colorSchemeReason: null,
      connectivity: {
        network: 'ONLINE',
        outbox: [],
        cacheResources: ['p#o'],
        cached: [],
        queueMutations: [],
      },
      route: 'notes',
      records: [record('one')],
      triggers: ['menu:open'],
    })),
    byRoute: { notes: [`${PAGE}/list.html`, `${PAGE}/other.html`] },
    offlineOptOuts: [],
    outcomes: { declared: [], fired: [] },
  };
  const CLOSED =
    '<html><body><router-outlet></router-outlet><a-page><button aria-expanded="false">More</button></a-page></body></html>';
  const appWith = (content) =>
    app({
      'tsconfig.json': '{}',
      [PAGE]: 'spec',
      [`${DIR}/${PAGE}/list.html`]: CLOSED,
      [MENU_FILE]:
        "import { outcomes, stay } from '@qits/angular';\n" +
        "export class Menu { readonly o = outcomes('menu', { open: stay(), shut: stay() }); }\n",
      [FILE]: content,
    });

  it('--check finds the same gaps in an old and a new form of the same content', () => {
    const args = ['--enforce-outcomes', '--enforce-states'];
    const old = check(appWith(oldText(GAPS)), args);
    assert.deepEqual(check(appWith(manifestText(GAPS)), args), old);
    assert.equal(old.code, 1);
    const report = old.lines.join('\n');
    assert.match(report, /missing DARK/);
    assert.match(report, /notes: no offline shot/);
    assert.match(report, /state\(s\) no screenshot shows/);
    // The trigger comes from a shared list: menu:open is shown, menu:shut is not.
    assert.match(report, /menu:shut: no screenshot shows its trigger/);
    assert.doesNotMatch(report, /menu:open: no screenshot/);
  });

  /** `GAPS` in the new form with the first freeze's `key` set to `index`. */
  const bad = (key, index, change = (manifest) => manifest) => {
    const manifest = JSON.parse(manifestText(GAPS));
    manifest.freezes[0][key] = index;
    return JSON.stringify(change(manifest));
  };

  it('refuses an index shared does not hold', () => {
    const read = (content) => () => readFreezeManifest(join(app({ [FILE]: content }), DIR));
    assert.throws(read(bad('records', 7)), {
      name: 'RangeError',
      message: `manifest.json: ${PAGE}/list.html names records 7, which shared.records does not hold.`,
    });
    for (const index of [1, -1, 0.5]) assert.throws(read(bad('triggers', index)), RangeError);
    assert.throws(read(bad('dataMarks', 0)), RangeError);
    assert.throws(read(bad('records', 0, ({ shared, ...rest }) => rest)), RangeError);
  });

  it('--check takes a bad index as no manifest, and says so once', () => {
    const { code, lines } = check(appWith(bad('records', 7)), ['--enforce-states']);
    assert.equal(code, 0);
    const report = lines.join('\n');
    assert.equal(report.match(/names records 7, which shared\.records does not hold/g).length, 1);
    assert.match(report, /no freeze manifest at/);
    assert.doesNotMatch(report, /colour scheme|offline|every fold/);
    // A file that is no JSON stays as quiet as before.
    const broken = check(appWith('{'));
    assert.equal(broken.code, 0);
    assert.doesNotMatch(broken.lines.join('\n'), /does not hold/);
  });

  it('a run takes a bad index as an unreadable manifest, with a warning', async () => {
    const root = app({ [PAGE]: 'spec', [CARD]: 'spec', [FILE]: bad('records', 7) });
    const lines = await warned(() => run(root, CARD, [{ name: 'card' }]));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /names records 7, .* The old manifest is not read/);
    assert.deepEqual(
      readFreezeManifest(join(root, DIR)).freezes.map((f) => f.name),
      ['card'],
    );
  });
});
