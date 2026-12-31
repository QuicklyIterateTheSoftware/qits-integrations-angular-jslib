import { DATA_QITS_CAPTURE_REDACT } from './document-freeze';
import { captureElementScreenshot, captureScreenshot } from './screenshot-capture';

/**
 * Screenshot rendering uses SVG `<foreignObject>` + `<canvas>.toDataURL('image/png')` and needs a
 * real browser layout/raster engine, so this runs in Vitest browser mode.
 */

function frameWith(html: string): Promise<HTMLIFrameElement> {
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.style.width = '400px';
    iframe.style.height = '260px';
    const onLoad = () => {
      if (iframe.contentDocument?.body?.childElementCount) {
        iframe.removeEventListener('load', onLoad);
        resolve(iframe);
      }
    };
    iframe.addEventListener('load', onLoad);
    iframe.srcdoc = html;
    document.body.appendChild(iframe);
  });
}

function pngSignature(base64: string): number[] {
  const raw = atob(base64);
  return Array.from(raw.slice(0, 8), (ch) => ch.charCodeAt(0));
}

async function decodePngPixels(base64: string): Promise<{
  width: number;
  height: number;
  data: Uint8ClampedArray;
}> {
  const img = document.createElement('img');
  img.src = `data:image/png;base64,${base64}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data };
}

describe('captureScreenshot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll('iframe').forEach((f) => f.remove());
  });

  it('renders the visible viewport into a real PNG screenshot', async () => {
    const iframe = await frameWith(
      '<style>body { margin: 0; background: rgb(16, 24, 40); color: white; }</style>' +
        '<main><h1>Hello capture</h1></main>',
    );

    const shot = await captureScreenshot(iframe.contentDocument!);
    expect(shot).toBeDefined();
    expect(shot!.mimeType).toBe('image/png');
    expect(shot!.width).toBeGreaterThan(0);
    expect(shot!.height).toBeGreaterThan(0);
    expect(pngSignature(shot!.dataBase64)).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
  });

  it('falls back gracefully to undefined and warns when canvas export fails (e.g. tainted canvas)', async () => {
    const iframe = await frameWith('<p>content</p>');
    const doc = iframe.contentDocument!;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const origCreateElement = doc.createElement.bind(doc);
    vi.spyOn(doc, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        (el as HTMLCanvasElement).toDataURL = () => {
          throw new DOMException('Tainted canvases may not be exported.', 'SecurityError');
        };
      }
      return el;
    }) as typeof doc.createElement);

    const shot = await captureScreenshot(doc);
    expect(shot).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('captureElementScreenshot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll('iframe').forEach((f) => f.remove());
  });

  it('captures an element-only PNG matching the element bounds (not full viewport)', async () => {
    const iframe = await frameWith(
      '<style>' +
        'body { margin: 0; background: rgb(255, 255, 255); }' +
        '#outside { width: 400px; height: 80px; background: rgb(255, 0, 0); }' +
        '#card { position: relative; left: 40px; top: 20px; width: 120px; height: 48px; background: rgb(37, 99, 235); color: white; }' +
        '</style>' +
        '<div id="outside">Outside</div><div id="card">Target</div>',
    );
    const card = iframe.contentDocument!.getElementById('card')!;

    const shot = await captureElementScreenshot(card);
    expect(shot).toBeDefined();
    expect(shot!.mimeType).toBe('image/png');
    expect(shot!.width).toBe(120);
    expect(shot!.height).toBe(48);
    expect(shot!.tag).toBe('div');
    expect(shot!.selector).toBe('#card');
    expect(shot!.blob.type).toBe('image/png');
    expect(shot!.blob.size).toBeGreaterThan(0);
    expect(pngSignature(shot!.dataBase64)).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    const blobBytes = new Uint8Array(await shot!.blob.arrayBuffer());
    expect(Array.from(blobBytes.slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    // Verify rendered pixels come from #card (blue), not #outside (red).
    const { data } = await decodePngPixels(shot!.dataBase64);
    let hasBlue = false;
    let hasPureRed = false;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a > 200 && b > 200 && r < 80) hasBlue = true;
      if (a > 200 && r > 220 && g < 30 && b < 30) hasPureRed = true;
    }
    expect(hasBlue).toBe(true);
    expect(hasPureRed).toBe(false);
  });

  it('resolves inherited ancestor background color so transparent elements remain legible', async () => {
    const iframe = await frameWith(
      '<style>' +
        'body { margin: 0; }' +
        '.dark-surface { background: rgb(16, 24, 40); padding: 12px; }' +
        '#badge { width: 100px; height: 40px; color: white; background: transparent; }' +
        '</style>' +
        '<section class="dark-surface"><div id="badge">Hi</div></section>',
    );
    const badge = iframe.contentDocument!.getElementById('badge')!;

    const shot = await captureElementScreenshot(badge);
    expect(shot).toBeDefined();
    const { width, height, data } = await decodePngPixels(shot!.dataBase64);
    // Sample bottom-right corner pixel (away from text) — should be the inherited dark surface.
    const idx = ((height - 2) * width + (width - 2)) * 4;
    expect(data[idx]).toBe(16);
    expect(data[idx + 1]).toBe(24);
    expect(data[idx + 2]).toBe(40);
    expect(data[idx + 3]).toBe(255);
  });

  it('honors data-qits-capture-redact on descendants and ancestors in the rendered PNG', async () => {
    const iframe = await frameWith(
      '<style>' +
        'body { margin: 0; background: rgb(255, 255, 255); }' +
        '#host { width: 140px; height: 60px; background: rgb(240, 244, 248); }' +
        '.secret-swatch { width: 100px; height: 30px; background: rgb(255, 0, 0); color: rgb(255, 0, 0); }' +
        '#ancestor-redacted { width: 140px; height: 50px; background: rgb(240, 244, 248); }' +
        '</style>' +
        `<div id="host"><div ${DATA_QITS_CAPTURE_REDACT}><div class="secret-swatch">SECRET</div></div></div>` +
        `<div ${DATA_QITS_CAPTURE_REDACT}><div id="ancestor-redacted"><div class="secret-swatch">SECRET</div></div></div>`,
    );
    const doc = iframe.contentDocument!;

    for (const id of ['host', 'ancestor-redacted']) {
      const shot = await captureElementScreenshot(doc.getElementById(id)!);
      expect(shot).toBeDefined();
      const { data } = await decodePngPixels(shot!.dataBase64);
      let redPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 220 && data[i + 1] < 30 && data[i + 2] < 30 && data[i + 3] > 200) {
          redPixels++;
        }
      }
      // The bright-red secret descendant must have been replaced by `[redacted]`.
      expect(redPixels).toBe(0);
    }
  });

  it('captures <tr> and <td> elements directly without HTML parsing stripping them', async () => {
    const iframe = await frameWith(
      '<style>' +
        'body { margin: 0; background: rgb(255, 255, 255); }' +
        'table { border-collapse: collapse; }' +
        'td { width: 80px; height: 32px; background: rgb(22, 163, 74); color: white; }' +
        '</style>' +
        '<table><tbody><tr id="row"><td id="cell">OK</td><td>Two</td></tr></tbody></table>',
    );
    const doc = iframe.contentDocument!;

    for (const [id, tag] of [
      ['row', 'tr'],
      ['cell', 'td'],
    ] as const) {
      const el = doc.getElementById(id)!;
      const shot = await captureElementScreenshot(el);
      expect(shot).toBeDefined();
      expect(shot!.tag).toBe(tag);
      expect(shot!.width).toBeGreaterThan(0);
      expect(shot!.height).toBeGreaterThan(0);
      const { data } = await decodePngPixels(shot!.dataBase64);
      let greenPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 60 && data[i + 1] > 140 && data[i + 2] < 100 && data[i + 3] > 200) {
          greenPixels++;
        }
      }
      expect(greenPixels).toBeGreaterThan(0);
    }
  });

  it('returns undefined for zero-sized elements', async () => {
    const iframe = await frameWith('<div id="hidden" style="display: none">Hidden</div>');
    const shot = await captureElementScreenshot(iframe.contentDocument!.getElementById('hidden')!);
    expect(shot).toBeUndefined();
  });

  it('degrades cleanly to undefined and warns when canvas export fails', async () => {
    const iframe = await frameWith('<div id="box" style="width: 80px; height: 30px">Box</div>');
    const doc = iframe.contentDocument!;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const origCreateElement = doc.createElement.bind(doc);
    vi.spyOn(doc, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        (el as HTMLCanvasElement).toDataURL = () => {
          throw new DOMException('Tainted canvases may not be exported.', 'SecurityError');
        };
      }
      return el;
    }) as typeof doc.createElement);

    const shot = await captureElementScreenshot(doc.getElementById('box')!);
    expect(shot).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
