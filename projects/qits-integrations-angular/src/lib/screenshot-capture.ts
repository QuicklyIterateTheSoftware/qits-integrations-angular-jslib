import { DEFAULT_MAX_DOM_BYTES } from './capture-config';
import type { CaptureScreenshot } from './capture-payload';
import { DATA_QITS_CAPTURE_REDACT, freezeDocument, freezeElementClone } from './document-freeze';
import { selectorFor } from './element-selector';
import type { QitsElementScreenshot } from './element-share';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const MAX_ELEMENT_EDGE_PX = 4096;
const MAX_ELEMENT_HTML_BYTES = 4 * 1024 * 1024;
const CSS_IMPORT_RULE = 3;

const BLOCKED_HTML_TAGS = new Set([
  'script',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'style',
  'link',
  'meta',
]);
const URL_ATTRIBUTES = new Set([
  'href',
  'src',
  'xlink:href',
  'action',
  'formaction',
  'poster',
  'data',
]);
const TABLE_SECTION_TAGS = new Set(['thead', 'tbody', 'tfoot', 'caption', 'colgroup']);

const REDACT_SELECTOR = `[${DATA_QITS_CAPTURE_REDACT}]`;
const REDACTED_PLACEHOLDER = '[redacted]';
const ATTR_TARGET = 'data-qits-el-target';
const ATTR_HIDDEN = 'data-qits-el-hidden';
const ATTR_COLLAPSED = 'data-qits-el-collapsed';
const ATTR_UNCONTAIN = 'data-qits-el-uncontain';

const DROPPED_LINK_RELS = new Set(['stylesheet', 'preload', 'modulepreload', 'prefetch']);
const TABLE_INTERNAL_TAGS = new Set([
  'tr',
  'td',
  'th',
  'thead',
  'tbody',
  'tfoot',
  'colgroup',
  'col',
]);
const REDACTED_REPLACED_TAGS = new Set([
  'canvas',
  'img',
  'svg',
  'video',
  'audio',
  'iframe',
  'object',
  'embed',
]);
const REDACT_BOX_PROPS = [
  'display',
  'box-sizing',
  'width',
  'height',
  'min-width',
  'min-height',
  'max-width',
  'max-height',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border-top-width',
  'border-top-style',
  'border-top-color',
  'border-right-width',
  'border-right-style',
  'border-right-color',
  'border-bottom-width',
  'border-bottom-style',
  'border-bottom-color',
  'border-left-width',
  'border-left-style',
  'border-left-color',
  'border-radius',
  'background-color',
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'text-align',
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'align-self',
  'justify-self',
  'grid-column',
  'grid-row',
  'vertical-align',
  'overflow',
] as const;

/**
 * Captures a PNG screenshot of the visible viewport using a zero-dependency SVG `<foreignObject>`
 * → `data:image/svg+xml` `Image` → `<canvas>` → `toDataURL('image/png')` pipeline (the same
 * technique used by `qits-landing-app`'s `ImageRasters.draw`, avoiding Chromium's blob-URL canvas
 * tainting).
 *
 * Best-effort: if rendering fails (unsupported environment, tainted canvas, decode error), warns
 * and returns `undefined` rather than aborting capture.
 */
