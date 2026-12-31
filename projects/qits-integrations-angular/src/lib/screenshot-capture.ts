import type { CaptureScreenshot } from './capture-payload';
import { freezeDocument, freezeElementClone } from './document-freeze';
import { selectorFor } from './element-selector';
import type { QitsElementScreenshot } from './element-share';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const MAX_ELEMENT_EDGE_PX = 4096;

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
 * Captures an element-only PNG screenshot (never the whole viewport) by style-freezing `element`'s
 * subtree directly (preserving `<tr>`/`<td>`/`<th>` roots and strictly honoring
 * `data-qits-capture-redact` on both descendants and ancestors), rendering it inside a sized SVG
 * `<foreignObject>`, and rasterizing onto a `<canvas>` over the nearest non-transparent ancestor
 * background color.
 *
 * Best-effort: returns `undefined` when the element has zero size or rendering/canvas export fails.
 */
export async function captureElementScreenshot(
  element: Element,
  options?: { maxBytes?: number },
): Promise<QitsElementScreenshot | undefined> {
  const doc = element.ownerDocument;
  const view = doc?.defaultView;
  if (!view || !doc.body) {
    return undefined;
  }
  const rect = element.getBoundingClientRect();
  const rawWidth = Math.ceil(rect.width);
  const rawHeight = Math.ceil(rect.height);
  if (
    !Number.isFinite(rawWidth) ||
    !Number.isFinite(rawHeight) ||
    rawWidth <= 0 ||
    rawHeight <= 0
  ) {
    return undefined;
  }
  const cssWidth = Math.min(rawWidth, MAX_ELEMENT_EDGE_PX);
  const cssHeight = Math.min(rawHeight, MAX_ELEMENT_EDGE_PX);

  try {
    const frozen = freezeElementClone(element, options);
    if (!frozen) {
      return undefined;
    }

    const svgDoc = doc.implementation.createDocument(SVG_NS, 'svg');
    const svg = svgDoc.documentElement;
    svg.setAttribute('width', `${cssWidth}`);
    svg.setAttribute('height', `${cssHeight}`);

    const holder = svg.appendChild(svgDoc.createElementNS(SVG_NS, 'foreignObject'));
    holder.setAttribute('width', `${cssWidth}`);
    holder.setAttribute('height', `${cssHeight}`);

    const wrapper = svgDoc.createElementNS(XHTML_NS, 'div');
    wrapper.setAttribute(
      'style',
      `margin: 0; padding: 0; width: ${cssWidth}px; height: ${cssHeight}px; overflow: hidden; box-sizing: border-box;`,
    );

    const imported = svgDoc.importNode(frozen.element, true) as Element;
    const existingStyle = imported.getAttribute('style') ?? '';
    const sep = existingStyle && !existingStyle.trimEnd().endsWith(';') ? '; ' : '';
    imported.setAttribute(
      'style',
      `${existingStyle}${sep}margin: 0; position: static; top: auto; right: auto; bottom: auto; left: auto; inset: auto; float: none; transform: none; translate: none; rotate: none; scale: none; width: ${cssWidth}px; height: ${cssHeight}px; box-sizing: border-box;`,
    );
    wrapper.appendChild(imported);
    holder.appendChild(wrapper);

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

    for (const bg of collectBackdropColors(element, view)) {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, cssWidth, cssHeight);
    }
    ctx.drawImage(image, 0, 0, cssWidth, cssHeight);

    const dataUrl = canvas.toDataURL('image/png');
    if (!dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
      return undefined;
    }
    const dataBase64 = dataUrl.slice(PNG_DATA_URL_PREFIX.length);
    if (!dataBase64) {
      return undefined;
    }
    return {
      mimeType: 'image/png',
      dataBase64,
      blob: base64ToBlob(dataBase64, 'image/png'),
      width: cssWidth,
      height: cssHeight,
      tag: element.tagName.toLowerCase(),
      selector: selectorFor(element),
      url: view.location?.href ?? doc.URL ?? '',
    };
  } catch (err) {
    console.warn('qits capture: element screenshot rendering failed', err);
    return undefined;
  }
}

function collectBackdropColors(element: Element, view: Window): string[] {
  const layers: string[] = [];
  let cur: Element | null = element;
  while (cur) {
    const bg = view.getComputedStyle(cur).backgroundColor;
    const alpha = parseColorAlpha(bg);
    if (bg && alpha > 0) {
      if (cur === element && alpha < 1) {
        // Skip the element's own translucent background here so `drawImage` doesn't double-blend it.
      } else {
        layers.push(bg);
        if (alpha >= 1) {
          return layers.reverse();
        }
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
  const match = /^(?:rgba?|hsla?)\((.+)\)$/.exec(normalized);
  if (match) {
    const inner = match[1];
    if (inner.includes('/')) {
      const raw = inner.split('/')[1].trim();
      const val = parseFloat(raw);
      if (Number.isFinite(val)) {
        return raw.endsWith('%') ? val / 100 : val;
      }
      return 0;
    }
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
