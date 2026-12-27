/**
 * The Node side of the screenshot freezes (ticket qits-1947): `freezeScreenshots()` in
 * `@qits/angular/testing/browser` sends every passing screenshot as HTML through the `qitsFreeze`
 * browser command, and the app's route tree through `qitsFreezeRoutes`; this keeps them until the
 * run ends and then writes, under the freeze directory (default `src/testing/browser/freezes`):
 *
 *   <spec path relative to the root>/<screenshot name>.html   one file per screenshot
 *   <spec path relative to the root>/<name>-<viewport>.html   one per preset width (viewportSpecs)
 *   <spec path relative to the root>/<name>[-<viewport>]-<scheme>.html   one per colour scheme
 *   assets/<file name>                                        same-origin files the HTML uses
 *   manifest.json                                             what is where (below)
 *
 *   {
 *     "routes": [
 *       { "path": "projects", "fullPath": "projects", "entry": true, "children": [ … ] },
 *       { "path": "go", "fullPath": "go", "forward": true,
 *         "children": [{ "path": "", "fullPath": "go", "rendersNothing": true }] }
 *     ],
 *     "shared": {                         // each different list once (below)
 *       "records": [[{ "provider": "qits-projects-service", "state": "…", "operationId": "…" }]],
 *       "triggers": [["projects:open"]],
 *       "dataMarks": [[{ "source": "qits-projects-service#listProjects", "item": "id=1",
 *                        "field": "name", "derived": [] }]]
 *     },
 *     "freezes": [{
 *       "file": "src/app/routes/projects/projects.page.browser.spec.ts/list.html",
 *       "spec": "src/app/routes/projects/projects.page.browser.spec.ts",
 *       "test": "projects page > lists the projects",
 *       "name": "list",
 *       "kind": "DATA",                   // DATA | NO_DATA | PENDING | ERROR, null when the shot gave none
 *       "viewport": null,                 // PHONE | TABLET | DESKTOP for a shot at a preset width
 *       "route": "projects",              // null unless a page or layout spec under routes/ (routeSpecs)
 *       "records": 0,                     // the recorded answers: shared.records[0]
 *       "triggers": 0,                    // the visible outcome marks, `<interaction>:<outcome>`
 *       "dataMarks": 0                    // the visible data marks; no key without one
 *     }],
 *     "byRoute": { "projects": ["src/app/routes/projects/projects.page.browser.spec.ts/list.html"] },
 *     "outcomes": {
 *       "declared": [{ "route": "projects", "interaction": "projects", "outcome": "open",
 *                      "kind": "exit", "to": "projects/:slug", "global": false,
 *                      "triggered": true, "file": "src/app/routes/projects/projects.page.ts" }],
 *       "fired": [{ "spec": "…", "test": "…", "route": "projects", "interaction": "projects",
 *                   "outcome": "open", "kind": "exit", "freeze": "…/list.html" }]
 *     }
 *   }
 *
 * Shared lists (ticket qits-5383): most freezes repeat the `records`, `triggers` and `dataMarks` of
 * another, so `shared` holds each different list once, in the order the sorted freezes first use it,
 * and a freeze holds the index. Two lists are the same when their JSON is. `shared` always has its
 * three keys. The file has no indentation and one newline at the end. A reader takes a number as an
 * index and a list as the list itself, so a manifest written before this reads too.
 * `readFreezeManifest()` gives every freeze its lists back and drops `shared`; everything else here
 * works on that form. An index `shared` does not hold makes the whole file unreadable.
 *
 * `file` is relative to the freeze directory. A run replaces only what it saw completely: a spec
 * whose tests all ran and passed gets exactly the freezes it sent (its other files are deleted), a
 * spec file that no longer exists loses its freezes, and a spec that failed, was filtered or did not
 * run keeps the freezes it had. Every run writes, update run or not.
 *
 * The outcomes (ticket qits-2003): `declared` is read from the app's source at the end of every run
 * (`declaredOutcomes()` in `outcomes.mjs`); `fired` are the records `recordOutcomes()` sends through
 * `qitsOutcomes` after each test, kept per spec by the freezes' rules. A fired record's `freeze` is
 * the first freeze of its test whose shot came after it (the freeze's `outcomes` count, the test's
 * records at shot time, is greater than the record's index in the test), `null` when no shot did.
 *
 * Kinds and preset widths (ticket qits-2046): `kind` is the state the shot says it shows
 * (`toMatchScreenshot(name, { kind })`), `null` when it gave none. A shot in a spec the browser
 * side's `viewportSpecs` matches is taken once per preset width, PHONE, TABLET and DESKTOP in that
 * order: each is its own freeze, `<name>-phone.html` and so on, with the record's `name` the name
 * the spec gave and `viewport` the width; a shot at the test's own viewport has `viewport: null` and
 * keeps `<name>.html`. A fired record's `freeze` prefers the DESKTOP freeze of the first shot after
 * it, and falls back to that shot's first freeze. Both fields are optional for a reader: a manifest
 * written before them (and entries kept from specs a run skipped) reads as `null`, and is written
 * back with `null`.
 *
 * Colour schemes (ticket qits-2083): in an app that gives `freezeScreenshots({ colorSchemes })`,
 * every shot is taken once per scheme, LIGHT then DARK, at each width: `<name>[-<viewport>]-light`
 * and `-dark` (the scheme is the last suffix, as on the PNG). The manifest then carries the option
 * as a top-level `"colorSchemes": ["LIGHT", "DARK"]`, and each freeze `"colorScheme"` (the scheme,
 * `null` for one taken without it) and `"colorSchemeReason"` (the shot's `reason` when it named its
 * own `colorSchemes`, else `null`). Without the option none of the three keys is written; a reader
 * takes a missing key as `null`. The top-level value is the one the run's payloads carried; a run
 * that froze nothing keeps the previous manifest's. An outcome
 * links to the first scheme its shot took (LIGHT unless it opted out of it), at DESKTOP as above.
 * `colorSchemeGaps()` is what `qits-angular screenshots --check` holds the manifest to.
 *
 * Offline shots (ticket qits-2151): in an app that gives `freezeScreenshots({ offline: true })`,
 * every payload carries the page's `connectivity` at the shot, and the manifest then has a
 * top-level `"offline": true`, each freeze a `"connectivity"` next to `colorScheme` (`null` for an
 * entry kept from a run without it), and `"offlineOptOuts"` after `byRoute`:
 *
 *   "connectivity": {
 *     "network": "OFFLINE",                // ONLINE | OFFLINE, as navigator.onLine said at the shot
 *     "outbox": [{ "operation": "qits-notes-service#renameNote", "state": "PENDING", "recordId": "n1" }],
 *                                          // PENDING | SENDING | CONFLICT | FAILED, oldest first;
 *                                          // a CONFLICT also has "currentVersion": "2" (or null)
 *     "cacheResources": ["qits-notes-service#getNote"],   // the live offline: 'cache' resources
 *     "cached": [{ "operation": "qits-notes-service#getNote", "cachedAt": "2026-01-01T00:00:00.000Z" }],
 *                                          // shown from the store, by operation (qits-2153)
 *     "queueMutations": ["qits-notes-service#renameNote"] // the live offline: 'queue' mutations
 *   },
 *   "offlineOptOuts": [{ "spec": "…", "reason": "…", "network": true, "operations": ["…"] }]
 *
 * An opt-out is what a spec's `offlineShotsNotTaken()` sent through `qitsOfflineOptOut`, kept per
 * spec by the freezes' rules. Without the option none of the three keys is written. The top-level
 * value is the one the run's payloads carried (a payload with `connectivity` is a run with the
 * option); a run that froze nothing keeps the previous manifest's. A fired outcome links to a freeze, so it shows that freeze's connectivity.
 * `offlineGaps()` is what `qits-angular screenshots --check` holds the manifest to.
 *
 * Entry points (ticket qits-2049): a route's `entry` is `true` when `describeRoutes()` sees
 * `route.data.qitsEntry === true` (`QITS_ENTRY`), and is omitted otherwise. It marks a route that is
 * entered from outside the app — an idp redirect, an old bookmarked address — rather than by an
 * exit this app declares, so `outcomeGaps()` (`outcomes.mjs`) does not ask it for an inbound exit.
 *
 * Forwards (ticket qits-2076): `describeRoutes()` writes `rendersNothing: true` on a route with no
 * component, lazy load or redirect of its own whose children render nothing too (a layout's `''`
 * child, a `:tab` child that only feeds it a parameter). At the end of the run, with `declared`
 * known, this writes `forward: true` on each route `forwardRoutes()` (`outcomes.mjs`) names: one
 * that renders a component, whose own declared entries are all `exit()`s with `triggered: false`,
 * and below which nothing renders. The flag sits on that route only, never on its `rendersNothing`
 * descendants; a route tree kept from an earlier run is judged again. Both are omitted when false.
 *
 * Requests (ticket qits-4747): a record's `paths` are the paths of the GET requests it answered,
 * without origin and query, so a reader can tell which of two recordings of one operation belongs to
 * which part of the page. The key is written only when the record answered one.
 *
 * Data marks (ticket qits-2141): pages carry the data directives' marks as attributes
 * (`data-qits-source`, `data-qits-item`, `data-qits-field`, `data-qits-derived`). Each freeze's
 * `dataMarks` is the browser side's `visibleDataMarks()`, normalised to its four fields (`derived`
 * coerced to a string array), deduplicated and sorted the same way as there. It is written only
 * when the freeze shows at least one mark, right after `triggers`; a freeze without one has no
 * `dataMarks` key at all. An entry kept from a spec a run skipped keeps whatever `dataMarks` (or lack
 * of one) it already had.
 *
 * Changed only (ticket qits-5506): a freeze whose bytes its `.ref` names is not written, not even to
 * the staging directory. The manifest names it like any other, and what `--check` reads in it goes
 * to one file beside the record (`writeUnchangedFreezes()` in `record.mjs`).
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, posix, relative, resolve } from 'node:path';
import { REF_SUFFIX, isRefOf, readRef, toPosix, writeUnchangedFreezes } from './record.mjs';
import { DEFAULT_ROUTES, declaredOutcomes, frozenMarks, markForwards } from './outcomes.mjs';
import { frozenControls } from './states.mjs';

export const DEFAULT_FREEZE_DIRECTORY = 'src/testing/browser/freezes';

/**
 * The specs whose freezes name their route: the page and layout specs under `src/app/routes/`,
 * which open the page through the app's routes (`freezeScreenshots()` checks that, with the same
 * default). Pattern and UI specs, and a `$layout` layout's (the shell), mount stand-in routes.
 */
