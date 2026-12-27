/**
 * `qits-angular screenshots --check | --prune`: finds the reference screenshots that no screenshot
 * test uses (see `orphans.mjs`).
 *
 * - `--check` lists them and exits 1. In an update run (`UPDATE_SNAPSHOT` set, as Vitest reads it)
 *   it only lists them: that run's job prunes them next.
 * - `--prune` deletes them. Only the platform's screenshot baselines job runs it.
 * - `--refs <dir>` (ticket qits-3418): references kept out of git as `<dir>/<path>.ref` count too,
 *   so the job finds and deletes orphans without downloading the baselines first.
 *
 * `--check` also holds the app's `outcomes()` declarations against the freeze manifest (ticket
 * qits-2003, `outcomes.mjs`), and every checked route against the declared exits (ticket qits-2049):
 * a route no exit leads to, and that is not itself declared an entry point
 * (`data: QITS_ENTRY` / `data: { qitsEntry: true }`, `manifest.routes[].entry`), is named too. Those
 * gaps are report-only unless `--enforce-outcomes` is given, so an app adopts the check page by
 * page; an update run only lists them, as it does the orphans. A trigger is judged per route too
 * (ticket qits-2225): each page route whose frozen HTML renders a layout's or app-wide trigger must
 * list it in the `triggers` of one of its own freezes; a freeze elsewhere in the scope is not enough.
 *
 * With a manifest that records `colorSchemes` (ticket qits-2083, `freezeScreenshots({ colorSchemes
 * })`), `--check` also fails on every page or layout shot missing one of them that it did not opt
 * out of (`colorSchemeGaps()` in `freezes.mjs`). That is not an outcome gap: it fails without
 * `--enforce-outcomes`, and only an update run lists it instead.
 *
 * With a manifest that records `"offline": true` (ticket qits-2151, `freezeScreenshots({ offline:
 * true })`), `--check` fails the same way on each route missing an offline shot of its `cache`
 * resources, or a pending or conflict shot of a `queue` mutation, that no spec on it opted out of
 * (`offlineGaps()` in `freezes.mjs`).
 *
 * `--check` also names every fold, tab and toggle no screenshot shows open or selected (ticket
 * qits-4746, `states.mjs`): report-only unless `--enforce-states` is given.
 *
 * The checks share one reading of the manifest (ticket qits-5383, `readFreezeManifest()`). One that
 * is missing or unreadable is none; a freeze naming a list the file does not hold is said on stderr.
 */
import { resolve } from 'node:path';
import { DEFAULT_RECORD, readUnchangedFreezes, unchangedFreezesPath } from './record.mjs';
import { findOrphans, pruneOrphans } from './orphans.mjs';
import {
  DEFAULT_FREEZE_DIRECTORY,
  MANIFEST,
  colorSchemeGaps,
  offlineGaps,
  readFreezeManifest,
} from './freezes.mjs';
import { checkedRoutes, DEFAULT_ROUTES, declaredOutcomes, outcomeGaps } from './outcomes.mjs';
import { stateGaps } from './states.mjs';