export async function captureScreenshot(
  doc: Document,
  frozenBodyHtml?: string,
): Promise<CaptureScreenshot | undefined> {
  const view = doc.defaultView;
  if (!view || !doc.body) {
    return undefined;
  }
  const width = Math.round(view.innerWidth);
  const height = Math.round(view.innerHeight);
  if (width <= 0 || height <= 0) {
    return undefined;
  }
  try {
    const html = frozenBodyHtml ?? freezeDocument(doc)?.html;
    if (!html) {
      return undefined;
    }
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const root = parsed.documentElement;
    const svg = doc.implementation.createDocument(SVG_NS, 'svg').documentElement;
    for (const { name, value } of Array.from(doc.documentElement.attributes)) {
      if (name === 'xmlns') {
        continue;
      }
      try {
        svg.setAttribute(name, value);
      } catch {
        // Skip attributes invalid in XML/SVG context.
      }
    }
    svg.setAttribute('width', `${width}`);
    svg.setAttribute('height', `${height}`);
    const holder = svg.appendChild(svg.ownerDocument.createElementNS(SVG_NS, 'foreignObject'));
    holder.setAttribute('width', '100%');
    holder.setAttribute('height', '100%');
    const importedRoot = svg.ownerDocument.importNode(root, true);
    const scrollX = view.scrollX || 0;
    const scrollY = view.scrollY || 0;
    if (scrollX !== 0 || scrollY !== 0) {
      const body = importedRoot.querySelector('body');
      if (body) {
        // Keep promoted `position: fixed` popovers pinned to viewport coordinates when `body`
        // receives a scroll-offset `transform` (which would otherwise become their fixed CB).
        for (const child of Array.from(body.children)) {
          if (child.hasAttribute('data-qits-pickable')) {
            importedRoot.appendChild(child);
          }
        }
        for (const el of Array.from(body.querySelectorAll('[data-qits-pickable]'))) {
          if (
            !el.parentElement?.closest('[data-qits-pickable]') &&
            /(?:^|;)\s*position\s*:\s*fixed\b/i.test(el.getAttribute('style') ?? '')
          ) {
            importedRoot.appendChild(el);
          }
        }
        const existing = body.getAttribute('style') ?? '';
        const sep = existing && !existing.trimEnd().endsWith(';') ? '; ' : '';
        body.setAttribute(
          'style',
          `${existing}${sep}transform: translate(${-scrollX}px, ${-scrollY}px); transform-origin: 0 0;`,
        );
      }
    }
    holder.appendChild(importedRoot);

    const serialized = new XMLSerializer().serializeToString(svg);
    const image = doc.createElement('img');
    // A `data:` URL, not an object URL: Chromium taints the canvas for a `foreignObject` from a blob.
    image.src = `data:image/svg+xml,${encodeURIComponent(serialized)}`;
    await image.decode();

    const canvas = doc.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return undefined;
    }
    const rootBg = view.getComputedStyle(doc.documentElement).backgroundColor;
    if (rootBg && rootBg !== 'rgba(0, 0, 0, 0)' && rootBg !== 'transparent') {
      ctx.fillStyle = rootBg;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(image, 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    if (!dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
      return undefined;
    }
    const dataBase64 = dataUrl.slice(PNG_DATA_URL_PREFIX.length);
    if (!dataBase64) {
      return undefined;
    }
    return { mimeType: 'image/png', dataBase64, width, height };
  } catch (err) {
    console.warn('qits capture: screenshot rendering failed, continuing without screenshot', err);
    return undefined;
  }
}

/**
 * Captures an element-only PNG screenshot (never the whole viewport) by cloning the full document
 * with its active stylesheets and root theme attributes, isolating visibility strictly to `element`
 * (while honoring `data-qits-capture-redact`, `position: sticky`, scrolled containers, tables, and
 * inline SVGs without mutating the live DOM), and cropping the `<foreignObject>` render strictly to
 * `element`'s bounds over its nearest non-transparent ancestor backdrop.
 *
 * Best-effort: returns `undefined` when the element has zero size or rendering/canvas export fails.
 */
export async function captureElementScreenshot(
  element: Element,
  options?: { maxBytes?: number },
): Promise<QitsElementScreenshot | undefined> {
  const doc = element.ownerDocument;
  const view = doc?.defaultView;
  if (!view || !doc.body || !doc.documentElement) {
    return undefined;
  }
  const rect = element.getBoundingClientRect();
  if (
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top)
  ) {
    return undefined;
  }
  const rawWidth = Math.ceil(rect.width);
  const rawHeight = Math.ceil(rect.height);
  if (rawWidth <= 0 || rawHeight <= 0) {
    return undefined;
  }
  const cssWidth = Math.min(rawWidth, MAX_ELEMENT_EDGE_PX);
  const cssHeight = Math.min(rawHeight, MAX_ELEMENT_EDGE_PX);
  const vw = Math.max(1, Math.round(view.innerWidth));
  const vh = Math.max(1, Math.round(view.innerHeight));
  const svgW = Math.max(vw, cssWidth);
  const svgH = Math.max(vh, cssHeight);

  try {
    const svgDoc = doc.implementation.createDocument(SVG_NS, 'svg');
    const svg = svgDoc.documentElement;
    for (const { name, value } of Array.from(doc.documentElement.attributes)) {
      if (name === 'xmlns') {
        continue;
      }
      try {
        svg.setAttribute(name, value);
      } catch {
        // Skip attributes invalid in XML/SVG context.
      }
    }
    svg.setAttribute('width', `${svgW}`);
    svg.setAttribute('height', `${svgH}`);

    const chain: Element[] = [];
    const chainStyles: CSSStyleDeclaration[] = [];
    for (let cur: Element | null = element; cur; cur = cur.parentElement) {
      chain.push(cur);
      chainStyles.push(view.getComputedStyle(cur));
    }
    const targetAncestors = new Set<Element>(chain.slice(1));
    const targetRedacted = element.closest(REDACT_SELECTOR) !== null;

    const clonedByOrig = new Map<Element, Element>();
    const clonedHtml = cloneElementTree(doc.documentElement, {
      doc,
      view,
      svgDoc,
      target: element,
      targetAncestors,
      targetRedacted,
      clonedByOrig,
      insideTarget: false,
    });
    if (!clonedHtml || !clonedByOrig.has(element)) {
      return undefined;
    }

    const { cropX, cropY, hasUncontain } = applyScrollAndStickyAdjustments({
      doc,
      view,
      rect,
      chain,
      chainStyles,
      clonedByOrig,
      clonedHtml,
      vw,
      cssWidth,
    });

    let drawSrcX = cropX;
    let drawSrcY = cropY;
    const fitsInSvg =
      cropX >= 0 && cropY >= 0 && cropX + cssWidth <= svgW && cropY + cssHeight <= svgH;
    if (!fitsInSvg) {
      clonedHtml.removeAttribute(ATTR_UNCONTAIN);
      appendInlineStyle(
        clonedHtml,
        `transform: translate(${-cropX}px, ${-cropY}px) !important; transform-origin: 0 0 !important;`,
      );
      drawSrcX = 0;
      drawSrcY = 0;
    }

    let head = Array.from(clonedHtml.children).find((c) => c.localName.toLowerCase() === 'head');
    if (!head) {
      head = svgDoc.createElementNS(XHTML_NS, 'head');
      clonedHtml.insertBefore(head, clonedHtml.firstChild);
    }

    const pageCss = collectDocumentCss(doc);
    if (pageCss) {
      const pageStyle = svgDoc.createElementNS(XHTML_NS, 'style');
      pageStyle.textContent = pageCss;
      head.appendChild(pageStyle);
    }

    const isolationStyle = svgDoc.createElementNS(XHTML_NS, 'style');
    isolationStyle.textContent = buildIsolationCss(
      element === doc.documentElement || element === doc.body,
      hasUncontain,
    );
    head.appendChild(isolationStyle);

    const holder = svg.appendChild(svgDoc.createElementNS(SVG_NS, 'foreignObject'));
    holder.setAttribute('width', '100%');
    holder.setAttribute('height', '100%');
    holder.appendChild(clonedHtml);

    const serialized = new XMLSerializer().serializeToString(svg);
    const image = doc.createElement('img');
    // A `data:` URL, not an object URL: Chromium taints the canvas for a `foreignObject` from a blob.
    image.src = `data:image/svg+xml,${encodeURIComponent(serialized)}`;
    await image.decode();

    const dpr = Math.min(view.devicePixelRatio || 1, 2);
    const canvas = doc.createElement('canvas');
    canvas.width = Math.max(1, Math.round(cssWidth * dpr));
    canvas.height = Math.max(1, Math.round(cssHeight * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return undefined;
    }
    ctx.scale(dpr, dpr);

    const backdropLayers = collectBackdropColors(element, view);
    for (const bg of backdropLayers) {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, cssWidth, cssHeight);
    }
    ctx.drawImage(image, drawSrcX, drawSrcY, cssWidth, cssHeight, 0, 0, cssWidth, cssHeight);

    const dataUrl = canvas.toDataURL('image/png');
    if (!dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
      return undefined;
    }
    const dataBase64 = dataUrl.slice(PNG_DATA_URL_PREFIX.length);
    if (!dataBase64) {
      return undefined;
    }
    const { color: backdropColor, rgb: backdropRgb } = resolveBackdropColor(backdropLayers, doc);
    const colorScheme = resolveColorScheme(element, view, backdropRgb);
    const html = buildFrozenElementHtml(element, {
      maxBytes: options?.maxBytes,
      backdropColor,
      colorScheme,
    });
    return {
      mimeType: 'image/png',
      dataBase64,
      blob: base64ToBlob(dataBase64, 'image/png'),
      width: cssWidth,
      height: cssHeight,
      tag: element.tagName.toLowerCase(),
      selector: selectorFor(element),
      url: view.location?.href ?? doc.URL ?? '',
      ...(html !== undefined ? { html } : {}),
      backdropColor,
      colorScheme,
    };
  } catch (err) {
    console.warn('qits capture: element screenshot rendering failed', err);
    return undefined;
  }
}

