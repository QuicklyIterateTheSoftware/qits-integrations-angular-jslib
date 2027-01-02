// Guards the thing that actually ships: dist/qits-integrations-angular/package.json, the manifest
// ng-packagr generates from projects/qits-integrations-angular/package.json and that `npm publish`
// uploads verbatim. The root manifest is the workspace harness — it is not the package and must
// never become publishable again.
//
// Run after `pnpm build`; the CI pipeline builds before it publishes, so every failure here is a
// failure before anything reaches the registry.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const DIST = 'dist/qits-integrations-angular';
const SOURCE = 'projects/qits-integrations-angular/package.json';

const root = JSON.parse(readFileSync('package.json', 'utf8'));
const source = JSON.parse(readFileSync(SOURCE, 'utf8'));
const dist = JSON.parse(readFileSync(join(DIST, 'package.json'), 'utf8'));

let failed = false;
const fail = (message) => {
  console.error(message);
  failed = true;
};

// The root is the harness. `private: true` here is what stops a stray publish from the checkout
// root shipping the workspace instead of the library.
if (root.private !== true) {
  fail('the workspace root must keep "private": true — it is the harness, not the package');
}
for (const field of ['files', 'exports']) {
  if (root[field]) {
    fail(
      `the workspace root declares "${field}" — that is the retired git-install shape; the published manifest is ${DIST}/package.json`,
    );
  }
}

// projects/…/package.json is the single source of truth for identity; ng-packagr copies it through.
if (dist.name !== source.name) {
  fail(`name drift: ${SOURCE} says ${source.name}, ${DIST} says ${dist.name}`);
}
if (dist.version !== source.version) {
  fail(`version drift: ${SOURCE} says ${source.version}, ${DIST} says ${dist.version}`);
}

// A private manifest is one npm refuses to publish, so the publish step would fail at the very end
// of a long green pipeline. Fail here instead, and fix it in SOURCE — never by editing dist/.
if (dist.private) {
  fail(
    `${DIST}/package.json carries "private": true — npm publish refuses it; remove it from ${SOURCE}`,
  );
}
for (const field of ['description', 'license']) {
  if (!dist[field]) {
    fail(`${DIST}/package.json has no "${field}" — add it to ${SOURCE}`);
  }
}

// The entry points a consumer resolves have to be in the tarball, not just in the manifest.
const entry = dist.exports?.['.'] ?? {};
for (const key of ['types', 'default']) {
  const target = entry[key];
  if (!target) {
    fail(`${DIST}/package.json exports["."].${key} is missing`);
  } else if (!existsSync(join(DIST, target))) {
    fail(`${DIST}/package.json exports["."].${key} points at ${target}, which is not in ${DIST}`);
  }
}

// The ng-packagr secondary entries: each one's export is generated from its ng-package.json, so a
// missing one means the entry was not built at all. `./pwa` (ticket qits-2152) is the one that
// imports `@angular/service-worker`, which the main entry must never do — the app provides it.
for (const subpath of ['./testing', './testing/browser', './pwa', './terminal']) {
  if (!dist.exports?.[subpath]) fail(`${DIST}/package.json exports["${subpath}"] is missing`);
}

// Helper: collect all files reachable via static ES imports starting from `entryFile`.
const collectStaticClosure = (entryFile) => {
  const files = new Set();
  const visit = (file) => {
    if (files.has(file) || !existsSync(file)) return;
    files.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:\bfrom|\bimport)\s*['"](\.\/[^'"]+\.mjs)['"]/g)) {
      visit(join(dirname(file), m[1]));
    }
  };
  visit(entryFile);
  return files;
};

