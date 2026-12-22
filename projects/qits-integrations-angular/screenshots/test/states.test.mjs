// node --test: the controls no screenshot shows open (qits-4746), on throwaway freeze directories
// under <repo>/tmp (git-ignored).
import { after, describe, it } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { screenshots } from '../cli.mjs';
import { frozenControls, stateGaps } from '../states.mjs';

mkdirSync('tmp', { recursive: true });
const base = mkdtempSync(join(process.cwd(), 'tmp', 'states-'));
after(() => rmSync(base, { recursive: true, force: true }));

const ROUTES = [
  { path: 'a', fullPath: 'a' },
  { path: 'b', fullPath: 'b' },
];
const doc = (body) =>
  `<!doctype html>\n<html><head><meta charset="utf-8"><style>a > b { color: red }</style></head>` +
  `<body><div id="f0">${body}</div></body></html>\n`;
const fold = (open, label = 'More') =>
  `<button aria-expanded="${open}" aria-label="${label}"><svg><path d="M4 6"></path></svg></button>`;
/** `page` in a layout with a menu, as a route opens it. */
const inShell = (page, menu = false) =>
  doc(
    `<app-shell><header><app-menu>${fold(menu, 'Menu')}</app-menu></header>` +
      `<main><router-outlet></router-outlet><app-page>${page}</app-page></main></app-shell>`,
  );

let count = 0;
/** A root with a freeze per shot: `[route, html, freeze fields]`. */
function app(shots, routes = ROUTES) {
  const root = join(base, `app-${++count}`);
  const freezesDir = join(root, 'src/testing/browser/freezes');
  mkdirSync(freezesDir, { recursive: true });
  const freezes = shots.map(([route, html, more], i) => {
    writeFileSync(join(freezesDir, `${i}.html`), html);
    return {
      file: `${i}.html`,
      spec: 'src/app/routes/x.page.browser.spec.ts',
      name: `${i}`,
      route,
      ...more,
    };
  });
  const manifest = { routes, freezes };
  writeFileSync(join(freezesDir, 'manifest.json'), JSON.stringify(manifest));
  return { root, freezesDir, manifest };
}
const gaps = (shots, routes) => stateGaps(app(shots, routes));
const MENU_SHOWN = ['a', inShell('', true)];