interface CloneTreeContext {
  doc: Document;
  view: Window;
  svgDoc: XMLDocument;
  target: Element;
  targetAncestors: ReadonlySet<Element>;
  targetRedacted: boolean;
  clonedByOrig: Map<Element, Element>;
  insideTarget: boolean;
}

function cloneElementTree(orig: Element, ctx: CloneTreeContext): Element | null {
  const isTarget = orig === ctx.target;
  const isAncestor = ctx.targetAncestors.has(orig);
  if (!isTarget && !isAncestor && shouldDropElement(orig)) {
    return null;
  }

  const isRedacted = isTarget ? ctx.targetRedacted : orig.hasAttribute(DATA_QITS_CAPTURE_REDACT);
  if (isRedacted && !isAncestor) {
    const redactedClone = createRedactedClone(orig, ctx.svgDoc, ctx.view);
    if (isTarget) {
      redactedClone.setAttribute(ATTR_TARGET, '');
      ctx.clonedByOrig.set(orig, redactedClone);
    }
    return redactedClone;
  }

  const tag = orig.localName.toLowerCase();
  const inTargetSubtree = ctx.insideTarget || isTarget;

  if (inTargetSubtree && tag === 'canvas') {
    const imgClone = snapshotCanvasElement(orig as HTMLCanvasElement, ctx.svgDoc);
    if (imgClone) {
      if (isTarget) {
        imgClone.setAttribute(ATTR_TARGET, '');
        ctx.clonedByOrig.set(orig, imgClone);
      } else if (ctx.insideTarget) {
        markDescendantVisibility(orig, imgClone, ctx.view);
      }
      return imgClone;
    }
  }

  const clone = ctx.svgDoc.createElementNS(orig.namespaceURI || XHTML_NS, orig.localName);
  if (isRedacted) {
    // Redacted ancestor of `target`: keep layout-bearing attributes so `target` stays in its exact
    // box, while stripping sensitive attributes; `target` itself is redacted when reached.
    copySafeAncestorAttributes(orig, clone);
  } else {
    copyAttributes(orig, clone);
  }

  if (isTarget) {
    clone.setAttribute(ATTR_TARGET, '');
  }
  if (isTarget || isAncestor) {
    ctx.clonedByOrig.set(orig, clone);
  }
  if (ctx.insideTarget) {
    markDescendantVisibility(orig, clone, ctx.view);
  }

  if (inTargetSubtree) {
    if (tag === 'textarea') {
      clone.textContent = sanitizeXmlText((orig as HTMLTextAreaElement).value);
      return clone;
    }
    reflectLiveElementState(orig, clone, ctx.doc);
    if (tag === 'canvas') {
      return clone;
    }
  }

  const childCtx: CloneTreeContext = inTargetSubtree ? { ...ctx, insideTarget: true } : ctx;

  for (let child = orig.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) {
      const childEl = child as Element;
      if (isRedacted && childEl !== ctx.target && !ctx.targetAncestors.has(childEl)) {
        // Non-target sibling inside a redacted ancestor: preserve box dimensions without secrets.
        clone.appendChild(createRedactedClone(childEl, ctx.svgDoc, ctx.view));
      } else {
        const clonedChild = cloneElementTree(childEl, childCtx);
        if (clonedChild) {
          clone.appendChild(clonedChild);
        }
      }
    } else if (child.nodeType === 3 && !isRedacted) {
      const text = sanitizeXmlText(child.nodeValue ?? '');
      if (text) {
        clone.appendChild(ctx.svgDoc.createTextNode(text));
      }
    }
  }

  return clone;
}

function shouldDropElement(el: Element): boolean {
  if (el.hasAttribute('data-qits-pick-overlay')) {
    return true;
  }
  const tag = el.localName.toLowerCase();
  if (tag === 'script' || tag === 'noscript' || tag === 'style') {
    return true;
  }
  if (tag === 'link') {
    const rels = (el.getAttribute('rel') ?? '').toLowerCase().trim().split(/\s+/);
    return rels.some((r) => DROPPED_LINK_RELS.has(r));
  }
  return false;
}

function copyAttributes(orig: Element, clone: Element): void {
  for (const attr of Array.from(orig.attributes)) {
    try {
      if (attr.namespaceURI) {
        clone.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
      } else {
        clone.setAttribute(attr.name, attr.value);
      }
    } catch {
      // Skip attributes invalid in XML context.
    }
  }
}

function copySafeAncestorAttributes(orig: Element, clone: Element): void {
  for (const name of ['class', 'style', 'id', 'dir', 'lang', 'role']) {
    const val = orig.getAttribute(name);
    if (val !== null) {
      try {
        clone.setAttribute(name, val);
      } catch {
        // Skip invalid XML attributes.
      }
    }
  }
  clone.setAttribute(DATA_QITS_CAPTURE_REDACT, '');
}