// qits-6201: `@qits/angular/terminal` must stay acyclic with zero static imports from `@qits/angular`.
const terminalBundle = dist.exports?.['./terminal']?.default;
if (terminalBundle && existsSync(join(DIST, terminalBundle))) {
  const terminalFiles = collectStaticClosure(join(DIST, terminalBundle));
  for (const file of terminalFiles) {
    const text = readFileSync(file, 'utf8');
    if (/(?:\bfrom|\bimport)\s*['"]@qits\/angular(?:\/[^'"]*)?['"]/.test(text)) {
      fail(
        `${file} statically imports @qits/angular — ./terminal must have zero runtime imports from @qits/angular (qits-6201)`,
      );
    }
  }
}
const mainBundle = dist.exports?.['.']?.default;
if (mainBundle && existsSync(join(DIST, mainBundle))) {
  const mainBundlePath = join(DIST, mainBundle);
  const mainText = readFileSync(mainBundlePath, 'utf8');
  if (mainText.includes('@angular/service-worker')) {
    fail(
      `${mainBundle} imports @angular/service-worker — only the ./pwa entry may; the app provides it`,
    );
  }

  // qits-6144: enforce FESM chunk separation so the eager main entry (and every chunk it
  // statically imports) never pulls in the Voice Live runtime, Agents popover, or capture dock.
  const eagerFiles = new Set();
  const dynamicChunks = new Set();
  const visitEager = (file) => {
    if (eagerFiles.has(file) || !existsSync(file)) return;
    eagerFiles.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bfrom\s*['"](\.\/[^'"]+\.mjs)['"]/g)) {
      visitEager(join(dirname(file), m[1]));
    }
    for (const m of text.matchAll(/\bimport\s*\(\s*['"](\.\/qits-angular-[^'"]+\.mjs)['"]\s*\)/g)) {
      dynamicChunks.add(join(dirname(file), m[1]));
    }
  };
  visitEager(mainBundlePath);

  // Also follow nested dynamic imports (e.g. capture-button -> agents-voice-popover) to verify
  // every expected lazy chunk exists in fesm2022/.
  const visitedDynamic = new Set();
  const visitDynamic = (file) => {
    if (visitedDynamic.has(file) || !existsSync(file)) return;
    visitedDynamic.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bimport\s*\(\s*['"](\.\/qits-angular-[^'"]+\.mjs)['"]\s*\)/g)) {
      const target = join(dirname(file), m[1]);
      dynamicChunks.add(target);
      visitDynamic(target);
    }
  };
  for (const chunk of [...dynamicChunks]) {
    visitDynamic(chunk);
  }

  const forbiddenInEager = [
    'QitsMicPcm16kProcessor',
    'MIC_WORKLET_PROCESSOR_SOURCE',
    'BrowserAgentAudioEngine',
    'AgentVoiceBridge',
    'MicwireSpeakerParser',
    'BearerBinaryWebSocket',
    'QitsAgentsVoicePopover',
    'QitsRefinerWorkPopover',
    'QitsCaptureButton',
    'QitsAgentTerminalDialog',
    'QitsTerminalScreen',
    '@qits/angular/terminal',
    '@xterm/xterm',
    '@xterm/addon-fit',
  ];
  for (const file of eagerFiles) {
    const text = readFileSync(file, 'utf8');
    for (const symbol of forbiddenInEager) {
      if (text.includes(symbol)) {
        fail(
          `${file} references "${symbol}" — it must stay out of the eager entry and live only in a lazy FESM chunk (qits-6144, qits-6201)`,
        );
      }
    }
  }

  const requiredLazyChunks = [
    { label: 'telemetry SDK', pattern: /\/qits-angular-telemetry-sdk-[^/]+\.mjs$/ },
    { label: 'capture button', pattern: /\/qits-angular-capture-button[^/]*\.mjs$/ },
    { label: 'voice runtime', pattern: /\/qits-angular-voice-runtime-[^/]+\.mjs$/ },
    { label: 'agents voice popover', pattern: /\/qits-angular-agents-voice-popover[^/]*\.mjs$/ },
    { label: 'refiner work popover', pattern: /\/qits-angular-refiner-work-popover[^/]*\.mjs$/ },
    { label: 'agent terminal dialog', pattern: /\/qits-angular-agent-terminal-dialog[^/]*\.mjs$/ },
  ];
  const matchedLazyChunks = new Map();
  for (const { label, pattern } of requiredLazyChunks) {
    const match = [...dynamicChunks].find((chunk) => pattern.test(chunk));
    if (!match) {
      fail(
        `missing lazy FESM chunk for ${label} — expected a dynamic import("./qits-angular-...") chunk (qits-6144, qits-6201)`,
      );
    } else if (!existsSync(match)) {
      fail(`lazy FESM chunk for ${label} (${match}) does not exist on disk`);
    } else if (eagerFiles.has(match)) {
      fail(`lazy FESM chunk for ${label} (${match}) is also statically imported by ${mainBundle}`);
    } else {
      matchedLazyChunks.set(label, match);
    }
  }

  // qits-6201: terminal and xterm symbols must never appear in the static import closures of
  // capture-button or agents-voice-popover — only inside the lazy agent-terminal-dialog chunk and
  // the ./terminal secondary entry point.
  const forbiddenInDockAndPopover = [
    'QitsAgentTerminalDialog',
    'QitsTerminalScreen',
    '@qits/angular/terminal',
    '@xterm/xterm',
    '@xterm/addon-fit',
  ];
  for (const label of ['capture button', 'agents voice popover']) {
    const chunk = matchedLazyChunks.get(label);
    if (!chunk) continue;
    for (const file of collectStaticClosure(chunk)) {
      const text = readFileSync(file, 'utf8');
      for (const symbol of forbiddenInDockAndPopover) {
        if (text.includes(symbol)) {
          fail(
            `${file} (in static closure of ${label}) references "${symbol}" — terminal/xterm code must load strictly lazily on first terminal icon click (qits-6201)`,
          );
        }
      }
    }
  }
}

