/**
 * The states a visitor can open on a page and no screenshot shows open (ticket qits-4746), read from
 * the frozen HTML: nothing has to be declared.
 *
 * A control is an element with `aria-expanded`, `aria-selected` or `aria-pressed` set to `true` or
 * `false`, or a `<details>`. It is open when the value is `true`, or the `<details>` has `open`. A
 * closed control that is disabled does not count: nobody can open it.
 *
 * Which control it is, across screenshots: the element path below the page's (or layout's) host
 * element, so the items of a list are one control, and so are two controls side by side in the same
 * element. `data-qits-state="<name>"` on the control names it instead, to tell such controls apart or
 * to count several as one. A `role="tab"` also counts by its label, without digits: each tab
 * is its own state.
 *
 * Where it has to be shown: a control inside the page (the element after the innermost
 * `<router-outlet>`) in one of the route's own screenshots; a control of a layout around it once in
 * the app, in any screenshot that shows the layout.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_ROUTES, decode, pageRoutes, shownRoute } from './outcomes.mjs';

const VOID = new Set(
  'area base br col embed hr img input link meta param source track wbr'.split(' '),
);
const STATE_ATTRIBUTES = ['aria-expanded', 'aria-selected', 'aria-pressed'];
const TOKEN =
  /<!--[\s\S]*?-->|<(style|script)\b[^>]*>[\s\S]*?<\/\1\s*>|<\/([a-zA-Z][^\s>]*)\s*>|<([a-zA-Z][^\s/>]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|[^<]+|</g;
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();

function attributesOf(text) {
  const attributes = new Map();
  for (const [, name, double, single, bare] of text.matchAll(ATTRIBUTE)) {
    attributes.set(name.toLowerCase(), decode(double ?? single ?? bare ?? ''));
  }
  return attributes;
}

/**
 * The controls of a frozen document: `{ scope, key, open, label }`. `scope` is `'page'` or
 * `'layout'`; a document without a `<router-outlet>` has only page controls.
 */
export function frozenControls(html) {
  const found = [];
  let outlet = false;
  // Each open element: its tag, whether a <router-outlet> was its last child, its text (kept only
  // inside a control), the controls it labels, and the routed host it is or sits in.
  const root = { tag: '', afterOutlet: false, labels: [], path: [], host: null };
  const stack = [root];
  const close = () => {
    const element = stack.pop();
    for (const control of element.labels) control.label ||= oneLine(control.text);
  };
  for (const [token, , closing, tagName, attributeText, selfClosing] of html.matchAll(TOKEN)) {
    if (closing) {
      const tag = closing.toLowerCase();
      if (stack.some((element) => element.tag === tag)) {
        while (stack.at(-1).tag !== tag) close();
        close();
      }
      continue;
    }
    if (!tagName) {
      if (token.startsWith('<') && token.length > 1) continue;
      for (const element of stack) {
        for (const control of element.labels) control.text += decode(token);
      }
      continue;
    }
    const tag = tagName.toLowerCase();
    // A tag separates words: `<b>GET</b><i>/x</i>` reads "GET /x".
    for (const element of stack) for (const control of element.labels) control.text += ' ';
    const parent = stack.at(-1);
    const attributes = attributesOf(attributeText);
    if (tag === 'router-outlet') outlet = true;
    const element = { tag, afterOutlet: false, labels: [], host: parent.host, path: parent.path };
    if (parent.afterOutlet) {
      element.host = { tag, inner: true };
      if (parent.host) parent.host.inner = false;
      element.path = [];
    } else if (!isFrame(stack, tag)) {
      element.path = [...parent.path, tag];
    }
    parent.afterOutlet = tag === 'router-outlet';

    const control = controlOf(tag, attributes);
    if (control) {
      Object.assign(control, { host: element.host, path: element.path, text: '' });
      found.push(control);
      if (tag !== 'details') element.labels.push(control);
      element.control = control;
    }
    if (tag === 'summary' && parent.control?.kind === 'details') {
      element.labels.push(parent.control);
    }
    if (!VOID.has(tag) && !selfClosing) stack.push(element);
  }
  while (stack.length > 1) close();

  return found
    .filter((control) => control.open || !control.disabled)
    .map(({ host, path, kind, role, name, open, label }) => {
      const scope = !outlet || host?.inner ? 'page' : 'layout';
      const tab = role === 'tab' ? `|${oneLine(label.replace(/[\d()]+/g, ''))}` : '';
      const place = scope === 'layout' ? `${host?.tag ?? ''}>${path.join('>')}` : path.join('>');
      return { scope, key: name ? `name:${name}` : `${kind}|${place}${tab}`, open, label };
    });
}