function createRedactedClone(orig: Element, svgDoc: XMLDocument, view: Window): Element {
  const tag = orig.localName.toLowerCase();
  const isReplaced = REDACTED_REPLACED_TAGS.has(tag);
  const clone = isReplaced
    ? svgDoc.createElementNS(XHTML_NS, 'span')
    : svgDoc.createElementNS(orig.namespaceURI || XHTML_NS, orig.localName);
  clone.setAttribute(DATA_QITS_CAPTURE_REDACT, '');

  const computed = view.getComputedStyle(orig);
  const decls: string[] = [];
  for (const prop of REDACT_BOX_PROPS) {
    let val = computed.getPropertyValue(prop);
    if (!val) {
      continue;
    }
    if (prop === 'display' && isReplaced && val === 'inline') {
      val = 'inline-block';
    }
    decls.push(`${prop}: ${val}`);
  }
  if (decls.length > 0) {
    clone.setAttribute('style', decls.join('; '));
  }

  if (tag === 'input') {
    const type = orig.getAttribute('type');
    if (type && type.toLowerCase() !== 'image') {
      clone.setAttribute('type', type);
    }
    clone.setAttribute('value', REDACTED_PLACEHOLDER);
  } else {
    clone.textContent = REDACTED_PLACEHOLDER;
  }
  return clone;
}

function markDescendantVisibility(orig: Element, clone: Element, view: Window): void {
  const vis = view.getComputedStyle(orig).visibility;
  if (vis === 'hidden') {
    clone.setAttribute(ATTR_HIDDEN, '');
  } else if (vis === 'collapse') {
    clone.setAttribute(ATTR_COLLAPSED, '');
  }
}

function snapshotCanvasElement(orig: HTMLCanvasElement, svgDoc: XMLDocument): Element | null {
  try {
    const dataUrl = orig.toDataURL('image/png');
    const img = svgDoc.createElementNS(XHTML_NS, 'img');
    copyAttributes(orig, img);
    img.setAttribute('src', dataUrl);
    return img;
  } catch {
    return null;
  }
}

function reflectLiveElementState(orig: Element, clone: Element, doc: Document): void {
  const tag = orig.localName.toLowerCase();
  if (tag === 'input') {
    const input = orig as HTMLInputElement;
    clone.setAttribute('value', input.value);
    if (input.checked) {
      clone.setAttribute('checked', '');
    } else {
      clone.removeAttribute('checked');
    }
  } else if (tag === 'option') {
    if ((orig as HTMLOptionElement).selected) {
      clone.setAttribute('selected', '');
    } else {
      clone.removeAttribute('selected');
    }
  } else if (tag === 'details' || tag === 'dialog') {
    if ((orig as HTMLDetailsElement | HTMLDialogElement).open) {
      clone.setAttribute('open', '');
    } else {
      clone.removeAttribute('open');
    }
  } else if (tag === 'img') {
    const img = orig as HTMLImageElement;
    const src = img.currentSrc || img.getAttribute('src') || '';
    if (
      img.complete &&
      img.naturalWidth > 0 &&
      img.naturalHeight > 0 &&
      src &&
      !src.startsWith('data:')
    ) {
      try {
        const tmp = doc.createElement('canvas');
        tmp.width = img.naturalWidth;
        tmp.height = img.naturalHeight;
        const tctx = tmp.getContext('2d');
        if (tctx) {
          tctx.drawImage(img, 0, 0);
          clone.setAttribute('src', tmp.toDataURL('image/png'));
          clone.removeAttribute('srcset');
        }
      } catch {
        // Cross-origin tainted image; keep original attribute.
      }
    }
  }
}

interface ScrollAdjustmentInput {
  doc: Document;
  view: Window;
  rect: DOMRect;
  chain: readonly Element[];
  chainStyles: readonly CSSStyleDeclaration[];
  clonedByOrig: ReadonlyMap<Element, Element>;
  clonedHtml: Element;
  vw: number;
  cssWidth: number;
}