// qits-2208: an optional Angular-family peer a consumer lacks is resolved by npm at its newest
// patch in range, whose exact @angular/core peer conflicts with any consumer's own lock a step
// behind it — failing every such consumer's install with ERESOLVE. None may be declared optional.
for (const pkg of Object.keys(dist.peerDependencies ?? {})) {
  if (pkg.startsWith('@angular/') && dist.peerDependenciesMeta?.[pkg]?.optional) {
    fail(`${DIST}/package.json declares ${pkg} as an optional peer (qits-2208) — remove it`);
  }
}

// Every other entry point and every command must be in the tarball too: the plain-ESM ones
// (eslint, screenshots, bin) are copied as assets, so a missing glob only shows here.
for (const [subpath, conditions] of Object.entries(dist.exports ?? {})) {
  if (subpath === '.' || subpath === './package.json') continue;
  const targets = typeof conditions === 'string' ? [conditions] : Object.values(conditions);
  for (const target of targets) {
    if (typeof target === 'string' && !existsSync(join(DIST, target))) {
      fail(
        `${DIST}/package.json exports["${subpath}"] points at ${target}, which is not in ${DIST}`,
      );
    }
  }
}
for (const [command, target] of Object.entries(dist.bin ?? {})) {
  if (!existsSync(join(DIST, target))) {
    fail(`${DIST}/package.json bin["${command}"] points at ${target}, which is not in ${DIST}`);
    continue;
  }
  // A command's modules (screenshots/, pwa/) are assets too: every relative import it makes, and
  // theirs, must have been copied.
  const seen = new Set();
  const follow = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const imported = join(dirname(file), m[1]);
      if (!existsSync(imported)) {
        fail(`${file} imports ${m[1]}, which is not in ${DIST} — an assets glob must copy it`);
      } else follow(imported);
    }
  };
  follow(join(DIST, target));
}

// The library's own outcome declarations: screenshots/outcomes.mjs reads them next to itself, so a
// package without them silently counts none (ticket qits-2044).
if (!existsSync(join(DIST, 'screenshots/outcomes.json'))) {
  fail(`${DIST}/screenshots/outcomes.json is missing — the screenshots assets glob must copy it`);
}

// The workspace builds and tests against its own node_modules while the consumer resolves what the
// published manifest declares. Both directions of drift ship a package whose imports resolve for
// nobody but us.
for (const [pkg, range] of Object.entries(dist.dependencies ?? {})) {
  if (root.dependencies?.[pkg] !== range) {
    fail(
      `dependency drift: the published manifest declares ${pkg}@${range}, the workspace root has ${root.dependencies?.[pkg]}`,
    );
  }
}
for (const pkg of Object.keys(root.dependencies ?? {})) {
  if (!dist.dependencies?.[pkg]) {
    fail(
      `dependency drift: the workspace root declares ${pkg}, missing from the published manifest (add it to ${SOURCE})`,
    );
  }
}

// Peers are the consumer's to provide, but they must be resolvable here or neither the build nor
// the specs prove anything about a peer range this package actually declares.
for (const [pkg, range] of Object.entries(dist.peerDependencies ?? {})) {
  if (!root.devDependencies?.[pkg]) {
    fail(
      `peer drift: the published manifest declares peer ${pkg}@${range}, the workspace root does not devDepend on it`,
    );
  }
}

if (failed) process.exit(1);
console.log(
  `publishable: ${dist.name}@${dist.version} in ${DIST} (identity, entry points, deps and peers check out)`,
);
