/**
 * Freezes every passing screenshot as HTML (ticket qits-1947). Call {@link freezeScreenshots} once
 * in the browser specs' setup file, beside `guardGoldenMasters()`; the Node side is the `freezes`
 * option of `screenshotReferences()` in `@qits/angular/screenshots`, which registers the commands
 * this sends to and writes the files.
 *
 * The hook is chai's own: `toMatchScreenshot` is overwritten once on `chai.Assertion.prototype`, so
 * every `expect.element(…).toMatchScreenshot(…)` runs Vitest's matcher first and, when it passed,
 * freezes the element it compared. `expect.element` resolves the element before the matcher runs
 * (the `object` flag), and the screenshot is stable by then, so the freeze is the DOM the PNG shows.
 * A failing shot fails the test, and nothing is frozen for it.
 *
 * A page or layout spec under the routes directory ({@link DEFAULT_ROUTE_SPECS}, ticket qits-1998)
 * must show the page through the app's own routes: a shot it takes on a TestBed without the app's
 * router, or on a stand-in route table, fails the test, and nothing is frozen for it.
 *
 * A shot says what state it shows (ticket qits-2046): `toMatchScreenshot(name, { kind: 'DATA' })`,
 * recorded as the freeze's `kind` (`null` without one; {@link FreezeScreenshotsOptions.requireKind}
 * refuses that). A shot in a spec {@link FreezeScreenshotsOptions.viewportSpecs} matches is taken at
 * each preset width ({@link SCREENSHOT_VIEWPORTS}): one PNG and one freeze per width, named
 * `<name>-phone`, `-tablet`, `-desktop`, after which the test's own viewport is restored. When the
 * target element extends past a preset viewport's height (such as a tall phone page), the viewport
 * height grows to fit it before shooting so Vitest's iframe does not clip the bottom to white; any
 * element shot that still extends outside the viewport fails its test and freezes nothing
 * (ticket qits-5824).
 *
 * An app that gives {@link FreezeScreenshotsOptions.colorSchemes} (ticket qits-2083) takes every
 * shot, at each width, once per scheme: `prefers-color-scheme` emulated through the
 * `qitsColorScheme` command and the theme attribute set on `<html>`, one PNG and one freeze each,
 * the scheme the last suffix (`<name>[-<viewport>]-light`, `-dark`). Afterwards the attribute is
 * put back as it was and the emulation reset.
 *
 * An app that gives {@link FreezeScreenshotsOptions.offline} (ticket qits-2151) starts every test
 * online with its offline stores deleted, and each freeze carries the page's `connectivity` at the
 * shot: the network as `navigator.onLine` says it, the outbox, and the live `cache` resources and
 * `queue` mutations (`offline-shots.ts`).
 */
import { ApplicationRef } from '@angular/core';
import { TestBed, getTestBed } from '@angular/core/testing';
import { ROUTES, Router, type Route, type Routes } from '@angular/router';
import { beforeAll, beforeEach, chai, expect, vi } from 'vitest';
import { describeRoutes, type RouteDescription } from './describe-routes';
import {
  DEFAULT_DROPPED_INLINE_STYLES,
  DEFAULT_EMPTIED_ELEMENTS,
  DEFAULT_RENAMED_CLASSES,
  type DroppedInlineStyle,
  freezeShot,
} from './freeze-shot';
import {
  clearTestRecords,
  currentRoutePattern,
  currentTestRecords,
  type TestRecord,
} from './golden-master-guard';
import {
  optionalCommand,
  resetOfflineState,
  shotConnectivity,
  type ShotConnectivity,
} from './offline-shots';
import { outcomeRecords } from './record-outcomes';
import {
  type ColorScheme,
  colorSchemesOption,
  SCREENSHOT_KINDS,
  type ScreenshotKind,
  type ScreenshotViewport,
  atShot,
  shotColorSchemes,
  shotRequest,
  shotViewports,
  viewportName,
  viewportSize,
  vitestArgs,
} from './screenshot-options';
import { visibleDataMarks, type VisibleDataMark } from './visible-data-marks';
import { visibleTriggers } from './visible-triggers';

/** The browser command each freeze is sent to; `screenshotReferences({ freezes })` registers it. */
export const FREEZE_COMMAND = 'qitsFreeze';

/** The browser command the route tree is sent to, once per spec file. */
export const FREEZE_ROUTES_COMMAND = 'qitsFreezeRoutes';

