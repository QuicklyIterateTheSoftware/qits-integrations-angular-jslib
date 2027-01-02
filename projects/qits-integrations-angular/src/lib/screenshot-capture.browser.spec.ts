import { DATA_QITS_CAPTURE_REDACT } from './document-freeze';
import { captureElementScreenshot, captureScreenshot } from './screenshot-capture';

/**
 * Screenshot rendering uses SVG `<foreignObject>` + `<canvas>.toDataURL('image/png')` and needs a
 * real browser layout/raster engine, so this runs in Vitest browser mode.
 */

function frameWith(
  html: string,
  size: { width?: number; height?: number } = {},
): Promise<HTMLIFrameElement> {
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.style.width = `${size.width ?? 400}px`;
    iframe.style.height = `${size.height ?? 260}px`;
    iframe.style.border = '0';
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

function pixelAt(
  img: { width: number; height: number; data: Uint8ClampedArray },
  x: number,
  y: number,
): [number, number, number, number] {
  const cx = Math.max(0, Math.min(img.width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(img.height - 1, Math.round(y)));
  const idx = (cy * img.width + cx) * 4;
  return [img.data[idx], img.data[idx + 1], img.data[idx + 2], img.data[idx + 3]];
}

function countMatchingPixels(
  img: { width: number; height: number; data: Uint8ClampedArray },
  predicate: (r: number, g: number, b: number, a: number) => boolean,
  region?: { x0: number; y0: number; x1: number; y1: number },
): number {
  const x0 = Math.max(0, Math.floor(region?.x0 ?? 0));
  const y0 = Math.max(0, Math.floor(region?.y0 ?? 0));
  const x1 = Math.min(img.width, Math.ceil(region?.x1 ?? img.width));
  const y1 = Math.min(img.height, Math.ceil(region?.y1 ?? img.height));
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * img.width + x) * 4;
      if (predicate(img.data[idx], img.data[idx + 1], img.data[idx + 2], img.data[idx + 3])) {
        count++;
      }
    }
  }
  return count;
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

  it('includes promoted [data-qits-pickable] popovers at exact viewport coordinates (including on scrolled pages) while excluding non-pickable overlay chrome (qits-6202)', async () => {
    const iframe = await frameWith(
      '<style>' +
        'body { margin: 0; background: rgb(255, 255, 255); }' +
        '.spacer { height: 600px; background: rgb(240, 244, 248); }' +
        '.dock { position: fixed; left: 16px; bottom: 16px; z-index: 2147483000; display: flex; flex-direction: column; gap: 8px; }' +
        '.dock-wrap { position: relative; }' +
        '.popover { position: absolute; left: 0; bottom: 52px; width: 120px; height: 60px; background: rgb(37, 99, 235); }' +
        '.submenu { position: absolute; left: 126px; bottom: 0; width: 80px; height: 40px; background: rgb(22, 163, 74); }' +
        '.dock-btn { width: 44px; height: 44px; background: rgb(255, 0, 0); border: 0; }' +
        '</style>' +
        '<div class="spacer">Top</div>' +
        '<div class="spacer">Bottom</div>' +
        '<div class="dock" data-qits-pick-overlay="">' +
        '  <div class="dock-wrap">' +
        '    <div id="pop" class="popover" data-qits-pickable="">' +
        '      <div id="sub" class="submenu"></div>' +
        '    </div>' +
        '    <button class="dock-btn">Dock</button>' +
        '  </div>' +
        '</div>',
      { width: 400, height: 260 },
    );
    const doc = iframe.contentDocument!;
    iframe.contentWindow!.scrollTo(0, 400);
    expect(iframe.contentWindow!.scrollY).toBeGreaterThan(300);

    const popRect = doc.getElementById('pop')!.getBoundingClientRect();
    const subRect = doc.getElementById('sub')!.getBoundingClientRect();

    const shot = await captureScreenshot(doc);
    expect(shot).toBeDefined();
    const img = await decodePngPixels(shot!.dataBase64);

    // Promoted popover (blue) renders at its live viewport coordinates despite scrollY > 0.
    const [pR, , pB, pA] = pixelAt(img, popRect.left + 20, popRect.top + 20);
    expect(pA).toBe(255);
    expect(pB).toBeGreaterThan(200);
    expect(pR).toBeLessThan(80);

    // Flyout submenu (green) inside the popover renders at its live viewport coordinates too.
    const [sR, sG, sB, sA] = pixelAt(img, subRect.left + 20, subRect.top + 20);
    expect(sA).toBe(255);
    expect(sG).toBeGreaterThan(140);
    expect(sR).toBeLessThan(60);
    expect(sB).toBeLessThan(100);

    // Non-pickable dock button (red) inside [data-qits-pick-overlay] is completely excluded.
    const redPixels = countMatchingPixels(
      img,
      (r, g, b, a) => a > 200 && r > 220 && g < 30 && b < 30,
    );
    expect(redPixels).toBe(0);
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

  it('honors data-qits-capture-redact on element itself, descendants, ancestors, and canvases with zero leaked pixels', async () => {
    const iframe = await frameWith(
      '<style>' +
        'body { margin: 0; background: rgb(255, 255, 255); }' +
        '#self-redacted, #host, #ancestor-redacted { width: 140px; height: 50px; background: rgb(240, 244, 248); color: rgb(15, 23, 42); }' +
        '.secret-swatch { width: 100px; height: 30px; background: rgb(255, 0, 0); color: rgb(255, 0, 0); }' +
        '</style>' +
        `<div id="self-redacted" ${DATA_QITS_CAPTURE_REDACT}><div class="secret-swatch">SECRET</div></div>` +
        `<div id="host"><div ${DATA_QITS_CAPTURE_REDACT}><div class="secret-swatch">SECRET</div></div></div>` +
        `<div ${DATA_QITS_CAPTURE_REDACT}><div id="ancestor-redacted"><div class="secret-swatch">SECRET</div></div></div>` +
        `<canvas id="redacted-canvas" width="80" height="30" ${DATA_QITS_CAPTURE_REDACT}></canvas>`,
    );
    const doc = iframe.contentDocument!;
    const canvas = doc.getElementById('redacted-canvas') as HTMLCanvasElement;
    const cctx = canvas.getContext('2d')!;
    cctx.fillStyle = 'rgb(255, 0, 0)';
    cctx.fillRect(0, 0, 80, 30);

    for (const id of ['self-redacted', 'host', 'ancestor-redacted', 'redacted-canvas']) {
      const shot = await captureElementScreenshot(doc.getElementById(id)!);
      expect(shot).toBeDefined();
      const img = await decodePngPixels(shot!.dataBase64);
      const redPixels = countMatchingPixels(
        img,
        (r, g, b, a) => r > 220 && g < 30 && b < 30 && a > 200,
      );
      expect(redPixels).toBe(0);
    }
    // Live DOM must remain untouched by capture isolation markers.
    expect(
      doc.querySelector('[data-qits-el-target], [data-qits-el-hidden], [data-qits-el-uncontain]'),
    ).toBeNull();
  });

  it('renders Tailwind v4 preflight (* { border: 0 solid }) sticky Work-tab-bar cleanly without dark border blocks, vertical shift, or clipping', async () => {
    const iframe = await frameWith(
      '<style>' +
        '*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid; }' +
        'body { background: rgb(255, 255, 255); color: rgb(17, 24, 39); font-family: sans-serif; }' +
        '#pinned { position: sticky; top: 0; width: 100%; height: 46px; display: flex; align-items: center; background: rgb(248, 250, 252); border-bottom-width: 1px; border-bottom-color: rgb(226, 232, 240); padding: 0 16px; }' +
        '.md-hidden { width: 120px; height: 46px; background: rgb(255, 0, 0); }' +
        '@media (min-width: 768px) { .md-hidden { display: none; } }' +
        'nav ul { display: flex; gap: 12px; list-style: none; align-items: center; }' +
        'a.tab { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px; text-decoration: none; color: inherit; }' +
        '.pill { display: inline-block; width: 36px; height: 14px; background: rgb(37, 99, 235); }' +
        '</style>' +
        '<div id="pinned" data-work-tabs>' +
        '  <div class="md-hidden">Mobile</div>' +
        '  <nav><ul>' +
        '    <li><a class="tab active"><span class="pill"></span><span>Refinement</span></a></li>' +
        '    <li><a class="tab"><span>In Progress</span></a></li>' +
        '  </ul></nav>' +
        '</div>',
      { width: 800, height: 260 },
    );
    const pinned = iframe.contentDocument!.getElementById('pinned')!;

    const shot = await captureElementScreenshot(pinned);
    expect(shot).toBeDefined();
    expect(shot!.height).toBe(46);

    const img = await decodePngPixels(shot!.dataBase64);
    const scaleY = img.height / shot!.height;

    // Top band (y = 2..9 CSS px) must be clean light surface — zero dark/black phantom borders.
    const darkTopPixels = countMatchingPixels(
      img,
      (r, g, b, a) => a > 200 && r < 60 && g < 60 && b < 60,
      { x0: 0, y0: 2 * scaleY, x1: img.width, y1: 9 * scaleY },
    );
    expect(darkTopPixels).toBe(0);

    // `@media (min-width: 768px)` must keep `.md-hidden` hidden on 800px desktop viewport.
    const redPixels = countMatchingPixels(
      img,
      (r, g, b, a) => a > 200 && r > 220 && g < 40 && b < 40,
    );
    expect(redPixels).toBe(0);

    // Active blue pill (height 14px centered inside 46px -> y = 16..30) must sit in middle band,
    // not shifted down or clipped off the bottom edge (y = 38..44 must contain zero blue pixels).
    const blueMiddle = countMatchingPixels(img, (r, g, b, a) => a > 200 && b > 200 && r < 80, {
      x0: 0,
      y0: 14 * scaleY,
      x1: img.width,
      y1: 32 * scaleY,
    });
    const blueBottomEdge = countMatchingPixels(img, (r, g, b, a) => a > 200 && b > 200 && r < 80, {
      x0: 0,
      y0: 38 * scaleY,
      x1: img.width,
      y1: 45 * scaleY,
    });
    expect(blueMiddle).toBeGreaterThan(0);
    expect(blueBottomEdge).toBe(0);
  });

  it('preserves dark and light themes via :root[data-theme] custom properties and oklch slash-alpha surfaces', async () => {
    const css =
      '<style>' +
      '*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid; }' +
      ":root[data-theme='dark'] { --surface: rgb(16, 24, 40); --tint: oklch(96.36% 0.003 106.45 / 8%); --fg: rgb(248, 250, 252); }" +
      ":root[data-theme='light'] { --surface: rgb(245, 247, 250); --tint: oklch(20% 0.01 250 / 8%); --fg: rgb(15, 23, 42); }" +
      'body { background: var(--surface); padding: 12px; }' +
      '#panel { width: 120px; height: 50px; background: var(--tint); padding: 10px; }' +
      '#swatch { width: 30px; height: 20px; background: var(--fg); }' +
      '</style>';

    const darkFrame = await frameWith(
      `<!doctype html><html data-theme="dark"><head>${css}</head><body><div id="panel"><div id="swatch"></div></div></body></html>`,
    );
    const darkShot = await captureElementScreenshot(
      darkFrame.contentDocument!.getElementById('panel')!,
    );
    expect(darkShot).toBeDefined();
    const darkImg = await decodePngPixels(darkShot!.dataBase64);
    const [dbgR, dbgG, dbgB, dbgA] = pixelAt(darkImg, darkImg.width - 4, darkImg.height - 4);
    expect(dbgA).toBe(255);
    // Dark surface rgb(16,24,40) with 8% light oklch tint blended once stays dark (well below 80).
    expect(dbgR).toBeGreaterThan(16);
    expect(dbgR).toBeLessThan(70);
    expect(dbgG).toBeGreaterThan(24);
    expect(dbgG).toBeLessThan(80);
    expect(dbgB).toBeGreaterThan(35);
    expect(dbgB).toBeLessThan(90);
    // Foreground swatch inside dark theme must be near-white.
    const darkScale = darkImg.width / darkShot!.width;
    const [dfgR, dfgG, dfgB] = pixelAt(darkImg, 20 * darkScale, 20 * darkScale);
    expect(dfgR).toBeGreaterThan(230);
    expect(dfgG).toBeGreaterThan(235);
    expect(dfgB).toBeGreaterThan(240);

    const lightFrame = await frameWith(
      `<!doctype html><html data-theme="light"><head>${css}</head><body><div id="panel"><div id="swatch"></div></div></body></html>`,
    );
    const lightShot = await captureElementScreenshot(
      lightFrame.contentDocument!.getElementById('panel')!,
    );
    expect(lightShot).toBeDefined();
    const lightImg = await decodePngPixels(lightShot!.dataBase64);
    const [lbgR, lbgG, lbgB] = pixelAt(lightImg, lightImg.width - 4, lightImg.height - 4);
    expect(lbgR).toBeGreaterThan(200);
    expect(lbgG).toBeGreaterThan(200);
    expect(lbgB).toBeGreaterThan(200);
    const lightScale = lightImg.width / lightShot!.width;
    const [lfgR, lfgG, lfgB] = pixelAt(lightImg, 20 * lightScale, 20 * lightScale);
    expect(lfgR).toBeLessThan(35);
    expect(lfgG).toBeLessThan(45);
    expect(lfgB).toBeLessThan(65);
  });

  it('renders inline <svg> currentColor icons and ::before / ::after pseudo-elements accurately', async () => {
    const iframe = await frameWith(
      '<style>' +
        '*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid; }' +
        'body { background: rgb(255, 255, 255); }' +
        '#chip { display: inline-flex; align-items: center; gap: 8px; padding: 8px; background: rgb(255, 255, 255); color: rgb(37, 99, 235); }' +
        '#chip::before { content: ""; display: inline-block; width: 16px; height: 16px; background: rgb(22, 163, 74); }' +
        '#chip::after { content: ""; display: inline-block; width: 16px; height: 16px; background: rgb(234, 88, 12); }' +
        '</style>' +
        '<div id="chip">' +
        '  <svg width="24" height="24" viewBox="0 0 24 24">' +
        '    <rect x="3" y="3" width="18" height="18" fill="none" stroke="currentColor" stroke-width="4" />' +
        '  </svg>' +
        '</div>',
    );
    const shot = await captureElementScreenshot(iframe.contentDocument!.getElementById('chip')!);
    expect(shot).toBeDefined();
    const img = await decodePngPixels(shot!.dataBase64);

    // Inline SVG stroke in `currentColor` (blue), no solid black box.
    const bluePixels = countMatchingPixels(img, (r, g, b, a) => a > 200 && b > 200 && r < 80);
    const blackPixels = countMatchingPixels(
      img,
      (r, g, b, a) => a > 200 && r < 25 && g < 25 && b < 25,
    );
    // `::before` (green) and `::after` (orange) pseudo-elements.
    const greenPixels = countMatchingPixels(
      img,
      (r, g, b, a) => a > 200 && g > 140 && r < 60 && b < 100,
    );
    const orangePixels = countMatchingPixels(
      img,
      (r, g, b, a) => a > 200 && r > 210 && g > 60 && g < 130 && b < 50,
    );
    expect(bluePixels).toBeGreaterThan(20);
    expect(blackPixels).toBe(0);
    expect(greenPixels).toBeGreaterThan(20);
    expect(orangePixels).toBeGreaterThan(20);
  });

  it('captures scrolled window (scrollY > 0) non-sticky cards and stuck sticky headers accurately', async () => {
    const iframe = await frameWith(
      '<style>' +
        '*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid; }' +
        'body { background: rgb(255, 255, 255); }' +
        '#win-sticky { position: sticky; top: 0; height: 40px; width: 100%; background: rgb(124, 58, 237); display: flex; align-items: center; padding-left: 12px; }' +
        '#win-sticky .dot { width: 24px; height: 14px; background: rgb(250, 204, 21); }' +
        '.spacer { height: 600px; background: rgb(255, 0, 0); }' +
        '#scrolled-card { width: 180px; height: 60px; margin: 0 auto; }' +
        '#scrolled-card .top { height: 30px; background: rgb(37, 99, 235); }' +
        '#scrolled-card .bottom { height: 30px; background: rgb(22, 163, 74); }' +
        '</style>' +
        '<div id="win-sticky"><div class="dot"></div></div>' +
        '<div class="spacer"></div>' +
        '<div id="scrolled-card"><div class="top"></div><div class="bottom"></div></div>' +
        '<div class="spacer"></div>',
    );
    const doc = iframe.contentDocument!;
    iframe.contentWindow!.scrollTo(0, 560);
    expect(iframe.contentWindow!.scrollY).toBeGreaterThan(500);

    // 1. Non-sticky scrolled card: top half blue, bottom half green, zero red/purple bleed.
    const cardShot = await captureElementScreenshot(doc.getElementById('scrolled-card')!);
    expect(cardShot).toBeDefined();
    expect(cardShot!.width).toBe(180);
    expect(cardShot!.height).toBe(60);
    const cardImg = await decodePngPixels(cardShot!.dataBase64);
    const cardScaleY = cardImg.height / cardShot!.height;
    const [topR, , topB] = pixelAt(cardImg, cardImg.width / 2, 15 * cardScaleY);
    const [botR, botG, botB] = pixelAt(cardImg, cardImg.width / 2, 45 * cardScaleY);
    expect(topB).toBeGreaterThan(200);
    expect(topR).toBeLessThan(80);
    expect(botG).toBeGreaterThan(140);
    expect(botR).toBeLessThan(60);
    expect(botB).toBeLessThan(100);
    expect(
      countMatchingPixels(cardImg, (r, g, b, a) => a > 200 && r > 220 && g < 30 && b < 30),
    ).toBe(0);

    // 2. Stuck sticky header: exact 40px purple bar with centered yellow dot, zero red bleed.
    const stickyShot = await captureElementScreenshot(doc.getElementById('win-sticky')!);
    expect(stickyShot).toBeDefined();
    expect(stickyShot!.height).toBe(40);
    const stickyImg = await decodePngPixels(stickyShot!.dataBase64);
    const stickyScaleY = stickyImg.height / stickyShot!.height;
    const [pR, pG, pB] = pixelAt(stickyImg, stickyImg.width - 10, 20 * stickyScaleY);
    expect(pR).toBeGreaterThan(100);
    expect(pG).toBeLessThan(80);
    expect(pB).toBeGreaterThan(200);
    const yellowDot = countMatchingPixels(
      stickyImg,
      (r, g, b, a) => a > 200 && r > 220 && g > 180 && b < 60,
      { x0: 0, y0: 10 * stickyScaleY, x1: stickyImg.width, y1: 30 * stickyScaleY },
    );
    expect(yellowDot).toBeGreaterThan(20);
    expect(
      countMatchingPixels(stickyImg, (r, g, b, a) => a > 200 && r > 220 && g < 30 && b < 30),
    ).toBe(0);
  });

  it('captures inner scrolled overflow-y container (ShellLayout <main>) non-sticky card and stuck sticky header', async () => {
    const iframe = await frameWith(
      '<style>' +
        '*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid; }' +
        'html, body { height: 100%; overflow: hidden; background: rgb(255, 255, 255); }' +
        '.shell { display: flex; flex-direction: column; height: 260px; overflow: hidden; }' +
        'header { height: 36px; flex-shrink: 0; background: rgb(255, 0, 0); }' +
        'main { flex: 1; overflow-y: auto; }' +
        '#sticky-tabs { position: sticky; top: 0; height: 44px; background: rgb(16, 185, 129); display: flex; align-items: center; padding-left: 16px; }' +
        '#sticky-tabs .pill { width: 32px; height: 14px; background: rgb(37, 99, 235); }' +
        '.red-block { height: 340px; background: rgb(255, 0, 0); }' +
        '#inner-card { width: 200px; height: 60px; margin: 0 auto; }' +
        '#inner-card .top { height: 30px; background: rgb(234, 179, 8); }' +
        '#inner-card .bottom { height: 30px; background: rgb(37, 99, 235); }' +
        '</style>' +
        '<div class="shell">' +
        '  <header>App</header>' +
        '  <main id="scroller">' +
        '    <div id="sticky-tabs"><span class="pill"></span></div>' +
        '    <div class="red-block"></div>' +
        '    <div id="inner-card"><div class="top"></div><div class="bottom"></div></div>' +
        '    <div class="red-block"></div>' +
        '  </main>' +
        '</div>',
    );
    const doc = iframe.contentDocument!;
    const scroller = doc.getElementById('scroller')!;
    scroller.scrollTop = 320;
    expect(scroller.scrollTop).toBe(320);

    // 1. Stuck sticky header inside scrolled <main>.
    const stickyShot = await captureElementScreenshot(doc.getElementById('sticky-tabs')!);
    expect(stickyShot).toBeDefined();
    expect(stickyShot!.height).toBe(44);
    const stickyImg = await decodePngPixels(stickyShot!.dataBase64);
    const sScaleY = stickyImg.height / stickyShot!.height;
    const [sR, sG, sB] = pixelAt(stickyImg, stickyImg.width - 8, 6 * sScaleY);
    expect(sG).toBeGreaterThan(160);
    expect(sR).toBeLessThan(50);
    expect(sB).toBeGreaterThan(100);
    expect(
      countMatchingPixels(stickyImg, (r, g, b, a) => a > 200 && b > 200 && r < 80, {
        x0: 0,
        y0: 12 * sScaleY,
        x1: stickyImg.width,
        y1: 32 * sScaleY,
      }),
    ).toBeGreaterThan(20);
    expect(
      countMatchingPixels(stickyImg, (r, g, b, a) => a > 200 && r > 220 && g < 30 && b < 30),
    ).toBe(0);

    // 2. Non-sticky card scrolled into view inside <main>: top yellow, bottom blue, zero red/green.
    const cardShot = await captureElementScreenshot(doc.getElementById('inner-card')!);
    expect(cardShot).toBeDefined();
    expect(cardShot!.width).toBe(200);
    expect(cardShot!.height).toBe(60);
    const cardImg = await decodePngPixels(cardShot!.dataBase64);
    const cScaleY = cardImg.height / cardShot!.height;
    const [yR, yG, yB] = pixelAt(cardImg, cardImg.width / 2, 15 * cScaleY);
    expect(yR).toBeGreaterThan(210);
    expect(yG).toBeGreaterThan(150);
    expect(yB).toBeLessThan(40);
    const [bR, , bB] = pixelAt(cardImg, cardImg.width / 2, 45 * cScaleY);
    expect(bB).toBeGreaterThan(200);
    expect(bR).toBeLessThan(80);
    expect(
      countMatchingPixels(cardImg, (r, g, b, a) => a > 200 && r > 220 && g < 30 && b < 30),
    ).toBe(0);
  });

  it('isolates element from higher-z-index sibling overlap while preserving visibility: hidden descendants and visible grandchildren', async () => {
    const iframe = await frameWith(
      '<style>' +
        '*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid; }' +
        'body { position: relative; background: rgb(255, 255, 255); }' +
        '#target { position: relative; width: 140px; height: 60px; background: rgb(37, 99, 235); padding: 8px; }' +
        '#hidden-box { visibility: hidden; width: 60px; height: 40px; background: rgb(255, 0, 0); padding: 8px; }' +
        '#visible-grandchild { visibility: visible; width: 20px; height: 20px; background: rgb(22, 163, 74); }' +
        '#overlap { position: absolute; top: 0; left: 0; width: 200px; height: 120px; z-index: 999; background: rgb(255, 0, 0); }' +
        '</style>' +
        '<div id="target"><div id="hidden-box"><div id="visible-grandchild"></div></div></div>' +
        '<div id="overlap">Covered</div>',
    );
    const shot = await captureElementScreenshot(iframe.contentDocument!.getElementById('target')!);
    expect(shot).toBeDefined();
    const img = await decodePngPixels(shot!.dataBase64);

    // Zero red pixels from either the z-index:999 sibling OR the visibility:hidden descendant.
    expect(countMatchingPixels(img, (r, g, b, a) => a > 200 && r > 220 && g < 30 && b < 30)).toBe(
      0,
    );
    // Blue target background and green visible grandchild must both be rendered.
    expect(countMatchingPixels(img, (r, g, b, a) => a > 200 && b > 200 && r < 80)).toBeGreaterThan(
      100,
    );
    expect(
      countMatchingPixels(img, (r, g, b, a) => a > 200 && g > 140 && r < 60 && b < 100),
    ).toBeGreaterThan(20);
  });

  it('preserves flex/grid parent-dependent sizing and position: absolute descendants anchored to the target', async () => {
    const iframe = await frameWith(
      '<style>' +
        '*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid; }' +
        'body { background: rgb(255, 255, 255); }' +
        '.flex-row { display: flex; width: 240px; height: 50px; }' +
        '.flex-item { flex: 1; }' +
        '#flex-target { position: relative; background: rgb(37, 99, 235); }' +
        '#abs-badge { position: absolute; right: 4px; bottom: 4px; width: 20px; height: 20px; background: rgb(22, 163, 74); }' +
        '.grid-row { display: grid; grid-template-columns: 80px 1fr; width: 200px; height: 40px; margin-top: 10px; }' +
        '#grid-target { background: rgb(124, 58, 237); }' +
        '</style>' +
        '<div class="flex-row">' +
        '  <div class="flex-item" style="background: rgb(255, 0, 0);"></div>' +
        '  <div id="flex-target" class="flex-item"><div id="abs-badge"></div></div>' +
        '</div>' +
        '<div class="grid-row">' +
        '  <div style="background: rgb(255, 0, 0);"></div>' +
        '  <div id="grid-target"></div>' +
        '</div>',
    );
    const doc = iframe.contentDocument!;

    // Flex item (`flex: 1` -> 120x50) with `position: absolute` child anchored at bottom-right.
    const flexShot = await captureElementScreenshot(doc.getElementById('flex-target')!);
    expect(flexShot).toBeDefined();
    expect(flexShot!.width).toBe(120);
    expect(flexShot!.height).toBe(50);
    const flexImg = await decodePngPixels(flexShot!.dataBase64);
    const fScaleX = flexImg.width / flexShot!.width;
    const fScaleY = flexImg.height / flexShot!.height;
    const [tlR, , tlB] = pixelAt(flexImg, 10 * fScaleX, 10 * fScaleY);
    expect(tlB).toBeGreaterThan(200);
    expect(tlR).toBeLessThan(80);
    const [brR, brG, brB] = pixelAt(flexImg, 106 * fScaleX, 36 * fScaleY);
    expect(brG).toBeGreaterThan(140);
    expect(brR).toBeLessThan(60);
    expect(brB).toBeLessThan(100);
    expect(
      countMatchingPixels(flexImg, (r, g, b, a) => a > 200 && r > 220 && g < 30 && b < 30),
    ).toBe(0);

    // Grid item (`1fr` -> 120x40).
    const gridShot = await captureElementScreenshot(doc.getElementById('grid-target')!);
    expect(gridShot).toBeDefined();
    expect(gridShot!.width).toBe(120);
    expect(gridShot!.height).toBe(40);
    const gridImg = await decodePngPixels(gridShot!.dataBase64);
    const [gR, gG, gB] = pixelAt(gridImg, gridImg.width / 2, gridImg.height / 2);
    expect(gR).toBeGreaterThan(100);
    expect(gG).toBeLessThan(80);
    expect(gB).toBeGreaterThan(200);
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

  it('returns redacted, scriptless frozen HTML with backdropColor and colorScheme matching the rendered element', async () => {
    const iframe = await frameWith(
      '<!doctype html><html data-theme="dark"><head><style>' +
        'body { margin: 0; background: rgb(16, 24, 40); padding: 12px; color: rgb(248, 250, 252); }' +
        '#card { width: 180px; padding: 10px; background: rgb(30, 41, 59); border-radius: 6px; }' +
        '.accent { color: rgb(96, 165, 250); font-weight: 700; }' +
        '</style></head><body>' +
        '<div id="card" onclick="window.__ran = true">' +
        '  <script>window.__ran = true;</script>' +
        '  <span class="accent">Pitchable</span>' +
        '  <a id="bad-js" href="javascript:alert(1)">JS</a>' +
        '  <a id="bad-vbs" href="vbscript:msgbox(1)">VBS</a>' +
        '  <a id="bad-html" href="data:text/html,<script>alert(1)</script>">HTML</a>' +
        '  <a id="ok-frag" href="#section-1">Frag</a>' +
        '  <svg width="16" height="16" onload="alert(1)"><a xlink:href="javascript:alert(2)"><rect width="16" height="16" /></a></svg>' +
        '</div></body></html>',
    );
    const card = iframe.contentDocument!.getElementById('card')!;

    const shot = await captureElementScreenshot(card);
    expect(shot).toBeDefined();
    expect(shot!.backdropColor).toBe('rgb(16, 24, 40)');
    expect(shot!.colorScheme).toBe('dark');
    expect(shot!.html).toBeDefined();

    const html = shot!.html!;
    expect(html.startsWith('<!doctype html><html style="color-scheme: dark;">')).toBe(true);
    expect(html).toContain('background:rgb(16, 24, 40);');
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/vbscript:/i);
    expect(html).not.toMatch(/data:text\/html/i);

    // Round-trip render inside a stylesheet-free iframe to verify inline frozen styles survive.
    const rendered = await frameWith(html);
    const rdoc = rendered.contentDocument!;
    const rview = rdoc.defaultView!;
    expect(rview.getComputedStyle(rdoc.body).backgroundColor).toBe('rgb(16, 24, 40)');
    const accent = rdoc.querySelector('.accent')!;
    expect(rview.getComputedStyle(accent).color).toBe('rgb(96, 165, 250)');
    expect(rview.getComputedStyle(accent).fontWeight).toBe('700');
    expect(rdoc.getElementById('bad-js')?.hasAttribute('href')).toBe(false);
    expect(rdoc.getElementById('bad-vbs')?.hasAttribute('href')).toBe(false);
    expect(rdoc.getElementById('bad-html')?.hasAttribute('href')).toBe(false);
    expect(rdoc.getElementById('ok-frag')?.getAttribute('href')).toBe('#section-1');
    expect(rdoc.querySelector('script')).toBeNull();
  });

  it('redacts data-qits-capture-redact on self, ancestors, and descendants in frozen HTML', async () => {
    const secretSelf = ['self', 'tok', '101'].join('-');
    const secretDesc = ['desc', 'tok', '202'].join('-');
    const secretAnc = ['anc', 'tok', '303'].join('-');
    const iframe = await frameWith(
      '<style>' +
        'body { margin: 0; background: rgb(255, 255, 255); }' +
        '.box { width: 140px; height: 40px; color: rgb(15, 23, 42); }' +
        '</style>' +
        `<div id="self-r" class="box" data-raw="${secretSelf}" ${DATA_QITS_CAPTURE_REDACT}><code>${secretSelf}</code></div>` +
        `<div id="host-r" class="box"><span>Safe</span><span data-raw="${secretDesc}" ${DATA_QITS_CAPTURE_REDACT}>${secretDesc}</span></div>` +
        `<div ${DATA_QITS_CAPTURE_REDACT}><div id="anc-r" class="box" title="${secretAnc}">${secretAnc}</div></div>`,
    );
    const doc = iframe.contentDocument!;

    for (const [id, secret] of [
      ['self-r', secretSelf],
      ['host-r', secretDesc],
      ['anc-r', secretAnc],
    ] as const) {
      const shot = await captureElementScreenshot(doc.getElementById(id)!);
      expect(shot).toBeDefined();
      expect(shot!.html).toBeDefined();
      expect(shot!.html).not.toContain(secret);
      expect(shot!.html).toContain(DATA_QITS_CAPTURE_REDACT);
      expect(shot!.html).toContain('[redacted]');
    }

    const hostShot = await captureElementScreenshot(doc.getElementById('host-r')!);
    expect(hostShot!.html).toContain('Safe');
  });

  it('wraps <tr>, <td>, and <th> frozen HTML roots in <table><tbody>...</tbody></table> so HTML5 parsing preserves them', async () => {
    const iframe = await frameWith(
      '<style>' +
        'body { margin: 0; background: rgb(255, 255, 255); }' +
        'table { border-collapse: collapse; }' +
        'th, td { width: 80px; height: 32px; background: rgb(22, 163, 74); color: rgb(255, 255, 255); }' +
        '</style>' +
        '<table><tbody><tr id="row"><th id="hdr">H</th><td id="cell">OK</td></tr></tbody></table>',
    );
    const doc = iframe.contentDocument!;

    for (const [id, selector] of [
      ['row', 'table > tbody > tr#row'],
      ['hdr', 'table > tbody > tr > th#hdr'],
      ['cell', 'table > tbody > tr > td#cell'],
    ] as const) {
      const shot = await captureElementScreenshot(doc.getElementById(id)!);
      expect(shot).toBeDefined();
      expect(shot!.html).toBeDefined();
      expect(shot!.html).toContain('<table><tbody>');
      expect(shot!.html).toContain('</tbody></table>');

      const rendered = await frameWith(shot!.html!);
      const rdoc = rendered.contentDocument!;
      const el = rdoc.body.querySelector(selector);
      expect(el).not.toBeNull();
      if (id !== 'row') {
        expect(rdoc.defaultView!.getComputedStyle(el!).backgroundColor).toBe('rgb(22, 163, 74)');
      }
    }
  });

  it('captures element screenshots inside flex-offset [data-qits-pickable] popovers and flyout submenus nested in [data-qits-pick-overlay] without geometry shift (qits-6202)', async () => {
    const iframe = await frameWith(
      '<style>' +
        'body { margin: 0; background: rgb(255, 255, 255); }' +
        '.dock { position: fixed; left: 16px; bottom: 16px; z-index: 2147483000; display: flex; flex-direction: column; gap: 8px; }' +
        '.top-row { display: flex; align-items: center; gap: 8px; }' +
        '.agents-dock, .work-dock { position: relative; display: flex; align-items: center; }' +
        '.dock-btn { width: 44px; height: 44px; background: rgb(255, 0, 0); border: 0; }' +
        '.work-popover { position: absolute; left: calc(100% + 8px); bottom: 0; width: 160px; padding: 8px; background: rgb(31, 41, 55); box-sizing: border-box; }' +
        '.work-row { display: block; width: 100%; height: 32px; background: rgb(37, 99, 235); border: 0; }' +
        '</style>' +
        '<div class="dock" data-qits-pick-overlay="">' +
        '  <div class="top-row">' +
        '    <div class="agents-dock"><button class="dock-btn">A</button></div>' +
        '    <div class="work-dock">' +
        '      <div class="work-popover" data-qits-pickable="">' +
        '        <button id="work-row" class="work-row">Item</button>' +
        '      </div>' +
        '      <button class="dock-btn">W</button>' +
        '    </div>' +
        '  </div>' +
        '</div>',
      { width: 400, height: 260 },
    );
    const row = iframe.contentDocument!.getElementById('work-row')!;

    const shot = await captureElementScreenshot(row);
    expect(shot).toBeDefined();
    expect(shot!.width).toBe(144);
    expect(shot!.height).toBe(32);
    expect(shot!.backdropColor).toBe('rgb(31, 41, 55)');
    expect(shot!.colorScheme).toBe('dark');

    const img = await decodePngPixels(shot!.dataBase64);
    const bluePixels = countMatchingPixels(img, (r, g, b, a) => a > 200 && b > 200 && r < 80);
    const redPixels = countMatchingPixels(
      img,
      (r, g, b, a) => a > 200 && r > 220 && g < 30 && b < 30,
    );
    // Entire row is blue (no 52px horizontal shift from dropped .agents-dock) and zero red dock button bleed.
    expect(bluePixels).toBeGreaterThan(img.width * img.height * 0.7);
    expect(redPixels).toBe(0);
  });
});