export const USAGE = `Usage: qits-angular screenshots --check | --prune [options]

Finds reference screenshots (__screenshots__/) that no screenshot test uses.
A reference whose spec file is gone is found without a test run. A reference
whose spec exists is judged by the record of the last browser run, written by
screenshotReferences() from @qits/angular/screenshots: only a spec in which
every test ran and passed, and that has not changed since, is judged. In an
unchanged spec whose other tests skipped themselves, a reference the run did
not ask for is judged only when the run took its shots in colour schemes
(freezeScreenshots({ colorSchemes })): one whose name ends in none of them is
an orphan; the rest may belong to the skipped tests and are not judged.

--check also reads the outcomes() declarations from the source and the
freeze manifest, and names each declared outcome no browser test reaches,
each stay no screenshot follows, each outcome whose trigger no screenshot
shows, each page route that renders a layout's or app-wide trigger (its
frozen HTML holds the mark) none of its own screenshots shows, each
outcomes() call it cannot read, and each route (manifest.routes,
a page or layout with no children, no redirectTo, path other than '**') that
no declared exit leads to and that is not itself declared an entry point
(route data: QITS_ENTRY). These gaps are report-only unless --enforce-outcomes
is given.

When the manifest records colorSchemes (freezeScreenshots({ colorSchemes })),
--check also fails on each page or layout shot (spec, test, name, viewport)
missing one of those schemes, unless it opted out with its own colorSchemes
and a reason.

When the manifest records offline (freezeScreenshots({ offline: true })),
--check also fails on each route whose shots show an offline: 'cache'
resource but none of which was taken offline, and on each offline: 'queue'
mutation on a route with no shot of its write pending in the outbox, or none
of it refused as a conflict, unless a spec on that route opted out with
offlineShotsNotTaken({ reason, network?, operations? }).

--check also reads the frozen HTML and names each control (aria-expanded,
aria-selected, aria-pressed, <details>) that no screenshot shows open or
selected: a page's own controls in that route's screenshots, a layout's in any.
data-qits-state="<name>" on a control names it. Report-only unless
--enforce-states is given.

  --check              List the orphans; exit 1 if there are any.
  --prune              Delete the orphans (the screenshot baselines job does this).
  --root <dir>         The project root (default: the current directory).
  --record <file>      The record (default: ${DEFAULT_RECORD}).
  --refs <dir>         The directory holding a <path>.ref per reference kept
                       out of git (qits artifacts baselines push), such as
                       .baselines. Each counts as a reference even when its
                       file is not there, and --prune deletes an orphan's
                       .ref with its file.
  --freezes <dir>      The freeze directory holding manifest.json
                       (default: ${DEFAULT_FREEZE_DIRECTORY}).
  --routes <dir>       The routes directory the outcomes are scoped by
                       (default: ${DEFAULT_ROUTES}).
  --enforce-outcomes   Exit 1 on an outcome gap too.
  --enforce-states     Exit 1 on a control never shown open too.
  --verbose            Also list the specs that were not judged, and why.
`;

const REASON = {
  'spec-gone': (orphan) => `its spec ${orphan.spec} is gone`,
  'no-spec': () => 'it is in no spec directory',
  unused: (orphan) => `${orphan.spec} takes no screenshot with this name`,
  unschemed: (orphan) =>
    `${orphan.spec} takes every screenshot in a colour scheme, and this name ends in none`,
};

/** An update run, as Vitest sees it: `UPDATE_SNAPSHOT` set to anything but `none`. */
const isUpdateRun = (env) => !!env.UPDATE_SNAPSHOT && env.UPDATE_SNAPSHOT !== 'none';

/**
 * Runs the command. `args` are the arguments after `screenshots`. Returns the exit code.
 *
 * @param {string[]} args
 * @param {{ cwd?: string, env?: Record<string, string | undefined>,
 *   out?: (line: string) => void, err?: (line: string) => void }} [io]
 */
export function screenshots(args, io = {}) {
  const out = io.out ?? ((line) => console.log(line));
  const err = io.err ?? ((line) => console.error(line));
  const env = io.env ?? process.env;
  let mode;
  let root = io.cwd ?? process.cwd();
  let record = DEFAULT_RECORD;
  let refs;
  let freezes = DEFAULT_FREEZE_DIRECTORY;
  let routes = DEFAULT_ROUTES;
  let enforceOutcomes = false;
  let enforceStates = false;
  let verbose = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--check' || arg === '--prune') {
      if (mode && mode !== arg) {
        err('qits-angular screenshots: give --check or --prune, not both');
        return 2;
      }
      mode = arg;
    } else if (arg === '--root' && i + 1 < args.length) root = resolve(root, args[++i]);
    else if (arg === '--record' && i + 1 < args.length) record = args[++i];
    else if (arg === '--refs' && i + 1 < args.length) refs = args[++i];
    else if (arg === '--freezes' && i + 1 < args.length) freezes = args[++i];
    else if (arg === '--routes' && i + 1 < args.length) routes = args[++i];
    else if (arg === '--enforce-outcomes') enforceOutcomes = true;
    else if (arg === '--enforce-states') enforceStates = true;
    else if (arg === '--verbose') verbose = true;
    else if (arg === '--help' || arg === '-h') {
      out(USAGE);
      return 0;
    } else {
      err(`qits-angular screenshots: unknown argument ${arg}\n\n${USAGE}`);
      return 2;
    }
  }
  if (!mode) {
    err(USAGE);
    return 2;
  }

  const orphanCode = checkOrphans({ mode, root, record, refs, verbose, env, out, err });
  if (mode === '--prune') return orphanCode;
  const freezesDir = resolve(root, freezes);
  const manifest = readManifest(freezesDir, err);
  // What the run read in the pages it left out (ticket qits-5506).
  const unchanged = readUnchangedFreezes(unchangedFreezesPath(resolve(root, record)));
  const outcomeCode = checkOutcomes({
    root,
    freezes,
    manifest,
    routes,
    unchanged,
    enforceOutcomes,
    env,
    out,
    err,
  });
  const schemeCode = checkColorSchemes({ manifest, env, out, err });
  const offlineCode = checkOffline({ manifest, env, out, err });
  const stateCode = checkStates({
    manifest,
    freezesDir,
    routes,
    unchanged,
    enforceStates,
    env,
    out,
    err,
  });
  return Math.max(orphanCode, outcomeCode, schemeCode, offlineCode, stateCode);
}