/**
 * The browser command that emulates `prefers-color-scheme` (ticket qits-2083): `'light'`, `'dark'`,
 * or {@link RESET_COLOR_SCHEME} to reset. Playwright only (`page.emulateMedia`);
 * `screenshotReferences({ freezes })` registers it.
 */
export const FREEZE_COLOR_SCHEME_COMMAND = 'qitsColorScheme';

/**
 * The browser command that is told where the next shot's element lies, `(name, { x, y, width, height })`,
 * so its capture need not ask. An app whose plugin does not register it takes its shots all the same.
 */
export const SHOT_BOX_COMMAND = 'qitsShotBox';

/**
 * What {@link FREEZE_COLOR_SCHEME_COMMAND} is sent to reset the emulation: a string, never `null`.
 * Vitest 5's browser tester looks at every command's first argument before sending it
 * (`typeof args[0] === "object" && "selector" in args[0]`, for its trace view), and `typeof null`
 * is `'object'`: a `null` first argument throws `TypeError: Cannot use 'in' operator to search for
 * 'selector' in null` in the browser, before the command reaches the Node side. Vitest 4 sends it.
 */
export const RESET_COLOR_SCHEME = 'reset';

/**
 * The specs whose shots must show the app's routes: the page and layout specs under
 * `src/app/routes/`, as the Node side's `DEFAULT_ROUTE_SPECS` (`@qits/angular/screenshots`) names
 * the specs whose freezes keep their route.
 */
export const DEFAULT_ROUTE_SPECS =
  /(^|\/)src\/app\/routes\/.*\.(page|layout)\.browser\.spec\.[cm]?[jt]sx?$/;

/** What the browser sends the Node side for one passing screenshot. */
export interface ScreenshotFreezePayload {
  /** The screenshot's name as the spec gave it, or Vitest's default `<test name> <n>`. */
  readonly name: string;
  /** The test's full name (`describe > it`). */
  readonly test: string;
  readonly html: string;
  /** The route pattern the TestBed's router had matched, or `null`. */
  readonly route: string | null;
  /** The recorded answers the test had flushed when the shot was taken. */
  readonly records: TestRecord[];
  /** Same-origin paths the HTML refers to as `qits-freeze-asset:<path>`. */
  readonly assets: string[];
  /**
   * How many outcomes the test had reached when the shot was taken (`outcomeRecords()`; `0`
   * without `recordOutcomes()`): the Node side links each outcome to the first shot after it.
   */
  readonly outcomes: number;
  /** The `<interaction>:<outcome>` trigger marks visible in the shot, sorted (`visibleTriggers`). */
  readonly triggers: string[];
  /**
   * The `data-qits-*` data marks visible in the shot (ticket qits-2141), deduplicated and sorted
   * (`visibleDataMarks`).
   */
  readonly dataMarks: VisibleDataMark[];
  /** The state the shot shows, as the spec gave it (`toMatchScreenshot(…, { kind })`), or `null`. */
  readonly kind: ScreenshotKind | null;
  /**
   * The preset width the shot was taken at, in a spec `viewportSpecs` matches; `null` for a shot at
   * the test's own viewport. `name` stays the name the spec gave: the Node side names the freeze
   * `<name>-<viewport>.html`, as Vitest names the PNG `<name>-<viewport>-<browser>-<platform>.png`.
   */
  readonly viewport: ScreenshotViewport | null;
  /**
   * The colour scheme the shot was taken in (ticket qits-2083), `null` in an app without
   * {@link FreezeScreenshotsOptions.colorSchemes}. The Node side suffixes the freeze's file with it,
   * after the viewport, as the PNG is.
   */
  readonly colorScheme: ColorScheme | null;
  /** The app's {@link FreezeScreenshotsOptions.colorSchemes}, or `null` without the option. */
  readonly colorSchemes: readonly ColorScheme[] | null;
  /**
   * The shot's `reason` when it gave its own `colorSchemes` (an opt-out of a scheme), else `null`;
   * always `null` without the option.
   */
  readonly colorSchemeReason: string | null;
  /**
   * The page's offline layer at the shot (ticket qits-2151, {@link shotConnectivity}). Only with
   * {@link FreezeScreenshotsOptions.offline}: without it the payload has no such key.
   */
  readonly connectivity?: ShotConnectivity;
}