function applyScrollAndStickyAdjustments(input: ScrollAdjustmentInput): {
  cropX: number;
  cropY: number;
  hasUncontain: boolean;
} {
  const { doc, view, rect, chain, chainStyles, clonedByOrig, clonedHtml, vw, cssWidth } = input;
  const scrollingEl = doc.scrollingElement ?? doc.documentElement;

  const hasFixedCBAbove: boolean[] = new Array<boolean>(chain.length).fill(false);
  let seenFixedCB = false;
  for (let i = chain.length - 1; i >= 0; i--) {
    hasFixedCBAbove[i] = seenFixedCB;
    if (establishesFixedContainingBlock(chainStyles[i])) {
      seenFixedCB = true;
    }
  }

  let fixedStopIdx = chain.length - 1;
  for (let i = 0; i < chain.length; i++) {
    if (chainStyles[i].position === 'fixed' && !hasFixedCBAbove[i]) {
      fixedStopIdx = i;
      break;
    }
  }

  const scrollOf = (idx: number): { left: number; top: number } => {
    const el = chain[idx];
    if (el === scrollingEl) {
      return { left: view.scrollX || el.scrollLeft || 0, top: view.scrollY || el.scrollTop || 0 };
    }
    return { left: el.scrollLeft || 0, top: el.scrollTop || 0 };
  };

  let stickyIdx = -1;
  for (let i = 0; i <= fixedStopIdx; i++) {
    if (
      chainStyles[i].position === 'sticky' &&
      !TABLE_INTERNAL_TAGS.has(chain[i].localName.toLowerCase())
    ) {
      for (let j = i + 1; j <= fixedStopIdx; j++) {
        const s = scrollOf(j);
        if (s.left !== 0 || s.top !== 0) {
          stickyIdx = i;
          break;
        }
      }
      if (stickyIdx >= 0) {
        break;
      }
    }
  }

  let totalScrollLeft = 0;
  let totalScrollTop = 0;
  let hasUncontain = false;

  // Match the live layout viewport width when a classic root scrollbar narrows `<html>`.
  const docClientW = doc.documentElement.clientWidth;
  if (
    stickyIdx === -1 &&
    docClientW > 0 &&
    docClientW < vw &&
    cssWidth <= docClientW &&
    chain[0] !== doc.documentElement
  ) {
    appendInlineStyle(
      clonedHtml,
      `width: ${docClientW}px !important; box-sizing: border-box !important;`,
    );
  }

  if (stickyIdx >= 0) {
    const stickyOrig = chain[stickyIdx];
    const stickyClone = clonedByOrig.get(stickyOrig);
    if (stickyClone) {
      const kRect = stickyOrig.getBoundingClientRect();
      appendInlineStyle(
        stickyClone,
        `position: fixed !important; left: ${kRect.left}px !important; top: ${kRect.top}px !important; right: auto !important; bottom: auto !important; width: ${kRect.width}px !important; height: ${kRect.height}px !important; margin: 0 !important; box-sizing: border-box !important;`,
      );
      for (let j = stickyIdx + 1; j < chain.length; j++) {
        const ancClone = clonedByOrig.get(chain[j]);
        if (ancClone) {
          ancClone.setAttribute(ATTR_UNCONTAIN, '');
          hasUncontain = true;
        }
      }
    }

    // Also handle any scrolled containers strictly below the pinned sticky ancestor (or the sticky
    // element itself when capturing a descendant inside it).
    let lowestScrolledBelow = -1;
    for (let j = 1; j <= stickyIdx; j++) {
      const s = scrollOf(j);
      if (s.left !== 0 || s.top !== 0) {
        totalScrollLeft += s.left;
        totalScrollTop += s.top;
        if (lowestScrolledBelow === -1) {
          lowestScrolledBelow = j;
        }
        const clone = clonedByOrig.get(chain[j]);
        if (clone) {
          unclipPreservingGutter(chain[j], clone, chainStyles[j]);
        }
      } else if (lowestScrolledBelow !== -1 && isClippingOverflow(chainStyles[j])) {
        const clone = clonedByOrig.get(chain[j]);
        if (clone) {
          unclipPreservingGutter(chain[j], clone, chainStyles[j]);
        }
      }
    }

    return {
      cropX: rect.left + totalScrollLeft,
      cropY: rect.top + totalScrollTop,
      hasUncontain,
    };
  }

  let lowestScrolledInner = -1;
  for (let j = 1; j <= fixedStopIdx; j++) {
    const s = scrollOf(j);
    if (s.left !== 0 || s.top !== 0) {
      totalScrollLeft += s.left;
      totalScrollTop += s.top;
      if (chain[j] !== scrollingEl) {
        if (lowestScrolledInner === -1) {
          lowestScrolledInner = j;
        }
        const clone = clonedByOrig.get(chain[j]);
        if (clone) {
          unclipPreservingGutter(chain[j], clone, chainStyles[j]);
        }
      }
    }
  }

  if (lowestScrolledInner !== -1) {
    for (let j = lowestScrolledInner + 1; j < chain.length; j++) {
      if (!isClippingOverflow(chainStyles[j])) {
        continue;
      }
      const clone = clonedByOrig.get(chain[j]);
      if (!clone) {
        continue;
      }
      if (chain[j] === doc.documentElement) {
        appendInlineStyle(clone, 'overflow: visible !important;');
      } else {
        unclipPreservingGutter(chain[j], clone, chainStyles[j]);
      }
    }
  }

  return {
    cropX: rect.left + totalScrollLeft,
    cropY: rect.top + totalScrollTop,
    hasUncontain,
  };
}

function isClippingOverflow(style: CSSStyleDeclaration): boolean {
  return (
    (style.overflowX !== '' && style.overflowX !== 'visible') ||
    (style.overflowY !== '' && style.overflowY !== 'visible')
  );
}

function unclipPreservingGutter(orig: Element, cloned: Element, style: CSSStyleDeclaration): void {
  const htmlEl = orig as HTMLElement;
  const borderLeft = parseFloat(style.borderLeftWidth) || 0;
  const borderRight = parseFloat(style.borderRightWidth) || 0;
  const borderTop = parseFloat(style.borderTopWidth) || 0;
  const borderBottom = parseFloat(style.borderBottomWidth) || 0;
  const scrollbarW =
    typeof htmlEl.offsetWidth === 'number' && typeof htmlEl.clientWidth === 'number'
      ? Math.max(0, htmlEl.offsetWidth - htmlEl.clientWidth - borderLeft - borderRight)
      : 0;
  const scrollbarH =
    typeof htmlEl.offsetHeight === 'number' && typeof htmlEl.clientHeight === 'number'
      ? Math.max(0, htmlEl.offsetHeight - htmlEl.clientHeight - borderTop - borderBottom)
      : 0;

  let extra = 'overflow: visible !important;';
  if (style.minWidth === 'auto') {
    extra += ' min-width: 0 !important;';
  }
  if (style.minHeight === 'auto') {
    extra += ' min-height: 0 !important;';
  }
  if (scrollbarW > 0.5) {
    const isRtl = style.direction === 'rtl';
    const padProp = isRtl ? 'padding-left' : 'padding-right';
    const currentPad = parseFloat(isRtl ? style.paddingLeft : style.paddingRight) || 0;
    extra += ` ${padProp}: ${currentPad + scrollbarW}px !important;`;
  }
  if (scrollbarH > 0.5) {
    const currentPadBottom = parseFloat(style.paddingBottom) || 0;
    extra += ` padding-bottom: ${currentPadBottom + scrollbarH}px !important;`;
  }
  appendInlineStyle(cloned, extra);
}

function establishesFixedContainingBlock(style: CSSStyleDeclaration): boolean {
  if (
    (style.transform && style.transform !== 'none') ||
    (style.perspective && style.perspective !== 'none') ||
    (style.filter && style.filter !== 'none')
  ) {
    return true;
  }
  const backdropFilter = style.getPropertyValue('backdrop-filter');
  if (backdropFilter && backdropFilter !== 'none') {
    return true;
  }
  for (const prop of ['translate', 'rotate', 'scale']) {
    const v = style.getPropertyValue(prop);
    if (v && v !== 'none') {
      return true;
    }
  }
  const contain = style.getPropertyValue('contain');
  if (contain && /\b(?:paint|layout|strict|content)\b/.test(contain)) {
    return true;
  }
  const willChange = style.getPropertyValue('will-change');
  if (willChange && /\b(?:transform|perspective|filter|backdrop-filter)\b/.test(willChange)) {
    return true;
  }
  return false;
}