describe('stateGaps', () => {
  it('names a fold no screenshot of its page shows open', () => {
    assert.deepEqual(gaps([MENU_SHOWN, ['a', inShell(`<ui-card>${fold(false)}</ui-card>`)]]), [
      'a: "More" (aria-expanded, ui-card>button) is never shown open or selected. Add a screenshot of a that does.',
    ]);
  });

  it('is content with one screenshot of the page that shows it open', () => {
    const shots = [MENU_SHOWN, ['a', inShell(fold(false))], ['a', inShell(fold(true, 'Less'))]];
    assert.deepEqual(gaps(shots), []);
  });

  it('does not take another page’s screenshot, nor a component’s own', () => {
    const shots = [
      MENU_SHOWN,
      ['a', inShell(fold(false))],
      ['b', inShell(fold(true))],
      [null, doc(`<app-page>${fold(true)}</app-page>`), { spec: 'src/app/card.browser.spec.ts' }],
    ];
    assert.equal(gaps(shots).length, 1);
    assert.match(gaps(shots)[0], /^a: /);
  });

  it('judges the root route, recorded as null', () => {
    const root = [{ path: '', fullPath: '' }];
    assert.match(gaps([[null, doc(fold(false))]], root)[0], /^\/: "More"/);
  });

  it('asks a layout’s control once in the app, a test-created layout’s shot included', () => {
    const closed = [
      ['a', inShell('')],
      ['b', inShell('')],
    ];
    assert.deepEqual(gaps(closed), [
      'layout: "Menu" (aria-expanded, header>app-menu>button) is never shown open or selected. Add one screenshot, on any page, that does.',
    ]);
    // The layout created by its own spec: the test's element is its host.
    const own = doc(
      `<header><app-menu>${fold(true, 'Menu')}</app-menu></header>` +
        '<main><router-outlet></router-outlet><app-test-page></app-test-page></main>',
    );
    assert.deepEqual(
      gaps([...closed, [null, own, { spec: 'src/app/layout/shell.layout.browser.spec.ts' }]]),
      [],
    );
  });

  it('keeps a nested layout’s controls apart from the page’s', () => {
    const nested = (tab, page) =>
      inShell('').replace(
        '<app-page></app-page>',
        `<app-tabs>${fold(tab)}<router-outlet></router-outlet><app-inner>${fold(page)}</app-inner></app-tabs>`,
      );
    const found = gaps([MENU_SHOWN, ['a', nested(true, false)], ['b', nested(false, true)]]);
    assert.equal(found.length, 1);
    assert.match(found[0], /^a: /);
  });

  it('counts the items of a list as one control', () => {
    const list = (...open) =>
      inShell(`<ul>${open.map((o, i) => `<li>${fold(o, `Row ${i}`)}</li>`).join('')}</ul>`);
    assert.match(gaps([MENU_SHOWN, ['a', list(false, false)]])[0], /"Row 0" and 1 like it/);
    assert.deepEqual(gaps([MENU_SHOWN, ['a', list(false, true)]]), []);
  });

  it('tells controls apart by data-qits-state, and counts the same name as one', () => {
    const range = (name, on) =>
      `<button data-qits-state="${name}" aria-pressed="${on}">${name}</button>`;
    assert.deepEqual(gaps([MENU_SHOWN, ['a', inShell(range('1h', true) + range('24h', false))]]), [
      'a: "24h" (24h) is never shown open or selected. Add a screenshot of a that does.',
    ]);
    const same = `<p>${range('row', false)}</p><div>${range('row', true)}</div>`;
    assert.deepEqual(gaps([MENU_SHOWN, ['a', inShell(same)]]), []);
  });

  it('asks each tab by its label, whatever its count', () => {
    const tabs = (first, n) =>
      inShell(
        `<button role="tab" aria-selected="${first}">Open <b>${n}</b></button>` +
          `<button role="tab" aria-selected="${!first}">Closed</button>`,
      );
    const found = gaps([MENU_SHOWN, ['a', tabs(true, 2)], ['a', tabs(true, 3)]]);
    assert.equal(found.length, 1);
    assert.match(found[0], /"Closed"/);
    assert.deepEqual(gaps([MENU_SHOWN, ['a', tabs(true, 2)], ['a', tabs(false, 3)]]), []);
  });

  it('reads <details>, and leaves a disabled control out', () => {
    const details = (open) => `<details${open ? ' open=""' : ''}><summary>Log</summary>x</details>`;
    assert.match(
      gaps([MENU_SHOWN, ['a', inShell(details(false))]])[0],
      /"Log" \(details, details\)/,
    );
    assert.deepEqual(gaps([MENU_SHOWN, ['a', inShell(details(true))]]), []);
    const disabled = '<button aria-pressed="false" disabled="">x</button>';
    assert.deepEqual(gaps([MENU_SHOWN, ['a', inShell(disabled)]]), []);
  });

  it('reads one colour scheme of a shot, and leaves out a freeze whose file is gone', () => {
    const shot = { spec: 's', test: 't', name: 'n', viewport: 'PHONE' };
    const { manifest, freezesDir } = app([
      MENU_SHOWN,
      ['a', inShell(fold(false)), { ...shot, colorScheme: 'LIGHT' }],
      ['a', 'never read', { ...shot, colorScheme: 'DARK' }],
    ]);
    manifest.freezes.push({ file: 'gone.html', route: 'a' });
    assert.equal(stateGaps({ manifest, freezesDir }).length, 1);
    assert.deepEqual(stateGaps({ freezesDir }), []);
  });
});

describe('frozenControls', () => {
  it('reads labels from text, decoded, and skips styles and comments', () => {
    const [control] = frozenControls(
      doc('<!-- <p aria-pressed="true"> --><b aria-pressed="false">GET<i>/a &lt; b</i></b>'),
    );
    assert.equal(control.label, 'GET /a < b');
    assert.equal(control.open, false);
  });
});

describe('qits-angular screenshots --check, the states', () => {
  const run = (root, args = [], env = {}) => {
    const io = { out: [], err: [] };
    const code = screenshots(['--check', '--root', root, ...args], {
      out: (line) => io.out.push(line),
      err: (line) => io.err.push(line),
      env,
    });
    return { code, out: io.out.join('\n'), err: io.err.join('\n') };
  };

  it('is report-only without --enforce-states, exits 1 with it, and only lists in an update run', () => {
    const { root } = app([MENU_SHOWN, ['a', inShell(fold(false))]]);
    const reported = run(root);
    assert.equal(reported.code, 0);
    assert.match(reported.err, /1 state\(s\) no screenshot shows, report-only/);
    const enforced = run(root, ['--enforce-states']);
    assert.equal(enforced.code, 1);
    assert.match(enforced.err, /1 state\(s\) no screenshot shows:\n {2}a: "More"/);
    const update = run(root, ['--enforce-states'], { UPDATE_SNAPSHOT: 'all' });
    assert.equal(update.code, 0);
    assert.match(update.out, /listed only/);
  });

  it('passes when every state is shown, and says nothing without a manifest', () => {
    const { root } = app([MENU_SHOWN, ['a', inShell(fold(true))]]);
    const passed = run(root, ['--enforce-states']);
    assert.equal(passed.code, 0);
    assert.match(passed.out, /every fold, tab and toggle is shown/);
    mkdirSync(join(base, 'no-freezes'));
    const none = run(join(base, 'no-freezes'), ['--enforce-states']);
    assert.equal(none.code, 0);
    assert.doesNotMatch(none.out + none.err, /state|fold/);
  });
});
