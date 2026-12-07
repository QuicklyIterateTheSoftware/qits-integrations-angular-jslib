/**
 * Finds reference screenshots that no screenshot test uses any more. Vitest writes references, but
 * never deletes one, so a deleted spec or a renamed screenshot leaves its image behind.
 *
 * A reference is `<dir>/<screenshotDirectory>/<spec file name>/<name>-<browser>-<platform>.png`
 * (Vitest's default layout). Its owner is the spec `<dir>/<spec file name>`. It is an orphan when:
 *
 * - `spec-gone`: the owner does not exist. This needs no test run.
 * - `no-spec`: it lies directly in the screenshot directory, so no spec owns it.
 * - `unused`: the record of a browser run says the owner ran completely (every test passed), its
 *   file has not changed since, and it did not ask for this reference.
 * - `unschemed` (ticket qits-2107): the record says every test of the owner that did not pass
 *   skipped itself (`skipped` in the record), its file has not changed since, the run did not ask
 *   for this reference, and the run took its shots in colour schemes (the record's `colorSchemes`)
 *   while this reference's name ends in none of them (`-<scheme>-<browser>-<platform>.png`). With
 *   `freezeScreenshots({ colorSchemes })` every shot, a skipped test's too, ends in a scheme, so a
 *   reference without one is dead whoever owned it.
 *
 * A reference whose owner exists but has no such record is not judged: its spec is `unchecked`.
 * So is every other reference the run did not ask for in a spec with self-skipped tests: one of
 * those tests may own it.
 *
 * With `refs` (ticket qits-3418) a reference may also exist only as its hash: the file
 * `<refs>/<path of the reference>.ref`, written by `qits artifacts baselines push` for a repository
 * that keeps its baselines out of git. Such a reference is judged like a file, by the same rules, so
 * a run that rendered without downloading the baselines first still finds the orphans; pruning one
 * deletes both its file (when there is one) and its `.ref`.
 */
import { existsSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { DEFAULT_SCREENSHOT_DIRECTORY, fileHash, readRecord } from './record.mjs';

/** Directories never searched: dependencies, build output, and dot-directories (`.git`, …). */
const SKIP = new Set(['node_modules', 'dist', 'tmp', 'out-tsc', 'coverage']);

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a reference's file name ends `-<scheme>-<browser>-<platform>.png` for one of `schemes`,
 * browser and platform each one segment without a hyphen.
 */
function hasScheme(path, schemes) {
  const pattern = new RegExp(
    `-(?:${schemes.map((scheme) => escapeRegExp(String(scheme))).join('|')})-[^-/]+-[^-/]+\\.png$`,
  );
  return pattern.test(basename(path));
}

/** Every file under `dir`, relative to it, with `/` separators. */
function filesUnder(dir, prefix = '') {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...filesUnder(join(dir, entry.name), path));
    else files.push(path);
  }
  return files;
}

/** Every screenshot directory under `root`, relative to it. */
function screenshotDirectories(root, name, prefix = '') {
  const found = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.name === name) found.push(path);
    else found.push(...screenshotDirectories(root, name, path));
  }
  return found;
}

/** The suffix of a reference's hash file under the `refs` directory (ticket qits-3418). */
export const REF_SUFFIX = '.ref';

/**
 * The screenshot files and their hash files, per screenshot directory (relative to `root`): the
 * files on disk, plus with `refs` every `<refs>/<directory>/…/<file>.ref` as `<file>`.
 */
function referencesByDirectory(root, name, refs) {
  const byDirectory = new Map();
  const add = (directory, files) => {
    const known = byDirectory.get(directory) ?? new Set();
    for (const file of files) known.add(file);
    byDirectory.set(directory, known);
  };
  for (const directory of screenshotDirectories(root, name)) {
    add(directory, filesUnder(join(root, directory)));
  }
  const refsRoot = refs ? join(root, refs) : null;
  if (refsRoot && existsSync(refsRoot)) {
    for (const directory of screenshotDirectories(refsRoot, name)) {
      add(
        directory,
        filesUnder(join(refsRoot, directory))
          .filter((file) => file.endsWith(REF_SUFFIX))
          .map((file) => file.slice(0, -REF_SUFFIX.length)),
      );
    }
  }
  return byDirectory;
}