function collectDocumentCss(doc: Document): string {
  const sheets: CSSStyleSheet[] = [...Array.from(doc.styleSheets)];
  const adopted = (doc as Document & { adoptedStyleSheets?: readonly CSSStyleSheet[] })
    .adoptedStyleSheets;
  if (adopted) {
    sheets.push(...adopted);
  }
  const visited = new Set<CSSStyleSheet>();
  const parts: string[] = [];
  for (const sheet of sheets) {
    if (sheet.disabled) {
      continue;
    }
    const text = serializeStyleSheet(sheet, visited);
    if (text) {
      parts.push(text);
    }
  }
  return parts.join('\n');
}

function serializeStyleSheet(sheet: CSSStyleSheet, visited: Set<CSSStyleSheet>): string {
  if (visited.has(sheet)) {
    return '';
  }
  visited.add(sheet);
  let rules: CSSRuleList;
  try {
    rules = sheet.cssRules;
  } catch {
    return '';
  }
  const parts: string[] = [];
  for (const rule of Array.from(rules)) {
    if (rule.type === CSS_IMPORT_RULE) {
      const importRule = rule as CSSImportRule & {
        layerName?: string | null;
        supportsText?: string | null;
      };
      const importedSheet = importRule.styleSheet;
      if (!importedSheet || importedSheet.disabled) {
        continue;
      }
      let imported = serializeStyleSheet(importedSheet, visited);
      if (!imported) {
        continue;
      }
      const ruleMedia = importRule.media?.mediaText?.trim();
      const sheetMedia = importedSheet.media?.mediaText?.trim();
      if (ruleMedia && ruleMedia !== 'all' && ruleMedia !== sheetMedia) {
        imported = `@media ${ruleMedia} {\n${imported}\n}`;
      }
      if (importRule.supportsText) {
        imported = `@supports ${importRule.supportsText} {\n${imported}\n}`;
      }
      if (importRule.layerName !== null && importRule.layerName !== undefined) {
        imported = importRule.layerName
          ? `@layer ${importRule.layerName} {\n${imported}\n}`
          : `@layer {\n${imported}\n}`;
      }
      parts.push(imported);
    } else {
      parts.push(rule.cssText);
    }
  }
  let css = parts.join('\n');
  if (!css) {
    return '';
  }
  const mediaText = sheet.media?.mediaText?.trim();
  if (mediaText && mediaText !== 'all') {
    css = `@media ${mediaText} {\n${css}\n}`;
  }
  return css;
}

function buildIsolationCss(isRootOrBody: boolean, hasUncontain: boolean): string {
  const rules = [
    'html, html *, html::before, html::after, html *::before, html *::after { visibility: hidden !important; }',
  ];
  if (!isRootOrBody) {
    rules.push('html, body { background: transparent !important; }');
  }
  rules.push(
    `[${ATTR_TARGET}], [${ATTR_TARGET}] *, [${ATTR_TARGET}]::before, [${ATTR_TARGET}]::after, [${ATTR_TARGET}] *::before, [${ATTR_TARGET}] *::after { visibility: visible !important; }`,
    `[${ATTR_HIDDEN}], [${ATTR_HIDDEN}]::before, [${ATTR_HIDDEN}]::after { visibility: hidden !important; }`,
    `[${ATTR_COLLAPSED}], [${ATTR_COLLAPSED}]::before, [${ATTR_COLLAPSED}]::after { visibility: collapse !important; }`,
    `[${DATA_QITS_CAPTURE_REDACT}]::before, [${DATA_QITS_CAPTURE_REDACT}]::after { content: none !important; }`,
  );
  if (hasUncontain) {
    rules.push(
      `[${ATTR_UNCONTAIN}] { transform: none !important; translate: none !important; rotate: none !important; scale: none !important; filter: none !important; backdrop-filter: none !important; perspective: none !important; contain: none !important; will-change: auto !important; clip-path: none !important; mask: none !important; -webkit-mask: none !important; overflow: visible !important; }`,
    );
  }
  return rules.join('\n');
}

function appendInlineStyle(el: Element, declaration: string): void {
  const existing = el.getAttribute('style') ?? '';
  const sep = existing && !existing.trimEnd().endsWith(';') ? '; ' : '';
  el.setAttribute('style', `${existing}${sep}${declaration}`);
}

function sanitizeXmlText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd)
    ) {
      out += text[i];
    }
  }
  return out;
}

function collectBackdropColors(element: Element, view: Window): string[] {
  const layers: string[] = [];
  let cur: Element | null = element.parentElement;
  while (cur) {
    const bg = view.getComputedStyle(cur).backgroundColor;
    const alpha = parseColorAlpha(bg);
    if (bg && alpha > 0) {
      layers.push(bg);
      if (alpha >= 1) {
        return layers.reverse();
      }
    }
    cur = cur.parentElement;
  }
  layers.push('#ffffff');
  return layers.reverse();
}