/**
 * Whether an element is only what a shot is mounted in: `<html>`, `<body>`, the test's own element,
 * and the host element of the component in it (a layout opened by a route has one, a layout a test
 * creates is the test's element itself).
 */
function isFrame(stack, tag) {
  const parent = stack.at(-1);
  if (tag === 'html' || tag === 'body' || parent.tag === 'body') return true;
  return stack.at(-2)?.tag === 'body' && tag.includes('-');
}

/** The control an element is, or `null`. */
function controlOf(tag, attributes) {
  const common = {
    role: attributes.get('role'),
    name: attributes.get('data-qits-state'),
    label: oneLine(attributes.get('aria-label') || attributes.get('title') || ''),
    disabled: attributes.has('disabled') || attributes.get('aria-disabled') === 'true',
  };
  if (tag === 'details') return { ...common, kind: 'details', open: attributes.has('open') };
  for (const kind of STATE_ATTRIBUTES) {
    const value = attributes.get(kind);
    if (value === 'true' || value === 'false') return { ...common, kind, open: value === 'true' };
  }
  return null;
}

/**
 * One message per control no screenshot shows open: the page controls by route in `pageRoutes()`
 * order, then the layouts'. A shot taken in several colour schemes is read in one of them. A freeze
 * whose file is missing is left out, unless `unchanged` (file → `{ controls }`, ticket qits-5506)
 * holds what the run read in it.
 *
 * @param {{ manifest?: object, freezesDir: string, routes?: string,
 *   unchanged?: Map<string, { controls: object[] }> }} input
 */
export function stateGaps({
  manifest,
  freezesDir,
  routes = DEFAULT_ROUTES,
  unchanged = new Map(),
}) {
  const freezes = Array.isArray(manifest?.freezes) ? manifest.freezes : [];
  const pages = new Map(pageRoutes(manifest).map(({ fullPath }) => [fullPath, new Map()]));
  const layouts = new Map();
  const read = new Set();
  const note = (controls, control) => {
    const seen = controls.get(control.key) ?? { open: false, labels: new Set() };
    seen.open ||= control.open;
    if (!control.open && control.label) seen.labels.add(control.label);
    controls.set(control.key, seen);
  };
  for (const freeze of freezes) {
    if (typeof freeze?.file !== 'string') continue;
    const shot = JSON.stringify([freeze.spec, freeze.test, freeze.name, freeze.viewport]);
    if (freeze.colorScheme && read.has(shot)) continue;
    let controls;
    try {
      controls = frozenControls(readFileSync(join(freezesDir, freeze.file), 'utf8'));
    } catch {
      controls = unchanged.get(freeze.file)?.controls;
      if (!controls) continue;
    }
    read.add(shot);
    // The root route is recorded as null, and so is the route of a component's own spec.
    const route = freeze.route ?? (`${freeze.spec}`.startsWith(`${routes}/`) ? '' : null);
    const page = pages.get(route);
    for (const control of controls) {
      if (control.scope === 'layout') note(layouts, control);
      else if (page) note(page, control);
    }
  }
  const gaps = [];
  const report = (controls, where, add) => {
    const missing = [...controls].filter(([, { open }]) => !open);
    for (const [key, { labels }] of missing.sort(([a], [b]) => compare(a, b))) {
      gaps.push(`${where}: ${describe(key, labels)} is never shown open or selected. ${add}`);
    }
  };
  for (const [route, controls] of pages) {
    const where = shownRoute(route);
    report(controls, where, `Add a screenshot of ${where} that does.`);
  }
  report(layouts, 'layout', 'Add one screenshot, on any page, that does.');
  return gaps;
}

/** `"Show more" (aria-expanded, card-expandable>ui-expand-button>button)`. */
function describe(key, labels) {
  const shown = [...labels].sort(compare)[0] ?? '';
  const label = shown.length > 60 ? `${shown.slice(0, 59)}…` : shown;
  const more = labels.size > 1 ? ` and ${labels.size - 1} like it` : '';
  const [kind, place] = key.startsWith('name:') ? ['', key.slice(5)] : key.split('|');
  const where = kind ? `${kind}, ${place.split('>').slice(-3).join('>')}` : place;
  return `${label ? `"${label}"` : 'a control without a label'}${more} (${where})`;
}