/** Options for {@link freezeScreenshots}. */
export interface FreezeScreenshotsOptions {
  /**
   * The app's route tree (`routes` from `app.routes.ts`). Sent once per spec file as
   * {@link describeRoutes} gives it; the manifest names it `routes`. No lazy route is loaded.
   */
  readonly routes?: Routes;
  /**
   * Whole class names a page-wide counter numbers, renumbered in each freeze in order of
   * appearance. Default {@link DEFAULT_RENAMED_CLASSES} (xterm's `xterm-dom-renderer-owner-<n>`);
   * giving it replaces the default, so spread the default in to keep it.
   */
  readonly renameClasses?: readonly RegExp[];
  /**
   * Inline style properties measured at run time, dropped from the elements a selector matches.
   * Default {@link DEFAULT_DROPPED_INLINE_STYLES} (the `transform` on xterm's accessibility rows);
   * giving it replaces the default.
   */
  readonly dropInlineStyles?: readonly DroppedInlineStyle[];
  /**
   * Selectors whose matching elements are frozen without their contents (their children are
   * dropped; the element and its own attributes stay). Default {@link DEFAULT_EMPTIED_ELEMENTS}
   * (two invisible xterm elements: the accessibility tree, rebuilt on a timer after a resize, and
   * its live region, which gets written terminal text appended on a debouncer and clears only on
   * key input); giving it replaces the default, and `[]` disables it.
   */
  readonly emptyElements?: readonly string[];
  /**
   * The specs whose shots must show the page through the app's routes, matched against the test
   * file's path. Default {@link DEFAULT_ROUTE_SPECS}, the page and layout specs under
   * `src/app/routes/`. With `routes` given, a shot passes when the router's top matched route is
   * one of `routes` ({@link renderedThroughRoutes}); without it, when the router has
   * matched a route pattern at all. Any other shot fails its test, and nothing is frozen for it.
   */
  readonly routeSpecs?: RegExp;
  /**
   * Refuse a shot without a kind (ticket qits-2046): `toMatchScreenshot` without
   * `{ kind: 'DATA' | 'NO_DATA' | 'PENDING' | 'ERROR' }` fails its test before Vitest's matcher
   * runs, and nothing is frozen for it. Default `false`: the freeze records `kind: null`, so an app
   * that has not given its shots kinds yet is not red; it turns this on with the lint rule
   * `qits/screenshot-kind` at `error`.
   */
  readonly requireKind?: boolean;
  /**
   * The specs whose shots are taken at every preset width ({@link SCREENSHOT_VIEWPORTS}, PHONE,
   * TABLET, DESKTOP), matched against the test file's path. Default none: every shot is one shot
   * at the test's own viewport, as before. The recommended value is {@link DEFAULT_ROUTE_SPECS}
   * (the page and layout specs), widened as the app needs (the shell's spec). The spec path
   * decides, not the element: every page shot is an element shot of the shell's frame.
   */
  readonly viewportSpecs?: RegExp;
  /**
   * The colour schemes every shot is taken in (ticket qits-2083), a non-empty subset of
   * {@link COLOR_SCHEMES}; anything else throws here, at setup. For every shot of every spec (no
   * spec filter, unlike `viewportSpecs`), at each width, in {@link COLOR_SCHEMES} order:
   * `prefers-color-scheme` is emulated, {@link themeAttribute} set on `<html>`, and one PNG and one
   * freeze taken, named `<name>[-<viewport>]-light` / `-dark`. A shot narrows it with its own
   * `colorSchemes` and a `reason`. Default none: one shot, as before, with no switching. Needs the
   * Playwright provider.
   */
  readonly colorSchemes?: readonly ColorScheme[];
  /**
   * The attribute set on `document.documentElement` to `light` / `dark` for each scheme, for a theme
   * switched by attribute rather than by media query. Default `'data-theme'`.
   */
  readonly themeAttribute?: string;
  /**
   * Record the offline layer in every freeze (ticket qits-2151): each payload carries
   * `connectivity` (the network, the outbox, the live `cache` resources and `queue` mutations), and
   * every test starts online with every `qits-offline:*` database deleted, so no stored answer or
   * queued write leaks from one test into the next. `qits-angular screenshots --check` then asks
   * each route for its offline, pending and conflict shots. Default `false`: nothing is reset or
   * recorded, and the manifest has no key of it.
   */
  readonly offline?: boolean;
}

/** The default {@link FreezeScreenshotsOptions.themeAttribute}. */
const DEFAULT_THEME_ATTRIBUTE = 'data-theme';