/**
 * @param {{ root: string, record: string, refs?: string }} options `record`: the record's path,
 *   absolute or relative to `root`. `refs`: the directory, relative to `root`, that holds a
 *   `<path>.ref` per reference kept out of git (ticket qits-3418); those count as references too.
 * @returns {{
 *   orphans: {
 *     path: string,
 *     directory: string,
 *     spec: string | null,
 *     reason: 'spec-gone' | 'no-spec' | 'unused' | 'unschemed',
 *   }[],
 *   unchecked: { spec: string, why: string }[],
 *   recordProblem: string | null,
 * }}
 */
export function findOrphans({ root, record: recordPath, refs }) {
  const { record, problem } = readRecord(
    isAbsolute(recordPath) ? recordPath : join(root, recordPath),
  );
  const directoryName = record?.screenshotDirectory ?? DEFAULT_SCREENSHOT_DIRECTORY;
  const orphans = [];
  const unchecked = [];

  const byDirectory = referencesByDirectory(root, directoryName, refs);
  for (const directory of [...byDirectory.keys()].sort()) {
    const parent = directory.slice(0, -directoryName.length).replace(/\/$/, '');
    const byOwner = new Map();
    for (const file of [...byDirectory.get(directory)].sort()) {
      const path = `${directory}/${file}`;
      const slash = file.indexOf('/');
      if (slash < 0) {
        orphans.push({ path, directory, spec: null, reason: 'no-spec' });
        continue;
      }
      const spec = (parent ? `${parent}/` : '') + file.slice(0, slash);
      if (!byOwner.has(spec)) byOwner.set(spec, []);
      byOwner.get(spec).push(path);
    }

    for (const [spec, paths] of byOwner) {
      if (!existsSync(join(root, spec))) {
        for (const path of paths) orphans.push({ path, directory, spec, reason: 'spec-gone' });
        continue;
      }
      const entry = record?.specs?.[spec];
      // Every test that did not pass skipped itself: those tests may own references the run did
      // not ask for (ticket qits-2107).
      const skipped =
        entry && !entry.complete && Number.isInteger(entry.skipped) && entry.skipped > 0
          ? entry.skipped
          : 0;
      const why = !record
        ? problem
        : !entry
          ? 'the recorded browser run did not run it'
          : !entry.complete && !skipped
            ? 'not every test in it passed in the recorded browser run'
            : entry.sha256 !== fileHash(join(root, spec))
              ? 'it changed since the recorded browser run'
              : null;
      if (why) {
        unchecked.push({ spec, why });
        continue;
      }
      const used = new Set(entry.references);
      const unused = paths.filter((path) => !used.has(path));
      if (!skipped) {
        for (const path of unused) orphans.push({ path, directory, spec, reason: 'unused' });
        continue;
      }
      const schemes =
        Array.isArray(record.colorSchemes) && record.colorSchemes.length > 0
          ? record.colorSchemes
          : null;
      let unjudged = 0;
      for (const path of unused) {
        if (schemes && !hasScheme(path, schemes)) {
          orphans.push({ path, directory, spec, reason: 'unschemed' });
        } else unjudged++;
      }
      if (unjudged > 0) {
        unchecked.push({
          spec,
          why: `${skipped} skipped test(s) may own ${unjudged} reference(s)`,
        });
      }
    }
  }
  return { orphans, unchecked, recordProblem: record ? null : problem };
}

/**
 * Deletes the orphans, then every directory between an orphan and its screenshot directory (that
 * one too) which is left empty. With `refs` (ticket qits-3418) it deletes each orphan's
 * `<refs>/<path>.ref` too, and the directories that leaves empty there.
 */
export function pruneOrphans(root, orphans, { refs } = {}) {
  const roots = refs ? [root, join(root, refs)] : [root];
  const directories = new Set();
  for (const { path, directory } of orphans) {
    rmSync(join(root, path), { force: true });
    if (refs) rmSync(join(root, refs, path + REF_SUFFIX), { force: true });
    for (
      let dir = path.slice(0, path.lastIndexOf('/'));
      ;
      dir = dir.slice(0, dir.lastIndexOf('/'))
    ) {
      directories.add(dir);
      if (dir === directory || !dir.includes('/')) break;
    }
  }
  // Deepest first, so a parent is empty by the time it is tried.
  for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
    for (const at of roots) {
      const path = join(at, directory);
      if (existsSync(path) && readdirSync(path).length === 0) rmdirSync(path);
    }
  }
}
