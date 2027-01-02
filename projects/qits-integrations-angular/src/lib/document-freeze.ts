import { nearestAppComponent } from './app-component';
import { DEFAULT_MAX_DOM_BYTES } from './capture-config';

/**
 * Attribute marking an element whose content, descendants, attributes, and form values must be
 * masked out of frozen DOM snapshots and screenshots.
 */
export const DATA_QITS_CAPTURE_REDACT = 'data-qits-capture-redact';

const REDACT_SELECTOR = `[${DATA_QITS_CAPTURE_REDACT}]`;
const REDACTED_PLACEHOLDER = '[redacted]';
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Width properties whose computed value collapses to `0px` when their paired `*-style` is `none`
 * (the UA default in the baseline iframe), but whose initial value is `medium` (`3px`) once
 * `*-style` is non-none (e.g. Tailwind v4's `* { border: 0 solid; }`). Always emit these widths
 * whenever their paired `*-style` is active so the frozen DOM never expands `0px` into `3px`.
 */
const STYLE_GATED_WIDTH_STYLE: ReadonlyMap<string, string> = new Map([
  ['border-top-width', 'border-top-style'],
  ['border-right-width', 'border-right-style'],
  ['border-bottom-width', 'border-bottom-style'],
  ['border-left-width', 'border-left-style'],
  ['border-block-start-width', 'border-block-start-style'],
  ['border-block-end-width', 'border-block-end-style'],
  ['border-inline-start-width', 'border-inline-start-style'],
  ['border-inline-end-width', 'border-inline-end-style'],
  ['outline-width', 'outline-style'],
  ['column-rule-width', 'column-rule-style'],
]);

/**
 * Freezes a DOM subtree into a self-contained HTML string: a deep clone where every element
 * carries the styles it effectively had (author rules, inheritance, inline styles) as inline
 * `style` attributes — so the snapshot renders alike without the page's stylesheets. To keep the
 * output readable, only properties whose computed value differs from the tag's bare UA default
 * are inlined; the defaults are measured on pristine elements inside a stylesheet-free hidden
 * iframe (measuring them in the page would pick up the very author rules being frozen, and diff
 * them away).
 *
 * The document-scoped sibling of the qits webui's element-scoped style-freeze.ts (the element
 * picker) — same algorithm, plus what a snapshot needs: the baseline iframe lives in the captured
 * document itself (there is no parent document here), scroll positions and form state are
 * reflected into attributes (a frozen DOM otherwise renders at scroll zero with empty inputs),
 * canvases become data-URL images, and a byte budget truncates depth-first (a capped snapshot
 * beats a failed POST).
 */
export interface FrozenDocument {
  html: string;
  /** True when the byte budget dropped subtrees. */
  truncated: boolean;
  /** UTF-8 size of {@link html}. */
  bytes: number;
}

export interface FreezeOptions {
  maxBytes?: number;
  /**
   * When set, marks this element with `data-qits-picked="true"` and freezes its owning `app-*`
   * component (or the element itself) first under the byte budget so it is never cut off by
   * earlier page content, followed by the surrounding page context.
   */
  picked?: Element;
}

/**
 * Freezes the whole page — but only its `<body>`. The `<head>` (stylesheets, scripts, meta) is
 * dropped: styles are already inlined onto every node, and scripts are inert dead weight in a
 * snapshot. The output is a renderable minimal document (`<!doctype html>` + the frozen body).
 *
 * When `options.picked` is supplied, the picked element is marked `data-qits-picked="true"` and
 * its nearest `app-*` component (or the element itself) is frozen and emitted first so it is never
 * truncated, followed by the surrounding page context within the remaining byte budget.
 */
export function freezeDocument(doc: Document, options?: FreezeOptions): FrozenDocument | undefined {
  if (!doc.body) {
    return undefined;
  }
  const picked = options?.picked;
  if (picked && picked !== doc.body && doc.body.contains(picked)) {
    const frozen = freezePickedFirst(doc, picked, options);
    return frozen && finalize(frozen.html, frozen.truncated);
  }
  const frozen = freezeSubtree(doc, doc.body, options);
  return frozen && finalize('<!doctype html>' + frozen.outerHTML, frozen.truncated);
}

/**
 * Freezes a single element's subtree (the capture's picked component) — the same algorithm as
 * {@link freezeDocument}, emitting the bare frozen fragment (no document wrapper).
 */
export function freezeElement(
  element: Element,
  options?: FreezeOptions,
): FrozenDocument | undefined {
  const frozen = freezeSubtree(element.ownerDocument, element, options);
  return frozen && finalize(frozen.outerHTML, frozen.truncated);
}

/**
 * Internal helper sharing {@link freezeSubtree}'s core that returns the frozen cloned `Element`
 * directly without serializing through `DOMParser`, preserving roots such as `<tr>`, `<td>`, and
 * `<th>` and replacing a `<canvas>` root with its pixel snapshot `<img>`.
 */
export function freezeElementClone(
  element: Element,
  options?: FreezeOptions,
): { element: Element; truncated: boolean } | undefined {
  return freezeSubtreeClone(element.ownerDocument, element, options);
}

function finalize(html: string, truncated: boolean): FrozenDocument {
  return { html, truncated, bytes: new TextEncoder().encode(html).length };
}

/**
 * Freezes the picked element's nearest `app-*` component (or the element itself) first under the
 * byte budget, then freezes the surrounding `<body>` within the remaining budget (eliding the
 * already-frozen subtree so its bytes are not duplicated).
 */
function freezePickedFirst(
  doc: Document,
  picked: Element,
  options?: FreezeOptions,
): { html: string; truncated: boolean } | undefined {
  return withBaseline(doc, (view, baselineDoc) => {
    const candidate = nearestAppComponent(picked);
    const priorityRoot =
      candidate !== doc.body && doc.body.contains(candidate) ? candidate : picked;

    const ctx: FreezeContext = {
      view,
      baselineDoc,
      defaults: new Map(),
      budget: options?.maxBytes ?? DEFAULT_MAX_DOM_BYTES,
      spent: 0,
      truncated: false,
      picked,
      pickedAncestors: ancestorSet(priorityRoot, picked),
    };

    const redacted = isInsideRedacted(priorityRoot);
    const priorityClone = priorityRoot.cloneNode(!redacted) as Element;
    if (redacted) {
      redactElement(priorityRoot, priorityClone, ctx);
    } else {
      freezeInto(priorityRoot, priorityClone, ctx);
    }

    const pickedHtml = priorityClone.outerHTML;
    if (ctx.spent >= ctx.budget) {
      ctx.truncated = true;
      return { html: '<!doctype html><!-- qits-picked -->' + pickedHtml, truncated: true };
    }

    ctx.skip = priorityRoot;
    ctx.picked = undefined;
    ctx.pickedAncestors = undefined;
    const bodyClone = doc.body.cloneNode(true) as Element;
    freezeInto(doc.body, bodyClone, ctx);

    return {
      html:
        '<!doctype html><!-- qits-picked -->' +
        pickedHtml +
        '<!-- qits-page-context -->' +
        bodyClone.outerHTML,
      truncated: ctx.truncated,
    };
  });
}

/** Clones and style-freezes `root` (within `doc`), returning the frozen clone + truncation flag. */
function freezeSubtree(
  doc: Document,
  root: Element,
  options?: FreezeOptions,
): { outerHTML: string; truncated: boolean } | undefined {
  const frozen = freezeSubtreeClone(doc, root, options);
  return frozen && { outerHTML: frozen.element.outerHTML, truncated: frozen.truncated };
}

/** Clones and style-freezes `root` (within `doc`), returning the frozen `Element` directly. */
function freezeSubtreeClone(
  doc: Document,
  root: Element,
  options?: FreezeOptions,
): { element: Element; truncated: boolean } | undefined {
  return withBaseline(doc, (view, baselineDoc) => {
    const picked = options?.picked && root.contains(options.picked) ? options.picked : undefined;
    const redacted = isInsideRedacted(root);
    const clone = root.cloneNode(!redacted) as Element;
    // Wrap in a DocumentFragment so root-level removal (overlay/script) or replacement (canvas -> img)
    // updates `holder.firstElementChild` cleanly without any HTML parser stripping table elements.
    const holder = doc.createDocumentFragment();
    holder.appendChild(clone);
    const ctx: FreezeContext = {
      view,
      baselineDoc,
      defaults: new Map(),
      budget: options?.maxBytes ?? DEFAULT_MAX_DOM_BYTES,
      spent: 0,
      truncated: false,
      picked,
      pickedAncestors: picked ? ancestorSet(root, picked) : undefined,
    };
    if (redacted) {
      redactElement(root, clone, ctx);
    } else {
      freezeInto(root, clone, ctx);
    }
    const result = holder.firstElementChild;
    if (!result) {
      return undefined;
    }
    result.remove();
    return { element: result, truncated: ctx.truncated };
  });
}

function withBaseline<T>(
  doc: Document,
  run: (view: Window, baselineDoc: Document) => T | undefined,
): T | undefined {
  const view = doc.defaultView;
  if (!view || !doc.body) {
    return undefined;
  }
  const baseline = doc.createElement('iframe');
  // Off-screen instead of display:none — inside a display:none iframe computed styles are empty.
  baseline.style.position = 'fixed';
  baseline.style.left = '-10000px';
  baseline.style.width = '10px';
  baseline.style.height = '10px';
  baseline.setAttribute('aria-hidden', 'true');
  // The baseline lives inside the document being captured — mark it so the walk drops it.
  baseline.setAttribute('data-qits-pick-overlay', '');
  doc.body.appendChild(baseline);
  try {
    const baselineDoc = baseline.contentDocument;
    if (!baselineDoc?.body) {
      return undefined;
    }
    return run(view, baselineDoc);
  } catch {
    return undefined; // best-effort: a failed freeze must never break the app
  } finally {
    baseline.remove();
  }
}

function ancestorSet(root: Element, target: Element): Set<Element> {
  const set = new Set<Element>();
  let cur: Element | null = target;
  while (cur) {
    set.add(cur);
    if (cur === root) {
      break;
    }
    cur = cur.parentElement;
  }
  return set;
}

interface FreezeContext {
  view: Window;
  baselineDoc: Document;
  /** Per-tag snapshot of the UA-default computed style. */
  defaults: Map<string, Map<string, string>>;
  budget: number;
  /** Approximate serialized size accumulated so far (attributes + text as the walk visits them). */
  spent: number;
  truncated: boolean;
  /** Picked element to mark with `data-qits-picked="true"`. */
  picked?: Element;
  /** Ancestors of `picked` (inclusive) so its branch is frozen before siblings. */
  pickedAncestors?: Set<Element>;
  /** Already-frozen priority subtree to elide when freezing the surrounding page. */
  skip?: Element;
}

function freezeInto(orig: Element, clone: Element, ctx: FreezeContext): void {
  if (orig.tagName.toUpperCase() === 'SCRIPT') {
    clone.remove();
    return;
  }
  if (ctx.skip && orig === ctx.skip) {
    clone.replaceWith(clone.ownerDocument.createComment('qits-picked-subtree'));
    return;
  }
  // Not-the-page's-content: drop unpickable chrome (`data-qits-pick-overlay`), unless it hosts
  // open pickable integration popovers (`data-qits-pickable`), which are promoted in place.
  if (orig.hasAttribute('data-qits-pick-overlay')) {
    const pickableRoots = findTopLevelPickableDescendants(orig);
    if (pickableRoots.length === 0) {
      clone.remove();
      return;
    }
    const promotedClones = pickableRoots.map((root) => root.cloneNode(true) as Element);
    clone.replaceWith(...promotedClones);
    const freezePromoted = (index: number): void => {
      const pickableOrig = pickableRoots[index];
      const pickableClone = promotedClones[index];
      freezeInto(pickableOrig, pickableClone, ctx);
      if (pickableClone.parentNode !== null) {
        anchorPromotedPickable(pickableOrig, pickableClone, orig, ctx.view);
      }
    };
    if (ctx.pickedAncestors) {
      const pickedIndex = pickableRoots.findIndex((root) => ctx.pickedAncestors!.has(root));
      if (pickedIndex >= 0) {
        freezePromoted(pickedIndex);
        for (let i = 0; i < pickableRoots.length; i++) {
          if (i !== pickedIndex) {
            freezePromoted(i);
          }
        }
        return;
      }
    }
    for (let i = 0; i < pickableRoots.length; i++) {
      freezePromoted(i);
    }
    return;
  }
  if (ctx.spent >= ctx.budget) {
    ctx.truncated = true;
    clone.remove();
    return;
  }
  if (orig.hasAttribute(DATA_QITS_CAPTURE_REDACT)) {
    redactElement(orig, clone, ctx);
    return;
  }
  if (ctx.picked && orig === ctx.picked) {
    clone.setAttribute('data-qits-picked', 'true');
  }
  applyComputedStyles(orig, clone, ctx);
  reflectScroll(orig, clone);
  reflectFormState(orig, clone);
  if (orig.tagName === 'CANVAS') {
    replaceWithSnapshotImage(orig as HTMLCanvasElement, clone);
    return; // the clone was swapped for an <img>; a canvas has no children worth walking
  }
  ctx.spent += approximateCost(clone);
  const origChildren = Array.from(orig.children);
  const cloneChildren = Array.from(clone.children);
  if (ctx.pickedAncestors) {
    // Visit the branch containing the picked element first so it claims budget before siblings.
    let pickedIndex = -1;
    for (let i = 0; i < origChildren.length; i++) {
      if (ctx.pickedAncestors.has(origChildren[i])) {
        pickedIndex = i;
        break;
      }
    }
    if (pickedIndex >= 0) {
      freezeInto(origChildren[pickedIndex], cloneChildren[pickedIndex], ctx);
      for (let i = 0; i < origChildren.length; i++) {
        if (i !== pickedIndex) {
          freezeInto(origChildren[i], cloneChildren[i], ctx);
        }
      }
      return;
    }
  }
  for (let i = 0; i < origChildren.length; i++) {
    freezeInto(origChildren[i], cloneChildren[i], ctx);
  }
}

function findTopLevelPickableDescendants(orig: Element): Element[] {
  if (!orig.querySelector('[data-qits-pickable]')) {
    return [];
  }
  const roots: Element[] = [];
  const walk = (parent: Element): void => {
    for (const child of Array.from(parent.children)) {
      if (child.tagName.toUpperCase() === 'SCRIPT') {
        continue;
      }
      if (
        child.hasAttribute('data-qits-pickable') &&
        !child.hasAttribute('data-qits-pick-overlay')
      ) {
        roots.push(child);
        continue;
      }
      walk(child);
    }
  };
  walk(orig);
  return roots;
}

function anchorPromotedPickable(
  orig: Element,
  clone: Element,
  droppedOverlay: Element,
  view: Window,
): void {
  const overrides: string[] = [];
  const rect = orig.getBoundingClientRect();
  if (
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    rect.width > 0 &&
    rect.height > 0
  ) {
    overrides.push(
      'position: fixed',
      `left: ${rect.left}px`,
      `top: ${rect.top}px`,
      'right: auto',
      'bottom: auto',
      'margin: 0',
    );
  }
  const ownZIndex = view.getComputedStyle(orig).zIndex.trim();
  if (!ownZIndex || ownZIndex === 'auto') {
    let highestZ: number | null = null;
    for (let cur = orig.parentElement; cur; cur = cur.parentElement) {
      const z = view.getComputedStyle(cur).zIndex.trim();
      if (/^-?\d+$/.test(z)) {
        const parsed = Number(z);
        if (highestZ === null || parsed > highestZ) {
          highestZ = parsed;
        }
      }
      if (cur === droppedOverlay) {
        break;
      }
    }
    if (highestZ !== null) {
      overrides.push(`z-index: ${highestZ}`);
    }
  }
  if (overrides.length > 0) {
    const existing = clone.getAttribute('style') ?? '';
    const sep = existing && !existing.trimEnd().endsWith(';') ? '; ' : '';
    clone.setAttribute('style', `${existing}${sep}${overrides.join('; ')}`);
  }
}

function isInsideRedacted(element: Element): boolean {
  return element.closest(REDACT_SELECTOR) !== null;
}

function applyComputedStyles(orig: Element, clone: Element, ctx: FreezeContext): void {
  const computed = ctx.view.getComputedStyle(orig);
  const defaults = defaultsFor(orig, ctx);
  const decls: string[] = [];
  for (let i = 0; i < computed.length; i++) {
    const prop = computed.item(i);
    const value = computed.getPropertyValue(prop);
    if (defaults.get(prop) !== value || isStyleGatedWidthActive(prop, computed)) {
      decls.push(prop + ': ' + value);
    }
  }
  if (decls.length > 0) {
    clone.setAttribute('style', decls.join('; '));
  }
}

function isStyleGatedWidthActive(prop: string, computed: CSSStyleDeclaration): boolean {
  const styleProp = STYLE_GATED_WIDTH_STYLE.get(prop);
  if (!styleProp) {
    return false;
  }
  const styleValue = computed.getPropertyValue(styleProp);
  return styleValue !== '' && styleValue !== 'none' && styleValue !== 'hidden';
}

function redactElement(orig: Element, clone: Element, ctx: FreezeContext): void {
  for (const attr of Array.from(clone.attributes)) {
    clone.removeAttribute(attr.name);
  }
  clone.setAttribute(DATA_QITS_CAPTURE_REDACT, '');
  applyComputedStyles(orig, clone, ctx);
  if (orig.tagName === 'INPUT') {
    clone.setAttribute('value', REDACTED_PLACEHOLDER);
  } else {
    clone.textContent = REDACTED_PLACEHOLDER;
  }
  ctx.spent += approximateCost(clone);
}

/** A frozen DOM renders at scroll zero — record where the user actually was. */
function reflectScroll(orig: Element, clone: Element): void {
  if (orig.scrollTop > 0) {
    clone.setAttribute('data-qits-scroll-top', String(orig.scrollTop));
  }
  if (orig.scrollLeft > 0) {
    clone.setAttribute('data-qits-scroll-left', String(orig.scrollLeft));
  }
}

/**
 * Live form state lives in properties, not attributes — reflect it so serialization keeps it.
 * Tag names, not instanceof: the captured document may come from another realm (an iframe),
 * whose elements are not instances of this realm's constructors.
 */
function reflectFormState(orig: Element, clone: Element): void {
  if (orig.tagName === 'INPUT') {
    const input = orig as HTMLInputElement;
    clone.setAttribute('value', input.value);
    if (input.checked) {
      clone.setAttribute('checked', '');
    } else {
      clone.removeAttribute('checked');
    }
  } else if (orig.tagName === 'TEXTAREA') {
    clone.textContent = (orig as HTMLTextAreaElement).value;
  } else if (orig.tagName === 'OPTION') {
    if ((orig as HTMLOptionElement).selected) {
      clone.setAttribute('selected', '');
    } else {
      clone.removeAttribute('selected');
    }
  }
}

/** A canvas serializes empty — swap the clone for a data-URL image (tainted canvases stay bare). */
function replaceWithSnapshotImage(orig: HTMLCanvasElement, clone: Element): void {
  try {
    const image = clone.ownerDocument.createElement('img');
    image.setAttribute('src', orig.toDataURL());
    const style = clone.getAttribute('style');
    if (style !== null) {
      image.setAttribute('style', style);
    }
    clone.replaceWith(image);
  } catch {
    // toDataURL throws on cross-origin-tainted canvases; the bare clone stands.
  }
}

/** Rough serialized size of one element (tag + attributes + its direct text), for the budget. */
function approximateCost(clone: Element): number {
  let cost = clone.tagName.length * 2 + 5;
  for (const attr of Array.from(clone.attributes)) {
    cost += attr.name.length + attr.value.length + 4;
  }
  for (const child of Array.from(clone.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      cost += (child.textContent ?? '').length;
    }
  }
  return cost;
}

function defaultsFor(orig: Element, ctx: FreezeContext): Map<string, string> {
  const isSvg = orig.namespaceURI === SVG_NS;
  const cacheKey = isSvg ? `svg:${orig.localName}` : orig.tagName;
  const cached = ctx.defaults.get(cacheKey);
  if (cached) {
    return cached;
  }
  let rootToRemove: Element;
  let probe: Element;
  if (isSvg) {
    if (orig.localName === 'svg') {
      probe = ctx.baselineDoc.createElementNS(SVG_NS, 'svg');
      rootToRemove = probe;
    } else {
      const svgWrapper = ctx.baselineDoc.createElementNS(SVG_NS, 'svg');
      probe = ctx.baselineDoc.createElementNS(SVG_NS, orig.localName);
      svgWrapper.appendChild(probe);
      rootToRemove = svgWrapper;
    }
  } else {
    probe = ctx.baselineDoc.createElement(orig.tagName);
    rootToRemove = probe;
  }
  ctx.baselineDoc.body.appendChild(rootToRemove);
  const style = ctx.baselineDoc.defaultView!.getComputedStyle(probe);
  // Snapshot: the declaration object is live and empties once the probe is removed.
  const snapshot = new Map<string, string>();
  for (let i = 0; i < style.length; i++) {
    const prop = style.item(i);
    snapshot.set(prop, style.getPropertyValue(prop));
  }
  rootToRemove.remove();
  ctx.defaults.set(cacheKey, snapshot);
  return snapshot;
}