/**
 * The freeze manifest every check reads, or `undefined` when it is missing or unreadable. One that
 * names a list it does not hold (ticket qits-5383) is unreadable too, and is said on stderr.
 */
function readManifest(freezesDir, err) {
  try {
    return readFreezeManifest(freezesDir);
  } catch (error) {
    if (error instanceof RangeError) {
      err(
        `qits-angular screenshots: ${error.message} The checks go on as without a manifest: ` +
          'restore the file, or run every browser test.',
      );
    }
    return undefined;
  }
}

/**
 * The controls no screenshot shows open or selected (ticket qits-4746), on stderr; nothing at all
 * without a manifest. Exit 1 only with `--enforce-states`, and never in an update run.
 */
function checkStates({ manifest, freezesDir, routes, unchanged, enforceStates, env, out, err }) {
  if (manifest === undefined) return 0;
  const gaps = stateGaps({ manifest, freezesDir, routes, unchanged });
  if (gaps.length === 0) {
    out('qits-angular screenshots: every fold, tab and toggle is shown open or selected.');
    return 0;
  }
  const lines = gaps.map((gap) => `  ${gap}`);
  const heading = `qits-angular screenshots: ${gaps.length} state(s) no screenshot shows`;
  if (isUpdateRun(env)) {
    out(
      [
        `${heading}:`,
        ...lines,
        'This is an update run (UPDATE_SNAPSHOT): the gaps are listed only.',
      ].join('\n'),
    );
    return 0;
  }
  const mode = enforceStates ? '' : ', report-only (they fail the check with --enforce-states)';
  err([`${heading}${mode}:`, ...lines].join('\n'));
  return enforceStates ? 1 : 0;
}

/**
 * The routes missing an offline, pending or conflict shot (ticket qits-2151), on stderr with exit 1;
 * nothing at all for a manifest without `"offline": true` (or none). An update run only lists them,
 * as it does the colour-scheme gaps.
 */
function checkOffline({ manifest, env, out, err }) {
  if (manifest?.offline !== true) return 0;
  const gaps = offlineGaps(manifest);
  if (gaps.length === 0) {
    out(
      'qits-angular screenshots: every route with offline resources has its offline, pending and ' +
        'conflict shots, or says why not.',
    );
    return 0;
  }
  const report = [
    `qits-angular screenshots: ${gaps.length} offline shot(s) missing:`,
    ...gaps.map((gap) => `  ${gap}`),
  ];
  if (isUpdateRun(env)) {
    out(
      [...report, 'This is an update run (UPDATE_SNAPSHOT): the gaps are listed only.'].join('\n'),
    );
    return 0;
  }
  err(
    [
      ...report,
      "Take them in the route's page spec: goOffline() and seedOfflineStore() for the offline shot,",
      "the page's own mutation after goOffline() for the pending one, goOnline() and conflictAnswer()",
      "for the conflict; or say why the spec takes none: offlineShotsNotTaken({ reason: '…' }).",
    ].join('\n'),
  );
  return 1;
}

/**
 * The page and layout shots missing a colour scheme the manifest records (ticket qits-2083), on
 * stderr with exit 1; nothing at all for a manifest without `colorSchemes` (or none). An update run
 * only lists them: its job writes the freezes that close them.
 */
function checkColorSchemes({ manifest, env, out, err }) {
  if (!Array.isArray(manifest?.colorSchemes)) return 0;
  const gaps = colorSchemeGaps(manifest);
  if (gaps.length === 0) {
    out(
      'qits-angular screenshots: every page and layout shot is taken in each colour scheme ' +
        `(${manifest.colorSchemes.join(', ')}) or says why not.`,
    );
    return 0;
  }
  const report = [
    `qits-angular screenshots: ${gaps.length} page or layout shot(s) miss a colour scheme:`,
    ...gaps.map((gap) => `  ${gap}`),
  ];
  if (isUpdateRun(env)) {
    out(
      [...report, 'This is an update run (UPDATE_SNAPSHOT): the gaps are listed only.'].join('\n'),
    );
    return 0;
  }
  err(
    [
      ...report,
      'Run the spec with freezeScreenshots({ colorSchemes }) so each shot is frozen in every',
      "scheme, or leave a scheme out on the shot with { colorSchemes: ['LIGHT'], reason: '…' }.",
    ].join('\n'),
  );
  return 1;
}