/** The key Angular gives a named outlet's componentless route (`standardizeConfig`). */
const PRIMARY_OUTLET = 'primary';

/**
 * Whether `copy`, a route in the router's config, is the router's copy of `original`. The `Router`
 * never keeps the objects it is given: its constructor runs `resetConfig`, which copies every route
 * shallowly (`standardizeConfig`, children included), so a copy is told by its values: every key
 * but `children` holds the same value (the same component class, `loadComponent` function, `data`
 * object, guard array), and the children are copies of the original's, in order. The router's own
 * bookkeeping (`_loadedRoutes`, `_injector`, …) is ignored, and so is the empty outlet component
 * `standardizeConfig` adds to a componentless route of a named outlet.
 */
function copyOf(copy: Route, original: Route): boolean {
  if (copy === original) return true;
  const keys = new Set(
    [...Object.keys(copy), ...Object.keys(original)].filter((k) => !k.startsWith('_')),
  );
  for (const key of keys) {
    if (key === 'children') continue;
    const a = (copy as Record<string, unknown>)[key];
    const b = (original as Record<string, unknown>)[key];
    if (a === b) continue;
    const addedOutlet =
      key === 'component' &&
      b === undefined &&
      original.outlet !== undefined &&
      original.outlet !== PRIMARY_OUTLET;
    if (!addedOutlet) return false;
  }
  const children = copy.children ?? [];
  const originals = original.children ?? [];
  return children.length === originals.length && children.every((c, i) => copyOf(c, originals[i]));
}

/**
 * Whether `router` shows a route of `routes`, the app's route tree: its top matched route
 * (`routerState.snapshot.root.firstChild.routeConfig`) is an element of `routes`, or the router's
 * copy of one (the router copies every route it is given, see {@link copyOf}): the same values
 * all the way down its children. So it holds for a page opened through the app's routes (a root
 * page matched at `''` included, and `provideRouter([...routes])`), and fails for a stand-in table
 * (a route the app's tree does not hold, a layout with fewer children, another component or
 * `loadComponent`), a router that has matched nothing, and no router.
 */
export function renderedThroughRoutes(
  router: Pick<Router, 'routerState'> | null | undefined,
  routes: Routes,
): boolean {
  const top = router?.routerState.snapshot.root.firstChild?.routeConfig;
  return top != null && routes.some((route) => copyOf(top, route));
}

/**
 * The TestBed's router, or undefined without one. `ROUTES` is asked first, as the guard's
 * `currentRoutePattern()` does: `Router` is `providedIn: 'root'`, so injecting it would make one.
 */
