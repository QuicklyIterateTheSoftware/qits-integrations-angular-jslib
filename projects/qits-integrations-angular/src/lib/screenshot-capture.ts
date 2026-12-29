import type { CaptureScreenshot } from './capture-payload';
import { freezeDocument } from './document-freeze';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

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
