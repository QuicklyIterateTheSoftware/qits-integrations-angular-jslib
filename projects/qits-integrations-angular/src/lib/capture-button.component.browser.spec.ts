import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { QitsCaptureButton } from './capture-button.component';
import { resetCaptureForTesting, setCaptureRelay } from './capture-config';
import type { CapturePayload } from './capture-payload';

/**
 * The full gesture — pick an element, then freeze this very document — needs a real layout engine,
 * so this runs in Vitest browser mode.
 */

const RELAY = {
  ingestUrl: 'http://qits:8080/api/capture',
  resourceAttributes: { 'qits.repository.id': 'repo-1', 'qits.workspace.id': 'work-1' },
};

async function gunzipJson(body: ArrayBuffer): Promise<CapturePayload> {
  const stream = new Response(body).body!.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json() as Promise<CapturePayload>;
}

describe('QitsCaptureButton', () => {
  let fixture: ComponentFixture<QitsCaptureButton>;
  let originalFetch: typeof fetch;
  let hrefBefore: string;
  let target: HTMLElement;

  beforeEach(() => {
    originalFetch = window.fetch;
    hrefBefore = location.href;
    setCaptureRelay(RELAY);
    // The pick target: a leaf inside a custom app-* component, appended to the real document.
    target = document.createElement('app-widget');
    target.innerHTML = '<button id="go">Go</button>';
    document.body.appendChild(target);
    fixture = TestBed.createComponent(QitsCaptureButton);
    fixture.detectChanges();
  });

  afterEach(() => {
    window.fetch = originalFetch;
    resetCaptureForTesting();
    target.remove();
    document.querySelectorAll('[data-qits-pick-overlay]').forEach((n) => {
      if (n.tagName.toLowerCase() !== 'qits-capture-button') {
        n.remove();
      }
    });
  });

  function stubFetch(
    response: Partial<Response> | Promise<Partial<Response>>,
  ): ReturnType<typeof vi.fn> {
    const mock = vi.fn().mockReturnValue(Promise.resolve(response));
    window.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  function pressButton(): void {
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('button.qits-capture-button')!
      .click();
  }

  function pick(element: Element): void {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }

  async function waitForDialog(): Promise<HTMLElement> {
    let dialog: HTMLElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      dialog = (fixture.nativeElement as HTMLElement).querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
    });
    return dialog!;
  }

  function typeNoteAndSubmit(note: string): void {
    const root = fixture.nativeElement as HTMLElement;
    const textarea = root.querySelector('textarea.qits-capture-note') as HTMLTextAreaElement;
    textarea.value = note;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    (root.querySelector('button.qits-capture-submit') as HTMLButtonElement).click();
  }

  it('press → pick → note dialog → gzip POST carrying note, screenshot, picked-first HTML, selection and identity → filed toast', async () => {
    let releaseIngest!: (r: Partial<Response>) => void;
    const mock = stubFetch(new Promise<Partial<Response>>((r) => (releaseIngest = r)));

    pressButton();
    // Picking: the button reflects the armed state and won't re-arm.
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector(
      'button.qits-capture-button',
    ) as HTMLButtonElement;
    expect(button.classList.contains('qits-capture-picking')).toBe(true);
    expect(button.disabled).toBe(true);
    expect(mock).not.toHaveBeenCalled();

    pick(target.querySelector('#go')!);
    const dialog = await waitForDialog();
    expect(dialog.hasAttribute('data-qits-pick-overlay')).toBe(true);
    expect(mock).not.toHaveBeenCalled();

    typeNoteAndSubmit('The Go button has wrong contrast');
    await vi.waitFor(() => expect(mock).toHaveBeenCalled());

    releaseIngest({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-1' } }),
    });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('.qits-capture-filed')?.textContent,
      ).toContain('Filed qits-1');
    });
    expect(location.href).toBe(hrefBefore);

    const [url, init] = mock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(RELAY.ingestUrl);
    const payload = await gunzipJson(init.body as ArrayBuffer);
    expect(payload.identity).toEqual({
      'qits.repository.id': 'repo-1',
      'qits.workspace.id': 'work-1',
    });
    expect(payload.note).toBe('The Go button has wrong contrast');
    // Real PNG screenshot captured from the undisturbed page before the dialog opened.
    expect(payload.screenshot?.mimeType).toBe('image/png');
    expect(payload.screenshot?.dataBase64.length).toBeGreaterThan(0);
    expect(payload.screenshot?.width).toBeGreaterThan(0);
    expect(payload.screenshot?.height).toBeGreaterThan(0);
    // Picked-element-first frozen HTML; never captures the button or note dialog.
    expect(payload.dom.html.startsWith('<!doctype html><!-- qits-picked --><app-widget')).toBe(
      true,
    );
    expect(payload.dom.html).toContain('data-qits-picked="true"');
    expect(payload.dom.html).not.toContain('<qits-capture-button');
    expect(payload.dom.html).not.toContain('qits-capture-dialog');
    // The pick's owning app-* component is frozen alongside, with its provenance.
    expect(payload.selection?.component).toBe('app-widget');
    expect(payload.selection?.tag).toBe('button');
    expect(payload.selection?.selector).toBe('#go');
    expect(payload.selection?.html.startsWith('<app-widget')).toBe(true);
    expect(payload.selection?.html).toContain('data-qits-picked="true"');
  });

  it('cancelling the note dialog (Cancel button) returns to idle without posting', async () => {
    const mock = stubFetch({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-1' } }),
    });

    pressButton();
    pick(target.querySelector('#go')!);
    await waitForDialog();

    (
      (fixture.nativeElement as HTMLElement).querySelector(
        'button.qits-capture-cancel',
      ) as HTMLButtonElement
    ).click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).querySelector('[role="dialog"]')).toBeNull();
      const button = (fixture.nativeElement as HTMLElement).querySelector(
        'button.qits-capture-button',
      ) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });
    expect(mock).not.toHaveBeenCalled();
  });

  it('cancelling the note dialog (Escape) returns to idle without posting', async () => {
    const mock = stubFetch({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-1' } }),
    });

    pressButton();
    pick(target.querySelector('#go')!);
    await waitForDialog();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).querySelector('[role="dialog"]')).toBeNull();
    });
    expect(mock).not.toHaveBeenCalled();
  });

  it('cancelling the pick (Escape) returns to idle without opening the dialog or posting', async () => {
    const mock = stubFetch({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-1' } }),
    });

    pressButton();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    await vi.waitFor(() => {
      fixture.detectChanges();
      const button = (fixture.nativeElement as HTMLElement).querySelector(
        'button.qits-capture-button',
      ) as HTMLButtonElement;
      expect(button.classList.contains('qits-capture-picking')).toBe(false);
      expect(button.disabled).toBe(false);
    });
    expect((fixture.nativeElement as HTMLElement).querySelector('[role="dialog"]')).toBeNull();
    expect(mock).not.toHaveBeenCalled();
    expect(location.href).toBe(hrefBefore);
  });

  it('omits screenshot and still posts when canvas screenshot capture fails', async () => {
    const mock = stubFetch({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-3' } }),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        (el as HTMLCanvasElement).toDataURL = () => {
          throw new DOMException('Tainted canvas', 'SecurityError');
        };
      }
      return el;
    }) as typeof document.createElement);

    try {
      pressButton();
      pick(target.querySelector('#go')!);
      await waitForDialog();
      typeNoteAndSubmit('Canvas fallback note');
      await vi.waitFor(() => expect(mock).toHaveBeenCalled());

      const [, init] = mock.mock.calls[0] as [string, RequestInit];
      const payload = await gunzipJson(init.body as ArrayBuffer);
      expect(payload.note).toBe('Canvas fallback note');
      expect('screenshot' in payload).toBe(false);
      expect(payload.dom.html).toContain('data-qits-picked="true"');
      expect(warn).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('a failed ingest shows a retry-able toast — and a re-pick re-posts', async () => {
    const failing = stubFetch({ status: 500 } as Partial<Response>);

    pressButton();
    pick(target.querySelector('#go')!);
    await waitForDialog();
    typeNoteAndSubmit('');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('.qits-capture-toast'),
      ).not.toBeNull();
    });
    expect(location.href).toBe(hrefBefore);
    expect(failing).toHaveBeenCalledTimes(1);

    // The app is undisturbed and the button pressable — the next press re-arms the whole gesture.
    stubFetch({ status: 201, json: () => Promise.resolve({ work: { qualifiedId: 'qits-2' } }) });
    pressButton();
    pick(target.querySelector('#go')!);
    await waitForDialog();
    typeNoteAndSubmit('Retry note');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('.qits-capture-filed')?.textContent,
      ).toContain('Filed qits-2');
    });
    expect((fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')).toBeNull();
  });
});