function checkOrphans({ mode, root, record, refs, verbose, env, out, err }) {
  const { orphans, unchecked, recordProblem } = findOrphans({ root, record, refs });

  if (recordProblem) {
    out(
      `qits-angular screenshots: ${recordProblem}, so only references of deleted specs are checked.`,
    );
  } else if (unchecked.length > 0) {
    out(
      `qits-angular screenshots: ${unchecked.length} spec(s) not judged by screenshot name` +
        (verbose ? ':' : ' (--verbose lists them).'),
    );
  }
  if (verbose) for (const { spec, why } of unchecked) out(`  ${spec}: ${why}`);

  if (orphans.length === 0) {
    out('qits-angular screenshots: every reference screenshot belongs to a screenshot test.');
    return 0;
  }

  if (mode === '--prune') {
    pruneOrphans(root, orphans, { refs });
    out(`qits-angular screenshots: deleted ${orphans.length} reference(s) no test uses:`);
    for (const orphan of orphans) out(`  ${orphan.path} (${REASON[orphan.reason](orphan)})`);
    return 0;
  }

  const report = [
    `qits-angular screenshots: ${orphans.length} reference screenshot(s) belong to no screenshot test:`,
    ...orphans.map((orphan) => `  ${orphan.path}\n    ${REASON[orphan.reason](orphan)}`),
  ];
  if (isUpdateRun(env)) {
    out(
      [...report, 'This is an update run (UPDATE_SNAPSHOT): its job deletes them (--prune).'].join(
        '\n',
      ),
    );
    return 0;
  }
  err(
    [
      ...report,
      'Do not delete them by hand: only the platform writes __screenshots__/. Run the screenshot',
      'baselines job for your release request; its commit deletes them:',
      '  qits maintenance --project <project> --repository <repository> screenshot-baselines --request <id>',
    ].join('\n'),
  );
  return 1;
}

/**
 * The outcome gaps (`outcomes.mjs`), on stderr; nothing at all for an app that declares no
 * outcome. Exit 1 only with `--enforce-outcomes`, and never in an update run.
 */
function checkOutcomes({
  root,
  freezes,
  manifest,
  routes,
  unchanged,
  enforceOutcomes,
  env,
  out,
  err,
}) {
  let gaps;
  let declared;
  try {
    const read = declaredOutcomes({ root, routes });
    declared = read.declared;
    if (read.declared.length === 0 && read.unreadable.length === 0) return 0;
    gaps = outcomeGaps({ ...read, manifest, freezesDir: resolve(root, freezes), unchanged });
    if (manifest === undefined && read.declared.length > 0) {
      gaps.unshift(
        `no freeze manifest at ${freezes}/${MANIFEST}: run the browser tests with ` +
          'screenshotReferences({ freezes: true }) and recordOutcomes().',
      );
    }
  } catch (error) {
    gaps = [error.message];
    declared = [];
  }

  if (gaps.length === 0) {
    out(
      `qits-angular screenshots: every declared outcome (${declared.length}) is reached by a test ` +
        `and its trigger is shown, and every route (${checkedRoutes(manifest).length}) is led to ` +
        'or an entry point.',
    );
    return 0;
  }
  const lines = gaps.map((gap) => `  ${gap}`);
  if (isUpdateRun(env)) {
    out(
      [
        `qits-angular screenshots: ${gaps.length} outcome gap(s):`,
        ...lines,
        'This is an update run (UPDATE_SNAPSHOT): the gaps are listed only.',
      ].join('\n'),
    );
    return 0;
  }
  if (!enforceOutcomes) {
    err(
      [
        `qits-angular screenshots: ${gaps.length} outcome gap(s), report-only (they fail the check ` +
          'with --enforce-outcomes):',
        ...lines,
      ].join('\n'),
    );
    return 0;
  }
  err([`qits-angular screenshots: ${gaps.length} outcome gap(s):`, ...lines].join('\n'));
  return 1;
}