export const DEFAULT_ROUTE_SPECS =
  /(^|\/)src\/app\/routes\/.*\.(page|layout)\.browser\.spec\.[cm]?[jt]sx?$/;

/** The browser commands, as `@qits/angular/testing/browser` names them. */
export const FREEZE_COMMAND = 'qitsFreeze';
export const FREEZE_ROUTES_COMMAND = 'qitsFreezeRoutes';
export const OUTCOMES_COMMAND = 'qitsOutcomes';
export const FREEZE_COLOR_SCHEME_COMMAND = 'qitsColorScheme';
export const OFFLINE_OPT_OUT_COMMAND = 'qitsOfflineOptOut';
export const SHOT_BOX_COMMAND = 'qitsShotBox';

/**
 * What the browser sends `qitsColorScheme` to reset the emulation (`RESET_COLOR_SCHEME` there): a
 * string, because Vitest 5's browser tester throws on a `null` first argument of any command.
 */
export const RESET_COLOR_SCHEME = 'reset';

/** What a same-origin URL is in the HTML the browser sends (`FREEZE_ASSET_PREFIX` there). */
const ASSET = /qits-freeze-asset:(\/[^"'\s),?#]*)/g;

export const MANIFEST = 'manifest.json';

/** The lists of a freeze that `shared` holds once each (ticket qits-5383), in the file's order. */
const SHARED_LISTS = Object.freeze(['records', 'triggers', 'dataMarks']);

/** The kinds a shot may say it shows (`ScreenshotKind` in `@qits/angular/testing/browser`). */
export const SCREENSHOT_KINDS = Object.freeze(['DATA', 'NO_DATA', 'PENDING', 'ERROR']);

/** The preset widths, in the order a shot is taken at them (`ScreenshotViewport` there). */
export const SCREENSHOT_VIEWPORTS = Object.freeze(['PHONE', 'TABLET', 'DESKTOP']);

/** The colour schemes, in the order a shot is taken in them (`ColorScheme` there). */
export const COLOR_SCHEMES = Object.freeze(['LIGHT', 'DARK']);

/** What a page's network was at a shot (`ShotNetwork` there, ticket qits-2151). */
export const NETWORKS = Object.freeze(['ONLINE', 'OFFLINE']);

/** An outbox entry's state at a shot (`ShotOutboxState` there). */
export const OUTBOX_STATES = Object.freeze(['PENDING', 'SENDING', 'CONFLICT', 'FAILED']);

/** The width an outcome links to first: the one a reader shows by default. */
const LINKED_VIEWPORT = 'DESKTOP';

const oneOf = (values, value) => (values.includes(value) ? value : null);

/** A reason as the manifest keeps it: a non-empty string, else `null`. */
const reasonOf = (value) => (typeof value === 'string' && value.trim() !== '' ? value : null);

/**
 * A colour-scheme option as the manifest keeps it: the schemes in {@link COLOR_SCHEMES} order, or
 * `null` when it is not a non-empty list of them.
 */
function schemesOf(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (!value.every((scheme) => COLOR_SCHEMES.includes(scheme))) return null;
  return COLOR_SCHEMES.filter((scheme) => value.includes(scheme));
}

/** A list of operation keys as the manifest keeps it: strings only, deduplicated and sorted. */
const operationsOf = (value) =>
  [...new Set((Array.isArray(value) ? value : []).filter((op) => typeof op === 'string'))].sort(
    compare,
  );

/** An id or a version as the manifest keeps it: a string, a number stringified, else `null`. */
const textOf = (value) =>
  typeof value === 'string' ? value : Number.isFinite(value) ? String(value) : null;

/** An outbox entry as the manifest keeps it, or `null` with no operation or an unknown state. */
function outboxEntryOf(entry) {
  if (typeof entry?.operation !== 'string') return null;
  const state = oneOf(OUTBOX_STATES, entry.state);
  if (state === null) return null;
  return {
    operation: entry.operation,
    state,
    recordId: textOf(entry.recordId),
    // Only a conflict names the server's version (ticket qits-2153).
    ...(state === 'CONFLICT' ? { currentVersion: textOf(entry.currentVersion) } : {}),
  };
}

/**
 * The `cached` list (ticket qits-2153) as the manifest keeps it: entries with a string operation
 * and a valid instant only, `cachedAt` as an ISO string, one per operation (the latest `cachedAt`
 * when one repeats), sorted by operation.
 */
function cachedOf(value) {
  const latest = new Map();
  for (const entry of Array.isArray(value) ? value : []) {
    if (typeof entry?.operation !== 'string' || typeof entry.cachedAt !== 'string') continue;
    const at = Date.parse(entry.cachedAt);
    if (Number.isNaN(at)) continue;
    if (!latest.has(entry.operation) || at > latest.get(entry.operation)) {
      latest.set(entry.operation, at);
    }
  }
  return [...latest.keys()]
    .sort(compare)
    .map((operation) => ({ operation, cachedAt: new Date(latest.get(operation)).toISOString() }));
}

/**
 * A payload's `connectivity` (ticket qits-2151) as the manifest keeps it, or `null` when it is
 * missing or carries no known network. The outbox keeps its order (oldest first) and drops entries
 * with no operation or an unknown state; `cached` drops malformed entries (ticket qits-2153).
 */
function connectivityOf(value) {
  if (!value || typeof value !== 'object') return null;
  const network = oneOf(NETWORKS, value.network);
  if (network === null) return null;
  return {
    network,
    outbox: (Array.isArray(value.outbox) ? value.outbox : [])
      .map(outboxEntryOf)
      .filter((entry) => entry !== null),
    cacheResources: operationsOf(value.cacheResources),
    cached: cachedOf(value.cached),
    queueMutations: operationsOf(value.queueMutations),
  };
}

/** An opt-out as the manifest keeps it, or `null` without a reason. */
function optOutOf(spec, value) {
  const reason = reasonOf(value?.reason);
  if (reason === null) return null;
  return {
    spec,
    reason,
    network: value.network === true,
    operations: operationsOf(value.operations),
  };
}

/**
 * The offline shots a manifest with `"offline": true` misses (ticket qits-2151), one message each.
 * Per route (the freezes whose `route` is not `null`):
 *
 * - a freeze lists a `cacheResources` entry, and none on the route was taken `OFFLINE`:
 *   `<route>: no offline shot`;
 * - for each operation in a freeze's `queueMutations`, no freeze's outbox holds it `PENDING`:
 *   `<route>: no pending shot of <operation>`, and none `CONFLICT`: `no conflict shot of …`.
 *
 * An opt-out (`offlineOptOuts`) from a spec with a freeze on the route silences them: `network` the
 * offline gap, `operations` those operations' gaps, and one with neither every gap of the route.
 * Empty without `"offline": true`.
 */
export function offlineGaps(manifest) {
  if (manifest?.offline !== true) return [];
  const routes = new Map();
  for (const freeze of Array.isArray(manifest.freezes) ? manifest.freezes : []) {
    if (typeof freeze?.route !== 'string') continue;
    const route = routes.get(freeze.route) ?? {
      specs: new Set(),
      cache: false,
      offline: false,
      queue: new Set(),
      pending: new Set(),
      conflict: new Set(),
    };
    route.specs.add(freeze.spec);
    const connectivity = connectivityOf(freeze.connectivity);
    if (connectivity) {
      if (connectivity.cacheResources.length > 0) route.cache = true;
      if (connectivity.network === 'OFFLINE') route.offline = true;
      for (const op of connectivity.queueMutations) route.queue.add(op);
      for (const { operation, state } of connectivity.outbox) {
        if (state === 'PENDING') route.pending.add(operation);
        if (state === 'CONFLICT') route.conflict.add(operation);
      }
    }
    routes.set(freeze.route, route);
  }
  const optOuts = (Array.isArray(manifest.offlineOptOuts) ? manifest.offlineOptOuts : [])
    .map((optOut) => optOutOf(optOut?.spec, optOut))
    .filter((optOut) => optOut !== null);
  const gaps = [];
  for (const [name, route] of routes) {
    const covering = optOuts.filter((optOut) => route.specs.has(optOut.spec));
    const everything = covering.some((o) => !o.network && o.operations.length === 0);
    if (everything) continue;
    const network = covering.some((o) => o.network);
    const operations = new Set(covering.flatMap((o) => o.operations));
    if (route.cache && !route.offline && !network) gaps.push(`${name}: no offline shot`);
    for (const op of [...route.queue].sort(compare)) {
      if (operations.has(op)) continue;
      if (!route.pending.has(op)) gaps.push(`${name}: no pending shot of ${op}`);
      if (!route.conflict.has(op)) gaps.push(`${name}: no conflict shot of ${op}`);
    }
  }
  return gaps.sort(compare);
}

/**
 * The freeze file of a shot, relative to the freeze directory: `<spec>/<slug>.html`, or
 * `<spec>/<slug>-<viewport>.html` for a shot at a preset width, as Vitest names its PNG
 * `<name>-<viewport>-<browser>-<platform>.png` (the browser side suffixes the name it compares). A
 * shot in a colour scheme (ticket qits-2083) takes the scheme as the last suffix:
 * `<spec>/<slug>[-<viewport>]-light.html`, `-dark`.
 */
export function freezeFile(spec, name, viewport = null, colorScheme = null) {
  const width = viewport ? `-${viewport.toLowerCase()}` : '';
  const scheme = colorScheme ? `-${colorScheme.toLowerCase()}` : '';
  return `${spec}/${freezeSlug(name)}${width}${scheme}.html`;
}

/**
 * The page and layout shots (`route` not `null`) that lack a scheme of the manifest's
 * `colorSchemes` (ticket qits-2083), one message each: `<spec> '<name>' [<viewport>]: missing DARK`.
 * The freezes are grouped by spec, test, name and viewport; a group misses each scheme of
 * `colorSchemes` none of its freezes was taken in, unless one of them opted out (its
 * `colorSchemeReason` is set). A freeze without a scheme counts as none taken. Empty without
 * `colorSchemes` in the manifest.
 */
export function colorSchemeGaps(manifest) {
  const wanted = schemesOf(manifest?.colorSchemes);
  if (!wanted) return [];
  const groups = new Map();
  for (const freeze of Array.isArray(manifest.freezes) ? manifest.freezes : []) {
    if (freeze?.route === null || freeze?.route === undefined) continue;
    const viewport = oneOf(SCREENSHOT_VIEWPORTS, freeze.viewport);
    const key = JSON.stringify([freeze.spec, freeze.test, freeze.name, viewport]);
    const group = groups.get(key) ?? { freeze, viewport, taken: new Set(), optedOut: false };
    const scheme = oneOf(COLOR_SCHEMES, freeze.colorScheme);
    if (scheme) group.taken.add(scheme);
    if (reasonOf(freeze.colorSchemeReason)) group.optedOut = true;
    groups.set(key, group);
  }
  const gaps = [];
  for (const { freeze, viewport, taken, optedOut } of groups.values()) {
    if (optedOut) continue;
    const missing = wanted.filter((scheme) => !taken.has(scheme));
    if (missing.length === 0) continue;
    gaps.push(
      `${freeze.spec} '${freeze.name}'${viewport ? ` [${viewport}]` : ''}: missing ${missing.join(', ')}`,
    );
  }
  return gaps.sort(compare);
}
const ASSETS = 'assets';

/**
 * The file name a screenshot's name gives, without the extension, as Vitest's
 * `resolveScreenshotPath` gets it as `arg` (`@vitest/browser`, `resolveOptions` and `sanitizeArg`):
 * a `.png` extension is dropped (with the directories before it, as `basename` does there), and each
 * path segment keeps only word characters and single hyphens.
 */
export function freezeSlug(name) {
  const extension = extname(name);
  const arg = extension === '.png' ? basename(name, extension) : name;
  const sanitize = (segment) =>
    segment
      .replace(/\s+/g, '-')
      .replace(/[^\w-]+/g, '')
      .replace(/-{2,}/g, '-');
  return posix.relative('/', posix.join('/', arg)).split('/').map(sanitize).join('/');
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** `a` and `b`, with `null` first; otherwise the usual string order (ticket qits-2141). */
const compareNullable = (a, b) => (a === b ? 0 : a === null ? -1 : b === null ? 1 : compare(a, b));

/** `a` and `b` element-wise, then by length (a shorter list first when it is a prefix). */
function compareDerived(a, b) {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const c = compareNullable(a[i], b[i]);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

const compareDataMark = (a, b) =>
  compareNullable(a.source, b.source) ||
  compareNullable(a.item, b.item) ||
  compareNullable(a.field, b.field) ||
  compareDerived(a.derived, b.derived);

/** One data mark as the manifest keeps it: only its four fields, `derived` a string array. */
function dataMarkOf(mark) {
  return {
    source: typeof mark?.source === 'string' ? mark.source : null,
    item: typeof mark?.item === 'string' ? mark.item : null,
    field: typeof mark?.field === 'string' ? mark.field : null,
    derived: Array.isArray(mark?.derived) ? mark.derived.map(String) : [],
  };
}

/**
 * The data marks a shot sent (ticket qits-2141), as the manifest keeps them: only the four
 * fields, deduplicated and sorted as the browser side's `visibleDataMarks()` sorts them.
 */
function dataMarksOf(marks) {
  const seen = new Map();
  for (const raw of Array.isArray(marks) ? marks : []) {
    const mark = dataMarkOf(raw);
    seen.set(JSON.stringify([mark.source, mark.item, mark.field, mark.derived]), mark);
  }
  return [...seen.values()].sort(compareDataMark);
}

/**
 * Collects the freezes of one run and writes them at its end.
 *
 * @param {{ root: string, dir?: string, routeSpecs?: RegExp, routes?: string, refs?: string,
 *   changedOnly?: boolean, unchanged?: string }} options
 *   `routes`: the routes directory the declarations are scoped by (default `src/app/routes`).
 *   `changedOnly`: leave out a freeze whose `.ref` under `refs` names its bytes, and write what
 *   `--check` reads in it to the file `unchanged`.
 */
export function freezeWriter({
  root,
  dir = DEFAULT_FREEZE_DIRECTORY,
  routeSpecs = DEFAULT_ROUTE_SPECS,
  routes: routesDir = DEFAULT_ROUTES,
  refs,
  changedOnly = false,
  unchanged,
}) {
  const base = resolve(root, dir);
  const refsBase = refs ? join(root, refs, relative(root, base)) : undefined;
  /**
   * Where the run's HTML waits until its spec is complete (qits-5204): on disk, not in this process,
   * where the freezes of a large app took several hundred MB. Made with the first freeze, removed at
   * the end of the run or of the process. Never written synchronously: this process answers every
   * browser page of the run, and all of them stood still while a slow disk took one file.
   */
  let staging;
  const stage = (html) => {
    if (staging === undefined) {
      staging = mkdtempSync(join(tmpdir(), 'qits-freezes-'));
      process.once('exit', unstage);
    }
    const path = join(staging, `${++staged}.html`);
    return { path, written: writeFile(path, html) };
  };
  let staged = 0;
  function unstage() {
    process.removeListener('exit', unstage);
    if (staging !== undefined) rmSync(staging, { recursive: true, force: true });
    staging = undefined;
  }
  /** spec → Map(file → { entry, html: its staged file, facts: of a freeze left out, assets: Map(name → source), outcomes, shot }) */
  let pending = new Map();
  /** spec → Map(test → the test's fired records, in order) */
  let pendingOutcomes = new Map();
  /** Orders the shots of a run, so a record links to the first shot after it. */
  let shots = 0;
  /** asset name → the request path it was copied from, this run */
  let assetSources = new Map();
  let routes;
  /** The `colorSchemes` option this run's payloads carried (`null`: off), `undefined` before one. */
  let runColorSchemes;
  /** Whether this run's payloads carried `connectivity` (ticket qits-2151), `undefined` before one. */
  let runOffline;
  /** spec → the offline opt-outs it sent this run, in order */
  let pendingOptOuts = new Map();

  /** The copy's name for a same-origin `path`, and the file it is copied from (or `null`). */
  function assetFor(path) {
    const decoded = decodeURIComponent(path);
    const candidates = decoded.startsWith('/@fs/')
      ? [decoded.slice('/@fs'.length)]
      : [join(root, decoded), join(root, 'public', decoded)];
    const source = candidates.find((candidate) => existsSync(candidate)) ?? null;
    if (source === null) return { name: null, source };
    const name = basename(source);
    const before = assetSources.get(name);
    if (before !== undefined && before !== path) {
      throw new Error(
        `screenshot freezes: ${before} and ${path} would both be copied to ${dir}/${ASSETS}/${name}; ` +
          'give one of them another file name.',
      );
    }
    assetSources.set(name, path);
    return { name, source };
  }

  return {
    start() {
      unstage();
      pending = new Map();
      pendingOutcomes = new Map();
      shots = 0;
      assetSources = new Map();
      routes = undefined;
      runColorSchemes = undefined;
      runOffline = undefined;
      pendingOptOuts = new Map();
    },

    /**
     * The `colorSchemes` option this run's payloads carried, in {@link COLOR_SCHEMES} order (`null`:
     * they carried none), or `undefined` when the run sent no freeze payload yet.
     */
    colorSchemes() {
      return runColorSchemes;
    },

    /**
     * Whether this run's payloads carried `connectivity` (`freezeScreenshots({ offline: true })`,
     * ticket qits-2151), or `undefined` when the run sent no freeze payload yet.
     */
    offline() {
      return runOffline;
    },

    /**
     * The `qitsOfflineOptOut` command, for the spec at `testPath`: one `offlineShotsNotTaken()`. One
     * without a reason is dropped with a warning.
     */
    addOfflineOptOut(testPath, payload) {
      const spec = toPosix(relative(root, testPath));
      const optOut = optOutOf(spec, payload);
      if (optOut === null) {
        console.warn(
          `screenshot freezes: ${spec} sent an offline opt-out without a reason; dropped`,
        );
        return;
      }
      pendingOptOuts.set(spec, [...(pendingOptOuts.get(spec) ?? []), optOut]);
    },

    /** The `qitsFreezeRoutes` command: the app's route tree, as `describeRoutes()` gives it. */
    setRoutes(tree) {
      routes = tree;
    },

    /** The `qitsFreeze` command, for the spec at `testPath`. Resolves once the HTML is on disk. */
    add(
      testPath,
      {
        name,
        test,
        html,
        route,
        records,
        outcomes,
        triggers,
        dataMarks,
        kind,
        viewport,
        colorScheme,
        colorSchemes,
        colorSchemeReason,
        connectivity,
      },
    ) {
      const spec = toPosix(relative(root, testPath));
      const width = oneOf(SCREENSHOT_VIEWPORTS, viewport);
      const scheme = oneOf(COLOR_SCHEMES, colorScheme);
      runColorSchemes = schemesOf(colorSchemes);
      // The key is there only with the option, so its presence is the option.
      runOffline = connectivity !== undefined;
      const file = freezeFile(spec, name, width, scheme);
      const toAssets = toPosix(relative(dirname(join(base, file)), join(base, ASSETS)));
      const assets = new Map();
      const rewritten = html.replace(ASSET, (_, path) => {
        const { name: copy, source } = assetFor(path);
        if (copy === null) {
          console.warn(
            `screenshot freezes: ${path} (in ${file}) is not a file under ${root}; the freeze keeps its URL`,
          );
          return path;
        }
        assets.set(copy, source);
        return `${toAssets}/${copy}`;
      });
      const entry = {
        file,
        spec,
        test,
        name,
        kind: oneOf(SCREENSHOT_KINDS, kind),
        viewport: width,
        colorScheme: scheme,
        colorSchemeReason: reasonOf(colorSchemeReason),
        connectivity: connectivityOf(connectivity),
        route: routeSpecs.test(spec) ? (route ?? null) : null,
        records: (records ?? []).map(({ provider, state, operationId, paths }) => ({
          provider,
          state,
          operationId,
          ...(paths?.length ? { paths: [...paths] } : {}),
        })),
        triggers: [...new Set(triggers ?? [])].sort(compare),
        dataMarks: dataMarksOf(dataMarks),
      };
      const freezes = pending.get(spec) ?? new Map();
      const same =
        changedOnly &&
        isRefOf(readRef(join(refsBase, `${file}${REF_SUFFIX}`)), Buffer.from(rewritten));
      const staged = same ? undefined : stage(rewritten);
      freezes.set(file, {
        entry,
        html: staged?.path,
        facts: same
          ? { marks: [...frozenMarks(rewritten)], controls: frozenControls(rewritten) }
          : undefined,
        assets,
        outcomes: outcomes ?? 0,
        shot: ++shots,
      });
      pending.set(spec, freezes);
      return staged?.written ?? Promise.resolve();
    },

    /**
     * The `qitsOutcomes` command, for the spec at `testPath`: the records one test reached, in
     * order. A test that sends again (a retry) replaces what it sent before.
     */
    addOutcomes(testPath, records) {
      const spec = toPosix(relative(root, testPath));
      const byTest = pendingOutcomes.get(spec) ?? new Map();
      const sent = new Map();
      for (const { test, route, interaction, outcome, kind } of records ?? []) {
        const list = sent.get(test) ?? [];
        list.push({
          spec,
          test,
          route: routeSpecs.test(spec) ? (route ?? null) : null,
          interaction,
          outcome,
          kind,
        });
        sent.set(test, list);
      }
      for (const [test, list] of sent) byTest.set(test, list);
      pendingOutcomes.set(spec, byTest);
    },

    /**
     * Writes what the run froze. `testModules` are the run's modules, `complete(module)` whether
     * every test in one ran and passed.
     */
    end(testModules, complete) {
      const manifestPath = join(base, MANIFEST);
      const old = readManifest(base);
      const entries = new Map(old.freezes.map((entry) => [entry.file, entry]));
      let fired = old.fired;
      let optOuts = old.optOuts;
      const drop = (spec) => {
        for (const [file, entry] of entries) if (entry.spec === spec) entries.delete(file);
        fired = fired.filter((record) => record.spec !== spec);
        optOuts = optOuts.filter((optOut) => optOut.spec !== spec);
      };

      for (const spec of new Set(
        [...old.freezes, ...old.fired, ...old.optOuts].map((entry) => entry.spec),
      )) {
        if (existsSync(join(root, spec))) continue;
        drop(spec);
        rmSync(join(base, spec), { recursive: true, force: true });
        pruneEmpty(dirname(join(base, spec)), base);
      }

      const leftOut = new Map();
      const usedAssets = new Set();
      for (const testModule of testModules) {
        if (!complete(testModule)) continue;
        const spec = toPosix(relative(root, testModule.moduleId));
        drop(spec);
        optOuts.push(...(pendingOptOuts.get(spec) ?? []));
        const freezes = pending.get(spec) ?? new Map();
        for (const [file, { entry, html, facts, assets }] of freezes) {
          if (facts) {
            leftOut.set(file, facts);
            // An earlier run's page is not the one the manifest names now.
            rmSync(join(base, file), { force: true });
          } else writeIfChanged(join(base, file), readFileSync(html, 'utf8'));
          for (const [name, source] of assets) {
            copyIfChanged(source, join(base, ASSETS, name));
            usedAssets.add(name);
          }
          entries.set(file, entry);
        }
        const shotsInOrder = [...freezes.values()].sort((a, b) => a.shot - b.shot);
        for (const [test, records] of pendingOutcomes.get(spec) ?? []) {
          records.forEach((record, index) => {
            const after = shotsInOrder.find(
              (shot) => shot.entry.test === test && shot.outcomes > index,
            );
            // The widths and schemes of one shot share its test, name and outcome count; DESKTOP
            // first, and of its schemes the first taken (LIGHT unless the shot left it out).
            const linked =
              after &&
              (shotsInOrder.find(
                (shot) =>
                  shot.entry.test === test &&
                  shot.entry.name === after.entry.name &&
                  shot.outcomes === after.outcomes &&
                  shot.entry.viewport === LINKED_VIEWPORT,
              ) ??
                after);
            fired.push({ ...record, freeze: linked?.entry.file ?? null });
          });
        }
        const directory = join(base, spec);
        for (const path of filesUnder(directory)) {
          if (!freezes.has(toPosix(relative(base, path)))) rmSync(path, { force: true });
        }
        pruneEmpty(directory, base);
      }

      if (unchanged) writeUnchangedFreezes(unchanged, leftOut);
      pruneAssets(base, [...entries.keys()], usedAssets);

      const freezes = [...entries.values()].sort((a, b) => compare(a.file, b.file));
      const byRoute = {};
      for (const route of [...new Set(freezes.map((f) => f.route).filter((r) => r !== null))].sort(
        compare,
      )) {
        byRoute[route] = freezes.filter((f) => f.route === route).map((f) => f.file);
      }
      let declared = [];
      try {
        declared = declaredOutcomes({ root, routes: routesDir }).declared;
      } catch (error) {
        console.warn(`screenshot freezes: ${error.message} The manifest declares no outcomes.`);
      }
      // Stable: a test's records keep the order they were reached in.
      fired.sort((a, b) => compare(a.spec, b.spec) || compare(a.test, b.test));
      // The option as this run's payloads carried it; a run that froze nothing keeps the old one.
      const colorSchemes = runColorSchemes === undefined ? old.colorSchemes : runColorSchemes;
      const offline = runOffline === undefined ? old.offline : runOffline;
      // Stable: a spec's opt-outs keep the order it sent them in.
      optOuts.sort((a, b) => compare(a.spec, b.spec));
      const manifest = {
        routes: markForwards(routes ?? old.routes, declared),
        // Written only with the option.
        ...(colorSchemes ? { colorSchemes } : {}),
        // The same for the offline shots (ticket qits-2151).
        ...(offline ? { offline: true } : {}),
        freezes: freezes.map(
          ({
            file,
            spec,
            test,
            name,
            kind,
            viewport,
            colorScheme,
            colorSchemeReason,
            connectivity,
            route,
            records,
            triggers,
            dataMarks,
          }) => ({
            file,
            spec,
            test,
            name,
            kind: oneOf(SCREENSHOT_KINDS, kind),
            viewport: oneOf(SCREENSHOT_VIEWPORTS, viewport),
            ...(colorSchemes
              ? {
                  colorScheme: oneOf(COLOR_SCHEMES, colorScheme),
                  colorSchemeReason: reasonOf(colorSchemeReason),
                }
              : {}),
            ...(offline ? { connectivity: connectivityOf(connectivity) } : {}),
            route,
            records,
            triggers: triggers ?? [],
            // Written only when the freeze shows a mark (ticket qits-2141).
            ...(dataMarks && dataMarks.length > 0 ? { dataMarks } : {}),
          }),
        ),
        byRoute,
        ...(offline
          ? {
              offlineOptOuts: optOuts.map(({ spec, reason, network, operations }) => ({
                spec,
                reason,
                network,
                operations,
              })),
            }
          : {}),
        outcomes: {
          declared,
          fired: fired.map(({ spec, test, route, interaction, outcome, kind, freeze }) => ({
            spec,
            test,
            route,
            interaction,
            outcome,
            kind,
            freeze,
          })),
        },
      };
      writeIfChanged(manifestPath, manifestText(manifest));
      unstage();
    },
  };
}

/**
 * `manifest` (every freeze with its lists) as `manifest.json` holds it (ticket qits-5383): each
 * different list once under `shared`, no indentation, one newline at the end.
 */
export function manifestText(manifest) {
  const shared = Object.fromEntries(SHARED_LISTS.map((key) => [key, []]));
  const indexes = new Map(SHARED_LISTS.map((key) => [key, new Map()]));
  const freezes = manifest.freezes.map((freeze) => {
    const entry = { ...freeze };
    for (const key of SHARED_LISTS) {
      if (!Array.isArray(entry[key])) continue;
      const json = JSON.stringify(entry[key]);
      const known = indexes.get(key);
      if (!known.has(json)) known.set(json, shared[key].push(entry[key]) - 1);
      entry[key] = known.get(json);
    }
    return entry;
  });
  // `shared` goes right before `freezes`; every other key keeps its place.
  const entries = Object.entries(manifest).flatMap(([key, value]) =>
    key === 'freezes'
      ? [
          ['shared', shared],
          ['freezes', freezes],
        ]
      : [[key, value]],
  );
  return `${JSON.stringify(Object.fromEntries(entries))}\n`;
}

/** A parsed `manifest.json` with every freeze's lists in place and without `shared`. */
function expandManifest(manifest) {
  if (!Array.isArray(manifest?.freezes)) return manifest;
  const { shared, ...expanded } = manifest;
  expanded.freezes = manifest.freezes.map((freeze) => {
    const indexed = SHARED_LISTS.filter((key) => typeof freeze?.[key] === 'number');
    if (indexed.length === 0) return freeze;
    const entry = { ...freeze };
    for (const key of indexed) {
      const list = shared?.[key]?.[freeze[key]];
      if (!Array.isArray(list)) {
        throw new RangeError(
          `${MANIFEST}: ${freeze.file} names ${key} ${freeze[key]}, which shared.${key} does not hold.`,
        );
      }
      entry[key] = list;
    }
    return entry;
  });
  return expanded;
}

/**
 * The manifest in the freeze directory `freezesDir`, every freeze with its `records`, `triggers` and
 * `dataMarks` in place (ticket qits-5383), whether the file holds them once under `shared` or in each
 * freeze. Freezes with the same list get the same array. Throws when the file is missing or no JSON,
 * and a `RangeError` when a freeze names a list `shared` does not hold.
 */
export function readFreezeManifest(freezesDir) {
  return expandManifest(JSON.parse(readFileSync(join(freezesDir, MANIFEST), 'utf8')));
}

/**
 * What the writer keeps of the manifest in `base`; nothing when it is missing or unreadable. An
 * index `shared` does not hold is unreadable too, with a warning: the run then writes only its own.
 */
function readManifest(base) {
  try {
    const manifest = readFreezeManifest(base);
    return {
      routes: Array.isArray(manifest.routes) ? manifest.routes : [],
      colorSchemes: schemesOf(manifest.colorSchemes),
      offline: manifest.offline === true,
      freezes: Array.isArray(manifest.freezes) ? manifest.freezes : [],
      fired: Array.isArray(manifest.outcomes?.fired) ? manifest.outcomes.fired : [],
      optOuts: (Array.isArray(manifest.offlineOptOuts) ? manifest.offlineOptOuts : [])
        .map((optOut) => optOutOf(optOut?.spec, optOut))
        .filter((optOut) => optOut !== null && typeof optOut.spec === 'string'),
    };
  } catch (error) {
    if (error instanceof RangeError) {
      console.warn(
        `screenshot freezes: ${error.message} The old manifest is not read: only what this run ` +
          'froze is listed. Restore the file, or run every browser test.',
      );
    }
    return { routes: [], colorSchemes: null, offline: false, freezes: [], fired: [], optOuts: [] };
  }
}

function writeIfChanged(path, content) {
  try {
    if (readFileSync(path, 'utf8') === content) return;
  } catch {
    // not there yet
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function copyIfChanged(source, target) {
  try {
    if (readFileSync(source).equals(readFileSync(target))) return;
  } catch {
    // not there yet
  }
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
}

function filesUnder(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Removes `directory` and its parents up to (not including) `stop` while they are empty. */
function pruneEmpty(directory, stop) {
  for (const path of directoriesUnder(directory)) {
    try {
      rmdirSync(path);
    } catch {
      // not empty
    }
  }
  for (let at = directory; at.startsWith(stop) && at !== stop; at = dirname(at)) {
    try {
      rmdirSync(at);
    } catch {
      return;
    }
  }
}

function directoriesUnder(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort((a, b) => b.length - a.length);
}

/** Deletes the copied assets no freeze refers to any more. `inUse`: those this run copied. */
function pruneAssets(base, files, inUse) {
  const used = new Set(inUse);
  for (const file of files) {
    let html;
    try {
      html = readFileSync(join(base, file), 'utf8');
    } catch {
      continue;
    }
    for (const [, name] of html.matchAll(/(?:\.\.\/)*assets\/([^"'\s),?#/]+)/g)) used.add(name);
  }
  const directory = join(base, ASSETS);
  for (const path of filesUnder(directory)) {
    if (!used.has(basename(path))) rmSync(path, { force: true });
  }
  pruneEmpty(directory, base);
}