function testBedRouter(): Router | undefined {
  try {
    if (!TestBed.inject(ROUTES, null)) return undefined;
    return TestBed.inject(Router, null) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Why a shot does not show the app's routes, or undefined when it does. */
function notThroughRoutes(routes: Routes | undefined): string | undefined {
  if (!routes) {
    return currentRoutePattern() === null
      ? 'the TestBed has no router that matched a route'
      : undefined;
  }
  const router = testBedRouter();
  if (!router) return 'the TestBed has no router';
  if (renderedThroughRoutes(router, routes)) return undefined;
  if (!router.routerState.snapshot.root.firstChild) return 'the router has matched no route';
  return "the router matched a route that is not one of the app's routes (a stand-in route table)";
}

/** The spec's path relative to the project root when the browser run knows it, else as given. */
async function specName(testPath: string): Promise<string> {
  try {
    const { server } = await import('vitest/browser');
    const root = server.config.root.split('\\').join('/').replace(/\/+$/, '');
    if (root && testPath.startsWith(`${root}/`)) return testPath.slice(root.length + 1);
  } catch {
    // not in a browser run: keep the path as it is
  }
  return testPath;
}

const INSTALLED = Symbol.for('qits.freezeScreenshots');

type Command = (...args: unknown[]) => Promise<unknown>;

/**
 * A browser command by name. `vitest/browser` is imported only here, when a shot is frozen: a
 * static import would make every import of this entry (the guard too) need a browser run.
 */
const command = async (name: string): Promise<Command> => {
  const { commands } = await import('vitest/browser');
  const found = (commands as unknown as Record<string, Command | undefined>)[name];
  if (!found) {
    throw new Error(
      `freezeScreenshots: the browser command ${name} is not registered. Pass the freezes option to ` +
        "screenshotReferences() (from '@qits/angular/screenshots') in the Vitest config.",
    );
  }
  return found;
};

interface Task {
  readonly result?: { readonly repeatCount?: number };
}

/** Per test, how many shots it took, to name an unnamed one as Vitest does. */
const counters = new WeakMap<Task, { repeat: number; current: number }>();

/**
 * Freezes every passing `toMatchScreenshot` as HTML and sends it to the Node side, with the route
 * and the recorded answers the test showed. Also clears the current test's records before every
 * test, and sends `options.routes` once per spec file. Call it once, in the setup file.
 */
export function freezeScreenshots(options: FreezeScreenshotsOptions = {}): void {
  const renameClasses = options.renameClasses ?? DEFAULT_RENAMED_CLASSES;
  const dropInlineStyles = options.dropInlineStyles ?? DEFAULT_DROPPED_INLINE_STYLES;
  const emptyElements = options.emptyElements ?? DEFAULT_EMPTIED_ELEMENTS;
  const routeSpecs = options.routeSpecs ?? DEFAULT_ROUTE_SPECS;
  const viewportSpecs = options.viewportSpecs;
  const appSchemes = colorSchemesOption(options.colorSchemes);
  const themeAttribute = options.themeAttribute ?? DEFAULT_THEME_ATTRIBUTE;
  const offline = options.offline === true;
  beforeEach(() => clearTestRecords());
  if (offline) beforeEach(() => resetOfflineState());
  if (options.routes) {
    const routes: RouteDescription[] = describeRoutes(options.routes);
    let sent = false;
    beforeAll(async () => {
      if (sent) return;
      sent = true;
      await (
        await command(FREEZE_ROUTES_COMMAND)
      )(routes);
    });
  }

  const proto = chai.Assertion.prototype as unknown as Record<PropertyKey, unknown>;
  if (proto[INSTALLED]) return;
  if (typeof proto['toMatchScreenshot'] !== 'function') {
    throw new Error(
      'freezeScreenshots: expect has no toMatchScreenshot; it needs a Vitest browser run.',
    );
  }
  proto[INSTALLED] = true;
  chai.util.overwriteMethod(
    chai.Assertion.prototype,
    'toMatchScreenshot',
    (original: (...args: unknown[]) => unknown) =>
      async function (this: Chai.AssertionStatic, ...args: unknown[]) {
        const test = expect.getState().currentTestName ?? '';
        const request = shotRequest(args);
        // Counted for every call, named or not, as Vitest counts them for its default name.
        const number = count(this);
        const name = request.name ?? `${test} ${number}`;
        const testPath = (expect.getState().testPath ?? '').split('\\').join('/');
        const refuse = async (what: string, fix: string) =>
          new Error(
            `freezeScreenshots: ${await specName(testPath)} took the screenshot '${name}' in ` +
              `'${test}' ${what}. ${fix} Nothing was frozen for it.`,
          );
        if (request.problem) {
          throw await refuse(
            `with malformed options: ${request.problem}`,
            `Give a kind from ${SCREENSHOT_KINDS.join(', ')}, and leave widths or schemes out ` +
              "only with a reason: { viewports: ['DESKTOP'], reason: '…' } (PHONE, TABLET, " +
              "DESKTOP), { colorSchemes: ['LIGHT'], reason: '…' } (LIGHT, DARK).",
          );
        }
        if (options.requireKind && request.kind === null) {
          throw await refuse(
            'without a kind',
            "Say what state it shows: toMatchScreenshot(name, { kind: 'DATA' }), one of " +
              `${SCREENSHOT_KINDS.join(', ')} (a refused write is ERROR).`,
          );
        }
        const viewports = shotViewports(request, viewportSpecs?.test(testPath) ?? false);
        const schemes = shotColorSchemes(request, appSchemes);
        const colorSchemeReason = schemes && request.colorSchemes ? (request.reason ?? null) : null;

        /** Vitest's matcher on the shot `as` names, then the route check, then the freeze. */
        const shoot = async (
          as: string | undefined,
          viewport: ScreenshotViewport | null,
          colorScheme: ColorScheme | null,
        ) => {
          const target = shotTarget(chai.util.flag(this, 'object'));
          const frozen = () => ({
            // On the live DOM, before the serializer: the HTML cannot tell a hidden mark from a shown one.
            triggers: visibleTriggers(target, document),
            dataMarks: visibleDataMarks(target, document),
            freeze: freezeShot(target, document, {
              renameClasses,
              dropInlineStyles,
              emptyElements,
            }),
          });
          // The page is frozen while Chromium still encodes the picture (qits-5204). What changed
          // the document since, such as the style sheet Playwright's own screenshot puts in and
          // takes out again, freezes it anew after the match; a failed match freezes nothing.
          const box = as !== undefined && target ? boxOnPage(target) : null;
          if (box) void (await optionalCommand(SHOT_BOX_COMMAND))?.(as, box);
          const matched = Promise.resolve(original.apply(this, vitestArgs(as, request.options)));
          matched.catch(() => undefined); // awaited below, whatever happens before
          const changes = documentChanges();
          let shot: ReturnType<typeof frozen> | undefined;
          try {
            await Promise.race([matched, turn().then(turn)]);
            shot = frozen();
            await matched;
            if (changes.any()) shot = undefined;
          } finally {
            changes.stop();
          }
          const why = routeSpecs.test(testPath) ? notThroughRoutes(options.routes) : undefined;
          if (why) {
            throw await refuse(
              `without the app's routes: ${why}`,
              'A page or layout spec under the routes directory shows the page where the app ' +
                "shows it: open the page through the app's routes (openRoute(), or " +
                'provideRouter(routes) with the routes from app.routes.ts) and navigate to its URL ' +
                'before the shot.',
            );
          }
          const measured = shotTarget(chai.util.flag(this, 'object')) ?? target;
          const cut = measured
            ? viewportCut(measured.getBoundingClientRect(), {
                width: window.innerWidth,
                height: window.innerHeight,
              })
            : null;
          if (cut) {
            throw await refuse(
              `while ${cut}`,
              'In Vitest browser mode the test iframe stops at the viewport, so anything outside ' +
                'it captures as blank white. Grow the test viewport (page.viewport(w, h) and ' +
                'restore it in afterEach), scroll the target fully into view, or shoot a ' +
                'viewport-sized container instead.',
            );
          }
          const { triggers, dataMarks, freeze } = shot ?? frozen();
          const payload: ScreenshotFreezePayload = {
            name,
            test,
            html: freeze.html,
            route: currentRoutePattern(),
            records: currentTestRecords(),
            assets: freeze.assets,
            outcomes: outcomeRecords().length,
            triggers,
            dataMarks,
            kind: request.kind,
            viewport,
            colorScheme,
            colorSchemes: appSchemes ?? null,
            colorSchemeReason,
            ...(offline ? { connectivity: shotConnectivity() } : {}),
          };
          await (
            await command(FREEZE_COMMAND)
          )(payload);
        };

        const html = document.documentElement;
        const before = html.getAttribute(themeAttribute);
        const emulate = schemes ? await command(FREEZE_COLOR_SCHEME_COMMAND) : null;

        /**
         * The shot at one width (`null` for the test's own), once per scheme when the app takes
         * them. What changes for a shot, the width and the scheme, changes together and settles
         * once (qits-5204); the test's own width and scheme come back after the last shot.
         */
        const shootSchemes = async (
          viewport: ScreenshotViewport | null,
          size: { width: number; height: number } | null,
        ) => {
          if (!schemes || !emulate) {
            try {
              await shoot(viewport ? viewportName(name, viewport) : request.name, viewport, null);
            } catch (error) {
              throw viewport && size ? atShot(error, { viewport, size }) : error;
            }
            return;
          }
          for (const scheme of schemes) {
            await emulate(scheme.toLowerCase());
            html.setAttribute(themeAttribute, scheme.toLowerCase());
            await settle();
            try {
              await shoot(viewportName(name, viewport, scheme), viewport, scheme);
            } catch (error) {
              throw atShot(error, { viewport, size, scheme });
            }
          }
        };

        if (!viewports && !schemes) {
          await shootSchemes(null, null);
          return;
        }
        const { page } = await import('vitest/browser');
        const own = { width: window.innerWidth, height: window.innerHeight };
        let current = own;
        try {
          if (!viewports) await shootSchemes(null, null);
          for (const viewport of viewports ?? []) {
            let size = viewportSize(viewport, own);
            if (size.width !== current.width || size.height !== current.height) {
              await page.viewport(size.width, size.height);
              current = size;
              // Settle at the preset width before measuring height (ticket qits-5824) and before any
              // scheme change (a widget like xterm.js that measures itself when its theme changes
              // must find its new size, not race with it).
              await settle();
            }
            for (let attempt = 0; attempt < MAX_FIT_RESIZES; attempt++) {
              const target = shotTarget(chai.util.flag(this, 'object'));
              const height = target
                ? fitViewportHeight(target.getBoundingClientRect(), size.height)
                : null;
              if (height === null) break;
              size = { width: size.width, height };
              await page.viewport(size.width, size.height);
              current = size;
              await settle();
            }
            await shootSchemes(viewport, size);
          }
        } finally {
          const viewportChanged = current.width !== own.width || current.height !== own.height;
          if (emulate) {
            if (before === null) html.removeAttribute(themeAttribute);
            else html.setAttribute(themeAttribute, before);
            await emulate(RESET_COLOR_SCHEME);
          }
          if (viewportChanged) await page.viewport(own.width, own.height);
          if (emulate || viewportChanged) await settle();
        }
      },
  );
}

/**
 * The page's own `requestAnimationFrame`, taken when this module loads (in the setup file, before
 * any test): `vi.useFakeTimers()` fakes it by default in Vitest 4 and 5 (every timer but
 * `nextTick` and `queueMicrotask`), and a frame asked of the fake clock never comes unless the test
 * advances it. The page keeps drawing real frames all the same.
 */
const nativeFrame: (callback: () => void) => unknown =
  typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame.bind(globalThis)
    : (callback) => setTimeout(callback, 16);

/**
 * The most drawing rounds a shot waits for a page that keeps changing, or an app that is never
 * stable: as many real frames as the fixed wait of qits-3360 took. A count, not a time: a `PENDING`
 * shot keeps the app unstable on purpose (an unflushed request is a pending task).
 */
const MAX_SETTLE_ROUNDS = 4;

/**
 * Lets the page settle after the width or the colour scheme changed, before a shot: real drawing
 * rounds until one changes nothing (qits-5204), at most {@link MAX_SETTLE_ROUNDS}.
 *
 * - One round ({@link drawn}) is a real frame and the tasks after it: media query listeners and
 *   resize observers run in the frame, and the change detection they schedule (zoneless, on the
 *   next `setTimeout` or frame) comes right after it, or keeps the app unstable until it has run.
 * - The page has settled when the round changed no node, attribute or text of the document and the
 *   TestBed's app, when a test module exists, is stable (`whenStable()` resolved). Most switches
 *   are plain CSS and end after one round, where the fixed wait took up to four frames each.
 * - An app that stays unstable (a request the spec leaves open) has settled after two such rounds in
 *   a row: what change detection was scheduled has run by then, and the request does not end alone.
 * - Under fake timers stability is not asked: zoneless change detection is scheduled on
 *   `setTimeout` and `requestAnimationFrame`, both fake then, so the app is stable only when the
 *   test's clock runs. The rounds are the page's own frames, so the CSS follows the width all the
 *   same.
 * - The test module is looked up without creating one (`TestBed.inject` would compile an empty
 *   module and lock the TestBed's configuration for the rest of the test).
 */
async function settle(): Promise<void> {
  const changes = documentChanges();
  const app = vi.isFakeTimers() ? undefined : testBedApplication();
  try {
    for (let round = 1, quiet = 0; round <= MAX_SETTLE_ROUNDS; round++) {
      changes.any();
      await drawn();
      // Asked after the round: change detection the round scheduled makes the app unstable again.
      let stable = !app;
      void app?.whenStable().then(() => (stable = true));
      await turn();
      quiet = changes.any() ? 0 : quiet + 1;
      if (quiet === 2 || (quiet === 1 && stable)) return;
    }
  } finally {
    changes.stop();
  }
}

/** Watches the document: `any()` says whether a node, attribute or text changed since it was asked last. */
function documentChanges(): { any(): boolean; stop(): void } {
  let changed = false;
  const observer = new MutationObserver(() => (changed = true));
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  return {
    any: () => {
      const since = observer.takeRecords().length > 0 || changed;
      changed = false;
      return since;
    },
    stop: () => observer.disconnect(),
  };
}

/** Subpixel tolerance matching Playwright's `enclosingIntRect` and `wholePixels()` in `plugin.mjs`. */
const PIXEL_EPSILON = 1e-3;

/**
 * Most height-growth resizes per preset viewport (ticket qits-5824): one fits a tall page, a second
 * catches a layout that settles once more after a scrollbar disappears or a resize observer runs,
 * and the cap prevents an infinite loop on an element sized by `100vh`.
 */
const MAX_FIT_RESIZES = 2;

/**
 * The viewport height needed for an element to fit without being cut at the bottom, or `null` when
 * it already fits within `currentHeight` (ticket qits-5824). Used in the preset-viewport loop so
 * tall pages (such as a `min-h-screen` shell on PHONE) grow the viewport height instead of clipping
 * below Vitest's iframe edge.
 */
export function fitViewportHeight(
  rect: Pick<DOMRectReadOnly, 'bottom'>,
  currentHeight: number,
): number | null {
  const bottom = Math.ceil(rect.bottom - PIXEL_EPSILON);
  return bottom > currentHeight ? bottom : null;
}

/**
 * Describes how an element's pixel box extends outside the viewport `[0..width] × [0..height]`
 * (with the same `1e-3` subpixel tolerance as Playwright's `enclosingIntRect`), or `null` when it
 * lies completely inside (ticket qits-5824).
 */
export function viewportCut(
  rect: Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>,
  viewport: { readonly width: number; readonly height: number },
): string | null {
  const left = Math.floor(rect.left + PIXEL_EPSILON);
  const top = Math.floor(rect.top + PIXEL_EPSILON);
  const right = Math.ceil(rect.right - PIXEL_EPSILON);
  const bottom = Math.ceil(rect.bottom - PIXEL_EPSILON);
  const sides: string[] = [];
  if (left < 0) sides.push(`left (${left} < 0)`);
  if (top < 0) sides.push(`top (${top} < 0)`);
  if (right > viewport.width) sides.push(`right (${right} > ${viewport.width})`);
  if (bottom > viewport.height) sides.push(`bottom (${bottom} > ${viewport.height})`);
  if (sides.length === 0) return null;
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return (
    `cut on the ${sides.join(', ')}: element box [${left}..${right}]x[${top}..${bottom}] ` +
    `(${width}x${height}) extends outside the ${viewport.width}x${viewport.height} viewport`
  );
}

/**
 * Where an element lies in the browser's page: its box in this document, moved by the frames around
 * it (Vitest runs the tests in one, and `scrollIntoView()` scrolls the page around it too). `null`
 * where a frame cannot be read or is drawn at another scale; the capture then asks Playwright.
 */
export function boxOnPage(element: Element): DOMRectInit | null {
  let { x, y } = element.getBoundingClientRect();
  const { width, height } = element.getBoundingClientRect();
  for (let view = element.ownerDocument.defaultView; view && view !== view.parent;) {
    const frame = view.frameElement;
    if (!frame) return null;
    const around = frame.getBoundingClientRect();
    if (around.width !== view.innerWidth || around.height !== view.innerHeight) return null;
    x += around.x;
    y += around.y;
    view = view.parent as typeof view;
  }
  return { x, y, width, height };
}

/** One real frame drawn (its resize observers run after its callbacks), and the task after it. */
async function drawn(): Promise<void> {
  await new Promise<void>((resolve) => nativeFrame(resolve));
  await turn();
}

const channel = new MessageChannel();

/** One turn of the event loop, never of a fake clock: a message, which no fake timer replaces. */
function turn(): Promise<void> {
  return new Promise((resolve) => {
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(null);
  });
}

/** The TestBed's `ApplicationRef` when a test module exists, else undefined (never creates one). */
function testBedApplication(): ApplicationRef | undefined {
  try {
    const testBed = getTestBed() as unknown as { _testModuleRef?: unknown };
    if (!testBed._testModuleRef) return undefined;
    return TestBed.inject(ApplicationRef, null) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The shot's number in its test, counted as Vitest counts it for the default name. */
function count(assertion: object): number {
  const task = chai.util.flag(assertion, 'vitest-test') as Task | undefined;
  if (!task) return 1;
  const repeat = task.result?.repeatCount ?? 0;
  let counter = counters.get(task);
  if (!counter || counter.repeat !== repeat) counters.set(task, (counter = { repeat, current: 0 }));
  return ++counter.current;
}

/** The screenshotted element: an element, a locator's element, or `null` for the page. */
function shotTarget(subject: unknown): Element | null {
  if (subject instanceof Element) return subject;
  const locator = subject as { element?: unknown } | null;
  if (locator && typeof locator === 'object' && typeof locator.element === 'function') {
    try {
      return (locator as { element(): Element }).element();
    } catch {
      return null;
    }
  }
  return null;
}