function parseColorAlpha(color: string | null | undefined): number {
  if (!color) {
    return 0;
  }
  const normalized = color.trim().toLowerCase();
  if (normalized === 'transparent') {
    return 0;
  }
  const fnMatch = /^([a-z-]+)\((.+)\)$/.exec(normalized);
  if (fnMatch) {
    const fnName = fnMatch[1];
    const inner = fnMatch[2];
    const slashIdx = inner.lastIndexOf('/');
    if (slashIdx !== -1) {
      const raw = inner.slice(slashIdx + 1).trim();
      const val = parseFloat(raw);
      if (Number.isFinite(val)) {
        return raw.endsWith('%') ? val / 100 : val;
      }
      return 0;
    }
    if (fnName === 'rgb' || fnName === 'rgba' || fnName === 'hsl' || fnName === 'hsla') {
      const parts = inner.split(',');
      if (parts.length === 4) {
        const raw = parts[3].trim();
        const val = parseFloat(raw);
        if (Number.isFinite(val)) {
          return raw.endsWith('%') ? val / 100 : val;
        }
        return 0;
      }
    }
  }
  return 1;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function buildFrozenElementHtml(
  element: Element,
  options: {
    maxBytes?: number;
    backdropColor: string;
    colorScheme: 'light' | 'dark';
  },
): string | undefined {
  const maxBytes =
    options.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.min(Math.floor(options.maxBytes), MAX_ELEMENT_HTML_BYTES)
      : Math.min(DEFAULT_MAX_DOM_BYTES, MAX_ELEMENT_HTML_BYTES);

  const headPrefix =
    `<!doctype html><html style="color-scheme: ${options.colorScheme};">` +
    `<head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:${options.backdropColor};}</style></head>`;
  const suffix = '</body></html>';
  const encoder = new TextEncoder();
  const wrapperBytes = encoder.encode(`${headPrefix}<body>${suffix}`).length;
  const freezeBudget = Math.max(0, maxBytes - wrapperBytes);
  if (freezeBudget <= 0) {
    return undefined;
  }

  const frozen = freezeElementClone(element, { maxBytes: freezeBudget });
  if (!frozen) {
    return undefined;
  }
  if (!sanitizeFrozenElementClone(frozen.element)) {
    return undefined;
  }
  const { bodyStyle, bodyHtml } = serializeFrozenElementForBody(frozen.element);
  const openBody = bodyStyle ? `<body style="${escapeHtmlAttr(bodyStyle)}">` : '<body>';
  const html = `${headPrefix}${openBody}${bodyHtml}${suffix}`;
  if (encoder.encode(html).length > MAX_ELEMENT_HTML_BYTES) {
    return undefined;
  }
  return html;
}

function sanitizeFrozenElementClone(root: Element): boolean {
  if (BLOCKED_HTML_TAGS.has(root.localName.toLowerCase())) {
    return false;
  }
  sanitizeElementNode(root, true);
  return true;
}

function sanitizeElementNode(el: Element, isRoot: boolean): void {
  if (!isRoot && BLOCKED_HTML_TAGS.has(el.localName.toLowerCase())) {
    el.remove();
    return;
  }
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    const local = attr.localName.toLowerCase();
    if (
      name.startsWith('on') ||
      local.startsWith('on') ||
      name === 'srcdoc' ||
      local === 'srcdoc'
    ) {
      removeAttributeEverywhere(el, attr);
      continue;
    }
    if (name === 'srcset' || local === 'srcset') {
      if (!isSafeSrcset(attr.value)) {
        removeAttributeEverywhere(el, attr);
      }
      continue;
    }
    if (URL_ATTRIBUTES.has(name) || URL_ATTRIBUTES.has(local)) {
      if (!isSafeSnapshotUrl(attr.value)) {
        removeAttributeEverywhere(el, attr);
      }
      continue;
    }
    if (name === 'style') {
      const sanitized = sanitizeInlineStyle(attr.value);
      if (sanitized) {
        el.setAttribute('style', sanitized);
      } else {
        el.removeAttribute('style');
      }
    }
  }
  for (const child of Array.from(el.children)) {
    sanitizeElementNode(child, false);
  }
}

function removeAttributeEverywhere(el: Element, attr: Attr): void {
  if (attr.namespaceURI) {
    el.removeAttributeNS(attr.namespaceURI, attr.localName);
  }
  el.removeAttribute(attr.name);
}

function isSafeSnapshotUrl(raw: string): boolean {
  // Strip ASCII control characters and whitespace that browsers ignore inside URI schemes.
  let compact = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) > 0x20) {
      compact += raw[i];
    }
  }
  if (!compact) {
    return false;
  }
  const lower = compact.toLowerCase();
  if (lower.startsWith('#')) {
    return true;
  }
  return (
    /^data:image\/(?:png|jpeg|webp|gif);/.test(lower) || /^data:font\/[a-z0-9.+-]+;/.test(lower)
  );
}

function isSafeSrcset(raw: string): boolean {
  let rest = raw.trim();
  if (!rest) {
    return false;
  }
  while (rest.length > 0) {
    const match = /^(data:[^,\s]+,[^\s,]+|[^\s,]+)(?:\s+[^\s,]+)?(?:\s*,\s*|$)/i.exec(rest);
    if (!match) {
      return false;
    }
    if (!isSafeSnapshotUrl(match[1])) {
      return false;
    }
    rest = rest.slice(match[0].length);
  }
  return true;
}

