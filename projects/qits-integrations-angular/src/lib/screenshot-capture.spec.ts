import { DATA_QITS_CAPTURE_REDACT } from './document-freeze';
import { captureElementScreenshot } from './screenshot-capture';

const MOCK_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';

function stubBox(el: Element, width = 120, height = 40): void {
  el.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

describe('captureElementScreenshot (unit)', () => {
  let originalDecode: typeof HTMLImageElement.prototype.decode | undefined;
  let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
  let originalToDataURL: typeof HTMLCanvasElement.prototype.toDataURL;
  let host: HTMLDivElement;

  beforeEach(() => {
    originalDecode = HTMLImageElement.prototype.decode;
    originalGetContext = HTMLCanvasElement.prototype.getContext;
    originalToDataURL = HTMLCanvasElement.prototype.toDataURL;

    HTMLImageElement.prototype.decode = vi.fn().mockResolvedValue(undefined);
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      scale: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      fillStyle: '',
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = vi.fn().mockReturnValue(MOCK_PNG_DATA_URL);

    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    host.remove();
    vi.restoreAllMocks();
    if (originalDecode) {
      HTMLImageElement.prototype.decode = originalDecode;
    } else {
      delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
    }
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    HTMLCanvasElement.prototype.toDataURL = originalToDataURL;
  });

  it('returns redacted, scriptless frozen HTML with default #ffffff backdrop and light colorScheme', async () => {
    host.innerHTML = '<div id="card"><span>Hello world</span></div>';
    const card = host.querySelector('#card')!;
    stubBox(card);

    const shot = await captureElementScreenshot(card);
    expect(shot).toBeDefined();
    expect(shot!.backdropColor).toBe('#ffffff');
    expect(shot!.colorScheme).toBe('light');
    expect(shot!.html).toBeDefined();
    expect(shot!.html).toMatch(
      /^<!doctype html><html style="color-scheme: light;"><head><meta charset="utf-8"><style>html,body\{margin:0;padding:0;background:#ffffff;\}<\/style><\/head><body>/,
    );
    expect(shot!.html).toContain('Hello world');
    expect(shot!.html!.endsWith('</body></html>')).toBe(true);
  });

  it('resolves dark backdropColor and dark colorScheme from an opaque dark ancestor', async () => {
    host.style.backgroundColor = 'rgb(16, 24, 40)';
    host.innerHTML = '<div id="panel">Dark content</div>';
    const panel = host.querySelector('#panel')!;
    stubBox(panel);

    const shot = await captureElementScreenshot(panel);
    expect(shot).toBeDefined();
    expect(shot!.backdropColor).toBe('rgb(16, 24, 40)');
    expect(shot!.colorScheme).toBe('dark');
    expect(shot!.html).toContain('style="color-scheme: dark;"');
    expect(shot!.html).toContain('background:rgb(16, 24, 40);');
  });

  it('honors explicit color-scheme CSS property over backdrop luminance', async () => {
    host.style.backgroundColor = 'rgb(255, 255, 255)';
    host.innerHTML = '<div id="forced-dark" style="color-scheme: dark">Forced</div>';
    const el = host.querySelector('#forced-dark')!;
    stubBox(el);

    const shot = await captureElementScreenshot(el);
    expect(shot).toBeDefined();
    expect(shot!.backdropColor).toBe('rgb(255, 255, 255)');
    expect(shot!.colorScheme).toBe('dark');
    expect(shot!.html).toContain('style="color-scheme: dark;"');
  });

  it('strips scripts, embeds, on* handlers, dangerous/external URLs, and unsafe CSS while preserving safe inline data URIs and fragments', async () => {
    const safePng = 'data:image/png;base64,iVBORw0KGgo=';
    host.innerHTML =
      '<div id="dirty" onclick="alert(1)" onmouseover="evil()" style="color: rgb(1, 2, 3); background-image: url(\'https://evil.example/bg.png\'); width: expression(alert(1));">' +
      '<script>window.pwned = true;</script>' +
      '<iframe src="https://evil.example/frame" srcdoc="<script>alert(1)</script>"></iframe>' +
      '<object data="https://evil.example/obj"></object>' +
      '<embed src="https://evil.example/emb">' +
      '<link rel="stylesheet" href="https://evil.example/x.css">' +
      '<a id="js-link" href="  JaVaScRiPt:alert(1)">JS</a>' +
      '<a id="vbs-link" href="vbscript:msgbox(1)">VBS</a>' +
      '<a id="html-data" href="data:text/html,<script>alert(1)</script>">DataHTML</a>' +
      '<a id="svg-data" href="data:image/svg+xml,<svg onload=alert(1)>">DataSVG</a>' +
      '<a id="ext-link" href="https://example.com/out">External</a>' +
      '<a id="frag-link" href="#details">Section</a>' +
      `<img id="safe-img" src="${safePng}" srcset="${safePng} 1x" onload="alert(2)">` +
      '<img id="ext-img" src="https://evil.example/pic.png" srcset="https://evil.example/pic.png 1x" onerror="alert(3)">' +
      '<form action="javascript:alert(4)"><button formaction="https://evil.example/submit">Go</button></form>' +
      `<div id="safe-css" style="background-image: url('${safePng}');">SafeBg</div>` +
      '</div>';
    const dirty = host.querySelector('#dirty')!;
    stubBox(dirty);

    const shot = await captureElementScreenshot(dirty);
    expect(shot).toBeDefined();
    const html = shot!.html!;
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<iframe/i);
    expect(html).not.toMatch(/<object/i);
    expect(html).not.toMatch(/<embed/i);
    expect(html).not.toMatch(/<link/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/vbscript:/i);
    expect(html).not.toMatch(/data:text\/html/i);
    expect(html).not.toMatch(/data:image\/svg\+xml/i);
    expect(html).not.toContain('evil.example');
    expect(html).not.toContain('example.com');
    expect(html).not.toContain('expression(');
    expect(html).not.toContain('srcdoc');

    const parsed = new DOMParser().parseFromString(html, 'text/html');
    expect(parsed.getElementById('js-link')?.hasAttribute('href')).toBe(false);
    expect(parsed.getElementById('vbs-link')?.hasAttribute('href')).toBe(false);
    expect(parsed.getElementById('html-data')?.hasAttribute('href')).toBe(false);
    expect(parsed.getElementById('svg-data')?.hasAttribute('href')).toBe(false);
    expect(parsed.getElementById('ext-link')?.hasAttribute('href')).toBe(false);
    expect(parsed.getElementById('frag-link')?.getAttribute('href')).toBe('#details');
    expect(parsed.getElementById('safe-img')?.getAttribute('src')).toBe(safePng);
    expect(parsed.getElementById('safe-img')?.getAttribute('srcset')).toBe(`${safePng} 1x`);
    expect(parsed.getElementById('ext-img')?.hasAttribute('src')).toBe(false);
    expect(parsed.getElementById('ext-img')?.hasAttribute('srcset')).toBe(false);
    expect(parsed.getElementById('safe-css')?.getAttribute('style')).toContain(safePng);
  });

  it('preserves data-qits-capture-redact on self, ancestors, and descendants in frozen HTML', async () => {
    const secretA = ['secret', 'alpha', '111'].join('-');
    const secretB = ['secret', 'beta', '222'].join('-');
    const secretC = ['secret', 'gamma', '333'].join('-');
    host.innerHTML =
      `<div id="self" ${DATA_QITS_CAPTURE_REDACT} title="${secretA}">${secretA}</div>` +
      `<div ${DATA_QITS_CAPTURE_REDACT}><span id="child" title="${secretB}">${secretB}</span></div>` +
      `<div id="parent"><p>Visible</p><code ${DATA_QITS_CAPTURE_REDACT} data-raw="${secretC}">${secretC}</code></div>`;

    for (const [id, secret] of [
      ['self', secretA],
      ['child', secretB],
      ['parent', secretC],
    ] as const) {
      const el = host.querySelector(`#${id}`)!;
      stubBox(el);
      const shot = await captureElementScreenshot(el);
      expect(shot).toBeDefined();
      expect(shot!.html).toBeDefined();
      expect(shot!.html).not.toContain(secret);
      expect(shot!.html).toContain(DATA_QITS_CAPTURE_REDACT);
      expect(shot!.html).toContain('[redacted]');
    }

    const parentEl = host.querySelector('#parent')!;
    const parentShot = await captureElementScreenshot(parentEl);
    expect(parentShot!.html).toContain('Visible');
  });

  it('wraps table-part roots (tr, td, th, tbody, col) in valid table markup', async () => {
    host.innerHTML =
      '<table><colgroup><col id="c1"></colgroup><tbody id="tb"><tr id="row"><th id="hdr">H</th><td id="cell">C</td></tr></tbody></table>';

    for (const [id, expectedSelector] of [
      ['row', 'table > tbody > tr#row'],
      ['cell', 'table > tbody > tr > td#cell'],
      ['hdr', 'table > tbody > tr > th#hdr'],
      ['tb', 'table > tbody#tb'],
      ['c1', 'table > colgroup > col#c1'],
    ] as const) {
      const el = host.querySelector(`#${id}`)!;
      stubBox(el);
      const shot = await captureElementScreenshot(el);
      expect(shot).toBeDefined();
      expect(shot!.html).toBeDefined();
      const parsed = new DOMParser().parseFromString(shot!.html!, 'text/html');
      expect(parsed.body.querySelector(expectedSelector)).not.toBeNull();
    }
  });

  it('respects options.maxBytes budget while keeping PNG capture intact', async () => {
    const items = Array.from({ length: 60 }, (_, i) => `<li>row number ${i}</li>`).join('');
    host.innerHTML = `<ul id="big">${items}</ul>`;
    const big = host.querySelector('#big')!;
    stubBox(big);

    const uncapped = await captureElementScreenshot(big);
    const capped = await captureElementScreenshot(big, { maxBytes: 500 });
    expect(uncapped?.html).toBeDefined();
    expect(capped?.html).toBeDefined();
    expect(capped!.html!.length).toBeLessThan(uncapped!.html!.length);
  });
});
