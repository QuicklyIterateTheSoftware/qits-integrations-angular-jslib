/**
 * The record of a browser run: which reference screenshots each spec file asked for. The Vitest
 * plugin writes it, `qits-angular screenshots` reads it. Paths are relative to the project root,
 * with `/` as the separator.
 *
 *   {
 *     "version": 1,
 *     "screenshotDirectory": "__screenshots__",
 *     "colorSchemes": ["light", "dark"], // optional, see below
 *     "specs": {
 *       "src/app/x/x.browser.spec.ts": {
 *         "sha256": "<hash of the spec file when the run ended>",
 *         "complete": true,            // every test in the file ran and passed
 *         "references": ["src/app/x/__screenshots__/x.browser.spec.ts/a-chromium-linux.png"]
 *       },
 *       "src/app/y/y.browser.spec.ts": {
 *         "sha256": "<hash>",
 *         "complete": false,
 *         "skipped": 2,                // optional, see below
 *         "references": ["src/app/y/__screenshots__/y.browser.spec.ts/b-light-chromium-linux.png"]
 *       }
 *     }
 *   }
 *
 * Both optional fields came with ticket qits-2107; a record without them reads as before.
 *
 * - `skipped`, on a spec that is not `complete` but in which nothing failed, the run narrowed no
 *   test, and every test that did not pass skipped itself (`it.skip`, `it.todo`, a false
 *   `skipIf`/`runIf`, `ctx.skip()`; `completeForFreezes` in `plugin.mjs`): how many tests skipped.
 *   Absent on every other spec.
 * - `colorSchemes`: the colour schemes, lower case, the run's `freezeScreenshots({ colorSchemes })`
 *   payloads carried, `null` when they carried none. Absent when the run sent no freeze payload or
 *   the plugin has no `freezes` option. With schemes, every reference a run takes ends
 *   `-<scheme>-<browser>-<platform>.png`.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

export const RECORD_VERSION = 1;

/** Where the plugin writes the record and the CLI reads it, relative to the project root. */
export const DEFAULT_RECORD = 'node_modules/.cache/@qits/angular/screenshot-references.json';

export const DEFAULT_SCREENSHOT_DIRECTORY = '__screenshots__';

export const toPosix = (path) => path.split(sep).join('/');

/** The sha256 of a file, or `null` when it cannot be read. */
export function fileHash(path) {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

/**
 * Reads a record. Returns `{ record }`, or `{ problem }` when the file is missing, is not JSON or
 * has another version.
 */
export function readRecord(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return { problem: 'no recorded browser run' };
  }
  try {
    const record = JSON.parse(text);
    if (record?.version !== RECORD_VERSION || typeof record.specs !== 'object') {
      return { problem: `the record ${path} has another version; run the browser tests again` };
    }
    return { record };
  } catch {
    return { problem: `the record ${path} is not JSON; run the browser tests again` };
  }
}

/**
 * Set to `true` by the platform's screenshot-baselines job (ticket qits-5506): a run then leaves out
 * every file whose bytes the repository's `.ref` already names, because the store holds them.
 */
export const CHANGED_ONLY_ENV = 'QITS_BASELINES_CHANGED_ONLY';

/** The suffix of a reference's hash file under the `refs` directory (ticket qits-3418). */
export const REF_SUFFIX = '.ref';

/** A `.ref` file's content, `sha256:<hex> <bytes>`, or `null` when it is not one. */
export function readRef(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  const match = /^sha256:([0-9a-f]{64}) (\d+)\s*$/.exec(text);
  return match ? { sha256: match[1], size: Number(match[2]) } : null;
}

/** Whether `bytes` are the ones `ref` names. */
export function isRefOf(ref, bytes) {
  return (
    ref !== null &&
    bytes?.length === ref.size &&
    createHash('sha256').update(bytes).digest('hex') === ref.sha256
  );
}

/**
 * What `--check` reads in the frozen pages a run left out ({@link CHANGED_ONLY_ENV}), beside the
 * record: `{ "version": 1, "freezes": { "<file>": { "marks": [...], "controls": [...] } } }`.
 */
const UNCHANGED_FILE = 'unchanged-freezes.json';
const UNCHANGED_VERSION = 1;

/** The path of that file, beside the record at `record`. */
export function unchangedFreezesPath(record) {
  return join(dirname(record), UNCHANGED_FILE);
}

/** file → `{ marks, controls }`; empty when there is no readable file of this version. */
export function readUnchangedFreezes(path) {
  try {
    const { version, freezes } = JSON.parse(readFileSync(path, 'utf8'));
    return version === UNCHANGED_VERSION ? new Map(Object.entries(freezes)) : new Map();
  } catch {
    return new Map();
  }
}

/** Writes that file, or removes an earlier run's when this one left no page out. */
export function writeUnchangedFreezes(path, freezes) {
  if (freezes.size === 0) {
    rmSync(path, { force: true });
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({ version: UNCHANGED_VERSION, freezes: Object.fromEntries(freezes) }),
  );
}
