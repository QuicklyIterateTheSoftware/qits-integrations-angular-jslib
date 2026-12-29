import { captureScreenshot } from './screenshot-capture';

/**
 * Screenshot rendering uses SVG `<foreignObject>` + `<canvas>.toDataURL('image/png')` and needs a
 * real browser layout/raster engine, so this runs in Vitest browser mode.
 */

function frameWith(html: string): Promise<HTMLIFrameElement> {
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.style.width = '320px';
    iframe.style.height = '200px';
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
    // Decode the base64 payload and verify the PNG signature (\x89PNG\r\n\x1a\n).
    const raw = atob(shot!.dataBase64);
    const header = Array.from(raw.slice(0, 8), (ch) => ch.charCodeAt(0));
    expect(header).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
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