function sanitizeInlineStyle(raw: string): string {
  const decls = splitCssDeclarations(raw);
  const kept: string[] = [];
  for (const decl of decls) {
    const cleaned = stripCssComments(decl).trim();
    if (!cleaned) {
      continue;
    }
    if (
      /@import\b/i.test(cleaned) ||
      /expression\s*\(/i.test(cleaned) ||
      /-moz-binding\b/i.test(cleaned) ||
      /\b(?:javascript|vbscript)\s*:/i.test(cleaned)
    ) {
      continue;
    }
    const safeDecl = sanitizeCssUrls(cleaned);
    if (safeDecl !== null) {
      kept.push(safeDecl);
    }
  }
  return kept.join('; ');
}

function sanitizeCssUrls(decl: string): string | null {
  let out = '';
  let i = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  while (i < decl.length) {
    const ch = decl[i];
    if (escaped) {
      out += ch;
      escaped = false;
      i++;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      i++;
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    const urlHead = /^url\s*\(/i.exec(decl.slice(i));
    if (urlHead) {
      const start = i;
      let cursor = i + urlHead[0].length;
      let depth = 1;
      let innerQuote: '"' | "'" | null = null;
      let innerEscaped = false;
      while (cursor < decl.length && depth > 0) {
        const c = decl[cursor];
        if (innerEscaped) {
          innerEscaped = false;
        } else if (c === '\\') {
          innerEscaped = true;
        } else if (innerQuote) {
          if (c === innerQuote) {
            innerQuote = null;
          }
        } else if (c === '"' || c === "'") {
          innerQuote = c;
        } else if (c === '(') {
          depth++;
        } else if (c === ')') {
          depth--;
        }
        cursor++;
      }
      if (depth !== 0) {
        return null;
      }
      const rawInner = decl.slice(i + urlHead[0].length, cursor - 1).trim();
      const unquoted =
        (rawInner.startsWith('"') && rawInner.endsWith('"')) ||
        (rawInner.startsWith("'") && rawInner.endsWith("'"))
          ? rawInner.slice(1, -1)
          : rawInner;
      out += isSafeSnapshotUrl(unquoted) ? decl.slice(start, cursor) : 'none';
      i = cursor;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function splitCssDeclarations(css: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote: '"' | "'" | null = null;
  let parenDepth = 0;
  let escaped = false;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth--;
    } else if (ch === ';' && parenDepth === 0) {
      parts.push(css.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(css.slice(start));
  return parts;
}

function stripCssComments(css: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) {
        break;
      }
      i = end + 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function serializeFrozenElementForBody(el: Element): { bodyStyle?: string; bodyHtml: string } {
  if (el.namespaceURI === SVG_NS && el.localName !== 'svg') {
    return { bodyHtml: `<svg xmlns="${SVG_NS}">${el.outerHTML}</svg>` };
  }
  const tag = el.localName.toLowerCase();
  if (tag === 'td' || tag === 'th') {
    return { bodyHtml: `<table><tbody><tr>${el.outerHTML}</tr></tbody></table>` };
  }
  if (tag === 'tr') {
    if (el.children.length === 0 && el.hasAttribute(DATA_QITS_CAPTURE_REDACT)) {
      const cell = el.ownerDocument.createElement('td');
      cell.textContent = el.textContent ?? REDACTED_PLACEHOLDER;
      el.textContent = '';
      el.appendChild(cell);
    }
    return { bodyHtml: `<table><tbody>${el.outerHTML}</tbody></table>` };
  }
  if (TABLE_SECTION_TAGS.has(tag)) {
    return { bodyHtml: `<table>${el.outerHTML}</table>` };
  }
  if (tag === 'col') {
    return { bodyHtml: `<table><colgroup>${el.outerHTML}</colgroup></table>` };
  }
  if (tag === 'body') {
    return {
      bodyStyle: el.getAttribute('style') ?? undefined,
      bodyHtml: el.innerHTML,
    };
  }
  if (tag === 'html') {
    const body = Array.from(el.children).find((c) => c.localName.toLowerCase() === 'body');
    return {
      bodyStyle: body?.getAttribute('style') ?? undefined,
      bodyHtml: body ? body.innerHTML : el.innerHTML,
    };
  }
  return { bodyHtml: el.outerHTML };
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function resolveBackdropColor(
  backdropLayers: readonly string[],
  doc: Document,
): { color: string; rgb: [number, number, number] } {
  if (backdropLayers.length === 0) {
    return { color: '#ffffff', rgb: [255, 255, 255] };
  }
  if (backdropLayers.length === 1) {
    const single = backdropLayers[0].trim();
    const rgb = parseRgbColor(single);
    if (rgb && isSafeCssColorLiteral(single)) {
      return { color: single, rgb };
    }
  }
  try {
    const sample = doc.createElement('canvas');
    sample.width = 1;
    sample.height = 1;
    const sctx = sample.getContext('2d');
    if (sctx && typeof sctx.getImageData === 'function') {
      for (const layer of backdropLayers) {
        sctx.fillStyle = layer;
        sctx.fillRect(0, 0, 1, 1);
      }
      const data = sctx.getImageData(0, 0, 1, 1).data;
      if (data.length >= 4 && data[3] > 0) {
        const rgb: [number, number, number] = [data[0], data[1], data[2]];
        return { color: `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`, rgb };
      }
    }
  } catch {
    // Fall back to the base opaque layer below.
  }
  const base = backdropLayers[0].trim();
  const baseRgb = parseRgbColor(base);
  if (baseRgb && isSafeCssColorLiteral(base)) {
    return { color: base, rgb: baseRgb };
  }
  return { color: '#ffffff', rgb: [255, 255, 255] };
}

function isSafeCssColorLiteral(color: string): boolean {
  return (
    color.length > 0 && !/[;{}<>\\]|url\s*\(|@import|expression\s*\(|-moz-binding/i.test(color)
  );
}

function parseRgbColor(color: string): [number, number, number] | null {
  const normalized = color.trim().toLowerCase();
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(normalized);
  if (hexMatch) {
    const hex = hexMatch[1];
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      ];
    }
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }
  const rgbMatch =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*[\d.%]+)?\s*\)$/.exec(
      normalized,
    );
  if (rgbMatch) {
    return [
      Math.max(0, Math.min(255, Math.round(parseFloat(rgbMatch[1])))),
      Math.max(0, Math.min(255, Math.round(parseFloat(rgbMatch[2])))),
      Math.max(0, Math.min(255, Math.round(parseFloat(rgbMatch[3])))),
    ];
  }
  return null;
}

function resolveColorScheme(
  element: Element,
  view: Window,
  backdropRgb: readonly [number, number, number],
): 'light' | 'dark' {
  const computedScheme =
    view.getComputedStyle(element).getPropertyValue('color-scheme').trim().toLowerCase() ||
    view.getComputedStyle(element).colorScheme?.trim().toLowerCase() ||
    '';
  if (computedScheme) {
    const tokens = computedScheme.split(/\s+/).filter((t) => t !== 'only');
    const hasDark = tokens.includes('dark');
    const hasLight = tokens.includes('light');
    if (hasDark && !hasLight) {
      return 'dark';
    }
    if (hasLight && !hasDark) {
      return 'light';
    }
  }
  return relativeLuminance(backdropRgb[0], backdropRgb[1], backdropRgb[2]) < 0.179
    ? 'dark'
    : 'light';
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}
