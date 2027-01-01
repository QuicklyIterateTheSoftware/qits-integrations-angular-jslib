import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { userEvent } from 'vitest/browser';
import { CAPTURE_TOAST_TIMEOUT_MS, QitsCaptureButton } from './capture-button.component';
import { resetCaptureForTesting, setCaptureRelay } from './capture-config';
import type { CapturePayload } from './capture-payload';
import {
  QITS_ELEMENT_SHARE,
  type QitsElementShareHandler,
  type QitsElementShareRequest,
  type QitsElementShareResult,
  type QitsElementShareTarget,
} from './element-share';
import { provideQitsBearerSignIn } from './sign-in/provide-qits-bearer-sign-in';
import { QITS_SIGN_IN_FETCH, QitsTokens } from './sign-in/qits-tokens';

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

  it('omits the second floating button when QITS_ELEMENT_SHARE is not provided', () => {
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('button.qits-capture-button')).toHaveLength(1);
    expect(root.querySelector('button.qits-element-share-button')).toBeNull();
  });
});

describe('QitsCaptureButton with QITS_ELEMENT_SHARE', () => {
  let fixture: ComponentFixture<QitsCaptureButton>;
  let hrefBefore: string;
  let hostArea: HTMLElement;
  let linkTarget: HTMLAnchorElement;
  let buttonTarget: HTMLButtonElement;
  let targets: QitsElementShareTarget[];
  let preferredId: string | null;
  let sendMock: ReturnType<
    typeof vi.fn<(req: QitsElementShareRequest) => Promise<QitsElementShareResult | void>>
  >;
  let listTargetsMock: ReturnType<typeof vi.fn<() => Promise<readonly QitsElementShareTarget[]>>>;

  beforeEach(() => {
    hrefBefore = location.href;
    targets = [
      { id: 'agent-1', label: 'Alpha Agent', detail: 'AGY · qits' },
      { id: 'agent-2', label: 'Beta Agent', detail: 'CLAUDE · qits' },
    ];
    preferredId = 'agent-2';
    listTargetsMock = vi.fn(async () => targets);
    sendMock = vi.fn(async (req: QitsElementShareRequest) => ({
      summary: `Sent screenshot to ${targets.find((t) => t.id === req.targetId)?.label ?? req.targetId}`,
    }));

    const handler: QitsElementShareHandler = {
      listTargets: () => listTargetsMock(),
      preferredTargetId: () => preferredId,
      send: (req) => sendMock(req),
    };

    hostArea = document.createElement('div');
    hostArea.style.padding = '16px';
    hostArea.style.background = 'rgb(15, 23, 42)';
    linkTarget = document.createElement('a');
    linkTarget.id = 'share-link';
    linkTarget.href = '#should-never-navigate';
    linkTarget.textContent = 'Interactive Link';
    linkTarget.style.display = 'inline-block';
    linkTarget.style.width = '140px';
    linkTarget.style.height = '36px';
    linkTarget.style.background = 'rgb(37, 99, 235)';
    linkTarget.style.color = 'white';

    buttonTarget = document.createElement('button');
    buttonTarget.id = 'share-btn';
    buttonTarget.textContent = 'Interactive Action';
    buttonTarget.style.width = '110px';
    buttonTarget.style.height = '32px';
    buttonTarget.style.background = 'rgb(22, 163, 74)';
    buttonTarget.style.color = 'white';

    hostArea.append(linkTarget, buttonTarget);
    document.body.appendChild(hostArea);

    TestBed.configureTestingModule({
      providers: [{ provide: QITS_ELEMENT_SHARE, useValue: handler }],
    });
    fixture = TestBed.createComponent(QitsCaptureButton);
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fixture.destroy();
    TestBed.resetTestingModule();
    hostArea.remove();
    document.querySelectorAll('[data-qits-pick-overlay]').forEach((n) => {
      if (n.tagName.toLowerCase() !== 'qits-capture-button') {
        n.remove();
      }
    });
  });

  function rootEl(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function pressShareButton(): void {
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
  }

  async function waitForPreviewDialog(): Promise<HTMLElement> {
    let dialog: HTMLElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      dialog = rootEl().querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
    });
    return dialog!;
  }

  function tapElement(el: HTMLElement): void {
    const rect = el.getBoundingClientRect();
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.top + rect.height / 2);
    const mkTouch = (type: 'touchstart' | 'touchend'): Event => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      const touch = { clientX: x, clientY: y } as Touch;
      Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [touch] });
      Object.defineProperty(ev, 'changedTouches', { value: [touch] });
      return ev;
    };
    el.dispatchEvent(mkTouch('touchstart'));
    el.dispatchEvent(mkTouch('touchend'));
  }

  it('renders the second button beside the camera button, never navigates or auto-submits on click, previews element-only PNG, and sends cleanly', async () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');
    const linkClicked = vi.fn();
    linkTarget.addEventListener('click', linkClicked);

    let releaseSend!: (res: QitsElementShareResult) => void;
    sendMock.mockImplementationOnce(
      () => new Promise<QitsElementShareResult>((r) => (releaseSend = r)),
    );

    expect(rootEl().querySelectorAll('button.qits-capture-button')).toHaveLength(2);

    pressShareButton();
    fixture.detectChanges();

    // Both floating buttons are disabled while picking so the two flows never collide.
    const buttons = rootEl().querySelectorAll<HTMLButtonElement>('button.qits-capture-button');
    expect(buttons[0].disabled).toBe(true);
    expect(buttons[1].disabled).toBe(true);
    expect(buttons[1].classList.contains('qits-capture-picking')).toBe(true);

    // Click interactive <a href> — must not navigate, invoke its handler, or auto-submit.
    linkTarget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    linkTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(linkClicked).not.toHaveBeenCalled();
    expect(location.href).toBe(hrefBefore);
    expect(sendMock).not.toHaveBeenCalled();

    const dialog = await waitForPreviewDialog();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.hasAttribute('data-qits-pick-overlay')).toBe(true);
    expect(sendMock).not.toHaveBeenCalled();

    const img = dialog.querySelector<HTMLImageElement>('img.qits-element-share-preview-img')!;
    expect(img).not.toBeNull();
    expect(img.src.startsWith('blob:')).toBe(true);
    const previewObjectUrl = img.src;
    await img.decode();
    expect(img.naturalWidth).toBeGreaterThan(0);
    expect(img.naturalWidth).toBeLessThanOrEqual(280); // element-only (140px * dpr<=2), not viewport

    const meta = dialog.querySelector('.qits-element-share-meta')!.textContent!;
    expect(meta).toContain('<a>');
    expect(meta).toContain('#share-link');
    expect(meta).toContain('140');
    expect(meta).toContain('36');

    // Pre-selected to preferredTargetId ('agent-2').
    const select = dialog.querySelector<HTMLSelectElement>('select.qits-element-share-select')!;
    expect(select.value).toBe('agent-2');

    const noteInput = dialog.querySelector<HTMLTextAreaElement>('textarea.qits-capture-note')!;
    noteInput.value = 'Fix padding on this link';
    noteInput.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();

    const sendBtn = dialog.querySelector<HTMLButtonElement>('button.qits-element-share-send')!;
    sendBtn.click();
    fixture.detectChanges();

    expect(sendBtn.disabled).toBe(true);
    expect(sendBtn.textContent?.trim()).toBe('Sending…');
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));

    const req = sendMock.mock.calls[0][0];
    expect(req.targetId).toBe('agent-2');
    expect(req.note).toBe('Fix padding on this link');
    expect(req.screenshot.mimeType).toBe('image/png');
    expect(req.screenshot.tag).toBe('a');
    expect(req.screenshot.selector).toBe('#share-link');
    expect(req.screenshot.blob.type).toBe('image/png');
    expect(req.screenshot.blob.size).toBeGreaterThan(0);

    releaseSend({ summary: 'Sent screenshot to Beta Agent' });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
      expect(rootEl().querySelector('[role="status"]')?.textContent).toContain(
        'Sent screenshot to Beta Agent',
      );
    });
    expect(revokeSpy).toHaveBeenCalledWith(previewObjectUrl);
    expect(location.href).toBe(hrefBefore);
  });

  it('shows empty-agent state and disables Send when no active running agents exist', async () => {
    targets = [];
    preferredId = null;

    pressShareButton();
    buttonTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const dialog = await waitForPreviewDialog();

    expect(dialog.querySelector('select.qits-element-share-select')).toBeNull();
    expect(dialog.querySelector('.qits-element-share-empty')?.textContent).toContain(
      'No active running agents available',
    );
    const sendBtn = dialog.querySelector<HTMLButtonElement>('button.qits-element-share-send')!;
    expect(sendBtn.disabled).toBe(true);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('supports Re-pick, revoking the old preview URL and capturing the newly picked element', async () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

    pressShareButton();
    linkTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const firstDialog = await waitForPreviewDialog();
    const firstUrl = firstDialog.querySelector<HTMLImageElement>(
      'img.qits-element-share-preview-img',
    )!.src;

    firstDialog.querySelector<HTMLButtonElement>('button.qits-element-share-repick')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
      expect(document.querySelector('[data-qits-pick-cancel]')).not.toBeNull();
    });
    expect(revokeSpy).toHaveBeenCalledWith(firstUrl);

    buttonTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const secondDialog = await waitForPreviewDialog();
    expect(secondDialog.querySelector('.qits-element-share-meta')?.textContent).toContain(
      '#share-btn',
    );
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('closes on Cancel and Escape without sending and revokes the preview object URL', async () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

    pressShareButton();
    buttonTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const dialog1 = await waitForPreviewDialog();
    const url1 = dialog1.querySelector<HTMLImageElement>('img.qits-element-share-preview-img')!.src;
    dialog1.querySelector<HTMLButtonElement>('button.qits-element-share-cancel')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    });
    expect(revokeSpy).toHaveBeenCalledWith(url1);
    expect(sendMock).not.toHaveBeenCalled();

    pressShareButton();
    buttonTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const dialog2 = await waitForPreviewDialog();
    const url2 = dialog2.querySelector<HTMLImageElement>('img.qits-element-share-preview-img')!.src;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    });
    expect(revokeSpy).toHaveBeenCalledWith(url2);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('keeps dialog open with inline alert, preview, target, and note on send failure and allows retry', async () => {
    sendMock
      .mockRejectedValueOnce(new Error('Agent container is unreachable'))
      .mockResolvedValueOnce({ summary: 'Sent screenshot to Alpha Agent' });

    pressShareButton();
    buttonTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const dialog = await waitForPreviewDialog();

    const noteInput = dialog.querySelector<HTMLTextAreaElement>('textarea.qits-capture-note')!;
    noteInput.value = 'Check button border';
    noteInput.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();

    dialog.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
        'Agent container is unreachable',
      );
    });

    // Preview, note, and selected target remain intact.
    expect(
      dialog.querySelector<HTMLImageElement>('img.qits-element-share-preview-img')?.src,
    ).toMatch(/^blob:/);
    expect(dialog.querySelector<HTMLTextAreaElement>('textarea.qits-capture-note')?.value).toBe(
      'Check button border',
    );
    const select = dialog.querySelector<HTMLSelectElement>('select.qits-element-share-select')!;
    expect(select.value).toBe('agent-2');

    // Switch target to Alpha Agent and retry.
    select.value = 'agent-1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges();
    dialog.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
      expect(rootEl().querySelector('[role="status"]')?.textContent).toContain(
        'Sent screenshot to Alpha Agent',
      );
    });
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock.mock.calls[1][0].targetId).toBe('agent-1');
    expect(sendMock.mock.calls[1][0].note).toBe('Check button border');
  });

  it('revokes preview object URL on component destroy', async () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

    pressShareButton();
    buttonTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const dialog = await waitForPreviewDialog();
    const previewUrl = dialog.querySelector<HTMLImageElement>(
      'img.qits-element-share-preview-img',
    )!.src;

    fixture.destroy();
    expect(revokeSpy).toHaveBeenCalledWith(previewUrl);
  });

  it('supports mobile touch tap flow without navigation or auto-submit', async () => {
    const linkClicked = vi.fn();
    linkTarget.addEventListener('click', linkClicked);

    pressShareButton();
    tapElement(linkTarget);

    expect(linkClicked).not.toHaveBeenCalled();
    expect(location.href).toBe(hrefBefore);
    expect(sendMock).not.toHaveBeenCalled();

    const dialog = await waitForPreviewDialog();
    const img = dialog.querySelector<HTMLImageElement>('img.qits-element-share-preview-img')!;
    expect(img.src.startsWith('blob:')).toBe(true);
    expect(dialog.querySelector('.qits-element-share-meta')?.textContent).toContain('#share-link');

    dialog.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
      expect(rootEl().querySelector('[role="status"]')?.textContent).toContain(
        'Sent screenshot to Beta Agent',
      );
    });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(location.href).toBe(hrefBefore);
  });

  it('remains backwards-compatible without optional persistence hooks (no Saved badge or Clear button)', async () => {
    const preferredSpy = vi.fn((active?: readonly QitsElementShareTarget[]) => {
      expect(active).toEqual(targets);
      return preferredId;
    });
    fixture.destroy();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: QITS_ELEMENT_SHARE,
          useValue: {
            listTargets: () => listTargetsMock(),
            preferredTargetId: preferredSpy,
            send: (req) => sendMock(req),
          } satisfies QitsElementShareHandler,
        },
      ],
    });
    fixture = TestBed.createComponent(QitsCaptureButton);
    fixture.detectChanges();

    pressShareButton();
    buttonTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const dialog = await waitForPreviewDialog();

    expect(preferredSpy).toHaveBeenCalledTimes(1);
    expect(dialog.querySelector('.qits-element-share-saved')).toBeNull();
    expect(dialog.querySelector('button.qits-element-share-clear')).toBeNull();
    expect(dialog.querySelector('.qits-element-share-notice')).toBeNull();
    const select = dialog.querySelector<HTMLSelectElement>('select.qits-element-share-select')!;
    expect(select.value).toBe('agent-2');
    select.value = 'agent-1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges();
    expect(dialog.querySelector('.qits-element-share-saved')).toBeNull();
    expect(dialog.querySelector('button.qits-element-share-clear')).toBeNull();
  });
});

describe('QitsCaptureButton semi-persistent target routing', () => {
  let fixture: ComponentFixture<QitsCaptureButton>;
  let hostArea: HTMLElement;
  let targetEl: HTMLButtonElement;
  let secondEl: HTMLButtonElement;
  let targets: QitsElementShareTarget[];
  let voiceLiveId: string | null;
  let routeAgentId: string | null;
  let persistedId: string | null;
  let listTargetsMock: ReturnType<typeof vi.fn<() => Promise<readonly QitsElementShareTarget[]>>>;
  let setPersistedMock: ReturnType<typeof vi.fn<(id: string | null) => void>>;
  let sendMock: ReturnType<
    typeof vi.fn<(req: QitsElementShareRequest) => Promise<QitsElementShareResult | void>>
  >;

  beforeEach(() => {
    targets = [
      { id: 'agent-1', label: 'Alpha Agent', detail: 'AGY · qits' },
      { id: 'agent-2', label: 'Beta Agent', detail: 'CLAUDE · qits' },
      { id: 'agent-3', label: 'Gamma Agent', detail: 'CODEX · qits' },
    ];
    voiceLiveId = null;
    routeAgentId = null;
    persistedId = null;
    listTargetsMock = vi.fn(async () => targets);
    setPersistedMock = vi.fn((id: string | null) => {
      persistedId = id;
    });
    sendMock = vi.fn(async (req: QitsElementShareRequest) => ({
      summary: `Sent screenshot to ${targets.find((t) => t.id === req.targetId)?.label ?? req.targetId}`,
    }));

    const handler: QitsElementShareHandler = {
      listTargets: () => listTargetsMock(),
      preferredTargetId: (active) => {
        const ids = active ? new Set(active.map((t) => t.id)) : null;
        if (voiceLiveId && (!ids || ids.has(voiceLiveId))) {
          return voiceLiveId;
        }
        if (persistedId && (!ids || ids.has(persistedId))) {
          return persistedId;
        }
        if (routeAgentId && (!ids || ids.has(routeAgentId))) {
          return routeAgentId;
        }
        return null;
      },
      persistedTargetId: () => persistedId,
      setPersistedTargetId: (id) => setPersistedMock(id),
      send: (req) => sendMock(req),
    };

    hostArea = document.createElement('div');
    targetEl = document.createElement('button');
    targetEl.id = 'persist-target-1';
    targetEl.textContent = 'Target 1';
    targetEl.style.width = '100px';
    targetEl.style.height = '32px';

    secondEl = document.createElement('button');
    secondEl.id = 'persist-target-2';
    secondEl.textContent = 'Target 2';
    secondEl.style.width = '100px';
    secondEl.style.height = '32px';

    hostArea.append(targetEl, secondEl);
    document.body.appendChild(hostArea);

    TestBed.configureTestingModule({
      providers: [{ provide: QITS_ELEMENT_SHARE, useValue: handler }],
    });
    fixture = TestBed.createComponent(QitsCaptureButton);
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fixture.destroy();
    TestBed.resetTestingModule();
    hostArea.remove();
    document.querySelectorAll('[data-qits-pick-overlay]').forEach((n) => {
      if (n.tagName.toLowerCase() !== 'qits-capture-button') {
        n.remove();
      }
    });
  });

  function rootEl(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  async function pickAndOpenDialog(el: HTMLElement = targetEl): Promise<HTMLElement> {
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    fixture.detectChanges();
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    let dialog: HTMLElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      dialog = rootEl().querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
    });
    return dialog!;
  }

  it('persists target on select change across Re-pick, Cancel, and subsequent captures', async () => {
    const dialog1 = await pickAndOpenDialog(targetEl);
    const select1 = dialog1.querySelector<HTMLSelectElement>('select.qits-element-share-select')!;
    expect(select1.value).toBe('agent-1');
    expect(dialog1.querySelector('.qits-element-share-saved')).toBeNull();
    expect(dialog1.querySelector('button.qits-element-share-clear')).toBeNull();

    // Change selection to Beta Agent — immediately persisted.
    select1.value = 'agent-2';
    select1.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges();

    expect(setPersistedMock).toHaveBeenCalledWith('agent-2');
    expect(persistedId).toBe('agent-2');
    expect(dialog1.querySelector('.qits-element-share-saved')?.textContent?.trim()).toBe('Saved');
    expect(dialog1.querySelector('button.qits-element-share-clear')).not.toBeNull();

    // Re-pick keeps Beta Agent pre-selected and Saved.
    dialog1.querySelector<HTMLButtonElement>('button.qits-element-share-repick')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
      expect(document.querySelector('[data-qits-pick-cancel]')).not.toBeNull();
    });
    secondEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    let dialog2: HTMLElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      dialog2 = rootEl().querySelector('[role="dialog"]');
      expect(dialog2).not.toBeNull();
    });
    expect(
      dialog2!.querySelector<HTMLSelectElement>('select.qits-element-share-select')!.value,
    ).toBe('agent-2');
    expect(dialog2!.querySelector('.qits-element-share-saved')?.textContent?.trim()).toBe('Saved');

    // Cancel preserves persisted choice for the next capture.
    dialog2!.querySelector<HTMLButtonElement>('button.qits-element-share-cancel')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    });

    const dialog3 = await pickAndOpenDialog(targetEl);
    expect(
      dialog3.querySelector<HTMLSelectElement>('select.qits-element-share-select')!.value,
    ).toBe('agent-2');
    expect(dialog3.querySelector('.qits-element-share-saved')?.textContent?.trim()).toBe('Saved');
  });

  it('persists the accepted default target on first Send when unpinned and pre-selects it next time', async () => {
    const dialog1 = await pickAndOpenDialog();
    expect(
      dialog1.querySelector<HTMLSelectElement>('select.qits-element-share-select')!.value,
    ).toBe('agent-1');
    expect(persistedId).toBeNull();

    dialog1.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    });

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][0].targetId).toBe('agent-1');
    expect(setPersistedMock).toHaveBeenCalledWith('agent-1');
    expect(persistedId).toBe('agent-1');

    // Re-order targets so agent-3 is first — persisted agent-1 still pre-selects automatically.
    targets = [
      { id: 'agent-3', label: 'Gamma Agent', detail: 'CODEX · qits' },
      { id: 'agent-1', label: 'Alpha Agent', detail: 'AGY · qits' },
    ];
    const dialog2 = await pickAndOpenDialog();
    expect(
      dialog2.querySelector<HTMLSelectElement>('select.qits-element-share-select')!.value,
    ).toBe('agent-1');
    expect(dialog2.querySelector('.qits-element-share-saved')?.textContent?.trim()).toBe('Saved');
  });

  it('clears persisted target via Clear saved, re-evaluates fallback, and stays cleared across Cancel or Send', async () => {
    persistedId = 'agent-2';
    routeAgentId = 'agent-3';

    const dialog1 = await pickAndOpenDialog();
    const select1 = dialog1.querySelector<HTMLSelectElement>('select.qits-element-share-select')!;
    expect(select1.value).toBe('agent-2');
    expect(dialog1.querySelector('.qits-element-share-saved')?.textContent?.trim()).toBe('Saved');

    dialog1.querySelector<HTMLButtonElement>('button.qits-element-share-clear')!.click();
    fixture.detectChanges();

    expect(setPersistedMock).toHaveBeenCalledWith(null);
    expect(persistedId).toBeNull();
    expect(dialog1.querySelector('.qits-element-share-saved')).toBeNull();
    expect(dialog1.querySelector('button.qits-element-share-clear')).toBeNull();
    // Fallback re-evaluated preferredTargetId(targets) → routeAgentId ('agent-3').
    expect(select1.value).toBe('agent-3');

    // Sending after Clear saved without re-selecting must NOT re-persist.
    setPersistedMock.mockClear();
    dialog1.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    });
    expect(sendMock.mock.calls[0][0].targetId).toBe('agent-3');
    expect(setPersistedMock).not.toHaveBeenCalled();
    expect(persistedId).toBeNull();

    // Repeat with Cancel: clearing stays cleared after Cancel too.
    persistedId = 'agent-2';
    routeAgentId = null;
    const dialog2 = await pickAndOpenDialog();
    dialog2.querySelector<HTMLButtonElement>('button.qits-element-share-clear')!.click();
    fixture.detectChanges();
    expect(
      dialog2.querySelector<HTMLSelectElement>('select.qits-element-share-select')!.value,
    ).toBe('agent-1');
    dialog2.querySelector<HTMLButtonElement>('button.qits-element-share-cancel')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    });
    expect(persistedId).toBeNull();
  });

  it('auto-clears a stale persisted target, shows a non-blocking notice, and falls back cleanly', async () => {
    persistedId = 'agent-stopped';
    routeAgentId = 'agent-3';

    const dialog = await pickAndOpenDialog();
    expect(setPersistedMock).toHaveBeenCalledWith(null);
    expect(persistedId).toBeNull();
    expect(dialog.querySelector('.qits-element-share-notice')?.textContent?.trim()).toBe(
      'Previous saved target is no longer active.',
    );
    expect(dialog.querySelector('.qits-element-share-saved')).toBeNull();
    expect(dialog.querySelector('button.qits-element-share-clear')).toBeNull();
    // Fell back to preferredTargetId(targets) → routeAgentId ('agent-3').
    const select = dialog.querySelector<HTMLSelectElement>('select.qits-element-share-select')!;
    expect(select.value).toBe('agent-3');
    // Send remains enabled (non-blocking notice).
    expect(
      dialog.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.disabled,
    ).toBe(false);

    // Changing selection clears the stale notice and saves the new choice.
    select.value = 'agent-2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges();
    expect(dialog.querySelector('.qits-element-share-notice')).toBeNull();
    expect(persistedId).toBe('agent-2');
    expect(dialog.querySelector('.qits-element-share-saved')?.textContent?.trim()).toBe('Saved');
  });

  it('does not wipe persisted target when listTargets throws a transient error', async () => {
    persistedId = 'agent-2';
    listTargetsMock.mockRejectedValueOnce(new Error('Network unavailable'));

    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    fixture.detectChanges();
    targetEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="alert"]')?.textContent).toContain(
        'Network unavailable',
      );
    });
    expect(setPersistedMock).not.toHaveBeenCalled();
    expect(persistedId).toBe('agent-2');
  });

  it('prioritizes active Voice Live over persisted target without clobbering saved target or breaking manual override', async () => {
    persistedId = 'agent-2';
    voiceLiveId = 'agent-1';

    let releaseSend!: (res: QitsElementShareResult) => void;
    sendMock.mockImplementationOnce(
      () => new Promise<QitsElementShareResult>((r) => (releaseSend = r)),
    );

    const dialog1 = await pickAndOpenDialog();
    const select1 = dialog1.querySelector<HTMLSelectElement>('select.qits-element-share-select')!;
    expect(select1.value).toBe('agent-1');
    expect(dialog1.querySelector('.qits-element-share-saved')?.textContent?.trim()).toBe(
      'Saved: Beta Agent',
    );
    const clearBtn = dialog1.querySelector<HTMLButtonElement>('button.qits-element-share-clear')!;
    expect(clearBtn.disabled).toBe(false);

    // Send to Voice Live target — Clear button disables during send, and saved Beta Agent is not clobbered.
    dialog1.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    fixture.detectChanges();
    expect(clearBtn.disabled).toBe(true);
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    expect(sendMock.mock.calls[0][0].targetId).toBe('agent-1');

    releaseSend({ summary: 'Sent screenshot to Alpha Agent' });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    });
    expect(setPersistedMock).not.toHaveBeenCalled();
    expect(persistedId).toBe('agent-2');

    // Manual override in the dialog while Voice Live is active is never fought and delivers cleanly.
    const dialog2 = await pickAndOpenDialog();
    const select2 = dialog2.querySelector<HTMLSelectElement>('select.qits-element-share-select')!;
    expect(select2.value).toBe('agent-1');

    select2.value = 'agent-3';
    select2.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges();
    expect(select2.value).toBe('agent-3');
    expect(persistedId).toBe('agent-3');
    expect(dialog2.querySelector('.qits-element-share-saved')?.textContent?.trim()).toBe('Saved');

    dialog2.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    });
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock.mock.calls[1][0].targetId).toBe('agent-3');
  });
});

describe('QitsCaptureButton toast auto-dismiss and close button', () => {
  const SHORT_TIMEOUT_MS = 150;
  let fixture: ComponentFixture<QitsCaptureButton>;
  let originalFetch: typeof fetch;
  let hostArea: HTMLElement;
  let targetEl: HTMLButtonElement;
  let listTargetsMock: ReturnType<typeof vi.fn<() => Promise<readonly QitsElementShareTarget[]>>>;
  let sendMock: ReturnType<
    typeof vi.fn<(req: QitsElementShareRequest) => Promise<QitsElementShareResult | void>>
  >;

  beforeEach(() => {
    originalFetch = window.fetch;
    setCaptureRelay(RELAY);

    const targets: QitsElementShareTarget[] = [
      { id: 'agent-1', label: 'Alpha Agent', detail: 'AGY · qits' },
    ];
    listTargetsMock = vi.fn(async () => targets);
    sendMock = vi.fn(async () => ({
      summary: 'Sent screenshot to Alpha Agent — ready for review in workspace',
    }));

    const handler: QitsElementShareHandler = {
      listTargets: () => listTargetsMock(),
      preferredTargetId: () => 'agent-1',
      send: (req) => sendMock(req),
    };

    hostArea = document.createElement('app-toast-host');
    targetEl = document.createElement('button');
    targetEl.id = 'toast-target';
    targetEl.textContent = 'Toast Target';
    targetEl.style.width = '120px';
    targetEl.style.height = '36px';
    hostArea.appendChild(targetEl);
    document.body.appendChild(hostArea);

    TestBed.configureTestingModule({
      providers: [
        { provide: QITS_ELEMENT_SHARE, useValue: handler },
        { provide: CAPTURE_TOAST_TIMEOUT_MS, useValue: SHORT_TIMEOUT_MS },
      ],
    });
    fixture = TestBed.createComponent(QitsCaptureButton);
    fixture.detectChanges();
  });

  afterEach(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    vi.restoreAllMocks();
    fixture.destroy();
    TestBed.resetTestingModule();
    window.fetch = originalFetch;
    resetCaptureForTesting();
    hostArea.remove();
    document.querySelectorAll('[data-qits-pick-overlay]').forEach((n) => {
      if (n.tagName.toLowerCase() !== 'qits-capture-button') {
        n.remove();
      }
    });
  });

  function rootEl(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function stubFetch(response: Partial<Response>): ReturnType<typeof vi.fn> {
    const mock = vi.fn().mockReturnValue(Promise.resolve(response));
    window.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  async function runCaptureToToast(response: Partial<Response>): Promise<HTMLElement> {
    stubFetch(response);
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-button')!.click();
    fixture.detectChanges();
    targetEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).not.toBeNull();
    });
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-submit')!.click();
    let toast: HTMLElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      toast = rootEl().querySelector('.qits-capture-toast');
      expect(toast).not.toBeNull();
    });
    return toast!;
  }

  async function runShareToToast(): Promise<HTMLElement> {
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    fixture.detectChanges();
    targetEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).not.toBeNull();
    });
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    let toast: HTMLElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      toast = rootEl().querySelector('.qits-capture-toast');
      expect(toast).not.toBeNull();
    });
    return toast!;
  }

  async function runShareErrorToToast(message: string): Promise<HTMLElement> {
    listTargetsMock.mockRejectedValueOnce(new Error(message));
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    fixture.detectChanges();
    targetEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    let toast: HTMLElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      toast = rootEl().querySelector('.qits-capture-toast');
      expect(toast).not.toBeNull();
    });
    return toast!;
  }

  function expectCloseButtonAtTopRight(toast: HTMLElement): HTMLButtonElement {
    const closeBtn = toast.querySelector<HTMLButtonElement>('button.qits-capture-toast-close')!;
    const msgEl = toast.querySelector<HTMLElement>('.qits-capture-toast-message')!;
    expect(closeBtn).not.toBeNull();
    expect(closeBtn.getAttribute('aria-label')).toBe('Dismiss notification');
    expect(closeBtn.classList.contains('qits-capture-button')).toBe(false);
    expect(rootEl().querySelectorAll('button.qits-capture-button')).toHaveLength(2);

    const toastRect = toast.getBoundingClientRect();
    const msgRect = msgEl.getBoundingClientRect();
    const closeRect = closeBtn.getBoundingClientRect();
    expect(closeRect.width).toBeGreaterThan(0);
    expect(closeRect.height).toBeGreaterThan(0);
    // Pinned near the top-right corner of the toast and cleanly to the right of the message.
    expect(closeRect.top).toBeGreaterThanOrEqual(toastRect.top - 1);
    expect(closeRect.top - toastRect.top).toBeLessThanOrEqual(12);
    expect(closeRect.right).toBeLessThanOrEqual(toastRect.right + 1);
    expect(toastRect.right - closeRect.right).toBeLessThanOrEqual(12);
    expect(closeRect.left).toBeGreaterThanOrEqual(msgRect.right - 1);
    return closeBtn;
  }

  it('renders top-right X close button and dismisses filed, error, share-sent, and share-error toasts immediately', async () => {
    // Use a long timeout so manual clicks are deterministic.
    fixture.destroy();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: QITS_ELEMENT_SHARE,
          useValue: {
            listTargets: () => listTargetsMock(),
            preferredTargetId: () => 'agent-1',
            send: (req) => sendMock(req),
          } satisfies QitsElementShareHandler,
        },
        { provide: CAPTURE_TOAST_TIMEOUT_MS, useValue: 60_000 },
      ],
    });
    fixture = TestBed.createComponent(QitsCaptureButton);
    fixture.detectChanges();

    // 1. filed toast
    const filedToast = await runCaptureToToast({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-901' } }),
    });
    expect(filedToast.getAttribute('role')).toBe('status');
    expectCloseButtonAtTopRight(filedToast).click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    // 2. error toast
    const errorToast = await runCaptureToToast({ status: 500 });
    expect(errorToast.getAttribute('role')).toBe('alert');
    expectCloseButtonAtTopRight(errorToast).click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    // 3. share-sent toast (multi-line text verifies top-right alignment)
    const shareSentToast = await runShareToToast();
    expect(shareSentToast.getAttribute('role')).toBe('status');
    expectCloseButtonAtTopRight(shareSentToast).click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    // 4. share-error toast
    const shareErrorToast = await runShareErrorToToast(
      'Unable to reach agent service right now — please retry shortly',
    );
    expect(shareErrorToast.getAttribute('role')).toBe('alert');
    expectCloseButtonAtTopRight(shareErrorToast).click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();
  });

  it('auto-dismisses filed and share-sent toasts in Chromium while keeping error and share-error until X is clicked', async () => {
    // filed auto-dismisses
    const filedToast = await runCaptureToToast({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-902' } }),
    });
    expect(filedToast.textContent).toContain('Filed qits-902');
    await vi.waitFor(
      () => {
        fixture.detectChanges();
        expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();
      },
      { timeout: 1_500 },
    );

    // share-sent auto-dismisses
    const shareSentToast = await runShareToToast();
    expect(shareSentToast.textContent).toContain('Sent screenshot to Alpha Agent');
    await vi.waitFor(
      () => {
        fixture.detectChanges();
        expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();
      },
      { timeout: 1_500 },
    );

    // capture error stays visible past the timeout until X is clicked
    await runCaptureToToast({ status: 500 });
    await new Promise((r) => setTimeout(r, SHORT_TIMEOUT_MS + 150));
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast[role="alert"]')).not.toBeNull();
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-toast-close')!.click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    // share-error stays visible past the timeout until X is clicked
    await runShareErrorToToast('Agent list failed');
    await new Promise((r) => setTimeout(r, SHORT_TIMEOUT_MS + 150));
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast[role="alert"]')).not.toBeNull();
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-toast-close')!.click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();
  });

  it('cancels the pending toast timer when starting a new capture or share flow', async () => {
    await runCaptureToToast({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-903' } }),
    });
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-button')!.click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    await new Promise((r) => setTimeout(r, SHORT_TIMEOUT_MS + 150));
    fixture.detectChanges();
    expect(
      rootEl()
        .querySelector<HTMLButtonElement>('button.qits-capture-button')!
        .classList.contains('qits-capture-picking'),
    ).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        rootEl()
          .querySelector<HTMLButtonElement>('button.qits-capture-button')!
          .classList.contains('qits-capture-picking'),
      ).toBe(false);
    });

    await runShareToToast();
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    await new Promise((r) => setTimeout(r, SHORT_TIMEOUT_MS + 150));
    fixture.detectChanges();
    expect(
      rootEl()
        .querySelector<HTMLButtonElement>('button.qits-element-share-button')!
        .classList.contains('qits-capture-picking'),
    ).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        rootEl()
          .querySelector<HTMLButtonElement>('button.qits-element-share-button')!
          .classList.contains('qits-capture-picking'),
      ).toBe(false);
    });
  });

  it('clears the pending toast timer cleanly on fixture destroy', async () => {
    const clearSpy = vi.spyOn(window, 'clearTimeout');
    await runShareToToast();
    fixture.destroy();
    expect(clearSpy).toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, SHORT_TIMEOUT_MS + 100));
  });
});

describe('QitsCaptureButton host menu & focus isolation in Chromium (qits-6158)', () => {
  const WORKSPACES_INGEST = 'https://workspaces.qits.example.org/workspaces/api/capture';
  let fixture: ComponentFixture<QitsCaptureButton>;
  let originalFetch: typeof fetch;
  let hostContainer: HTMLElement;
  let hostInput: HTMLInputElement;
  let hostTarget: HTMLButtonElement;
  let hostDocClick: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let hostDocPointerDown: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let hostDocPointerUp: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let hostDocMouseDown: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let hostDocMouseUp: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let hostDocAuxClick: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let hostDocKeyDown: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let hostInputBlur: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let hostInputKeyDown: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let sendMock: ReturnType<
    typeof vi.fn<(req: QitsElementShareRequest) => Promise<QitsElementShareResult | void>>
  >;

  beforeEach(() => {
    originalFetch = window.fetch;
    setCaptureRelay({
      ingestUrl: WORKSPACES_INGEST,
      resourceAttributes: { 'qits.repository.id': 'repo-1' },
    });

    hostContainer = document.createElement('div');
    hostContainer.style.padding = '24px';
    hostContainer.style.display = 'flex';
    hostContainer.style.gap = '12px';

    hostInput = document.createElement('input');
    hostInput.id = 'browser-host-combobox';
    hostInput.type = 'text';
    hostInput.value = 'open-combobox';
    hostInput.style.width = '180px';
    hostInput.style.height = '32px';

    hostTarget = document.createElement('button');
    hostTarget.id = 'browser-host-target';
    hostTarget.type = 'button';
    hostTarget.textContent = 'Host Button';
    hostTarget.style.width = '120px';
    hostTarget.style.height = '36px';

    hostContainer.append(hostInput, hostTarget);
    document.body.appendChild(hostContainer);

    hostDocClick = vi.fn();
    hostDocPointerDown = vi.fn();
    hostDocPointerUp = vi.fn();
    hostDocMouseDown = vi.fn();
    hostDocMouseUp = vi.fn();
    hostDocAuxClick = vi.fn();
    hostDocKeyDown = vi.fn();
    hostInputBlur = vi.fn();
    hostInputKeyDown = vi.fn();

    // Register host listeners BEFORE mounting QitsCaptureButton (matches real host app order).
    document.addEventListener('click', hostDocClick);
    document.addEventListener('pointerdown', hostDocPointerDown);
    document.addEventListener('pointerup', hostDocPointerUp);
    document.addEventListener('mousedown', hostDocMouseDown);
    document.addEventListener('mouseup', hostDocMouseUp);
    document.addEventListener('auxclick', hostDocAuxClick);
    document.addEventListener('keydown', hostDocKeyDown);
    hostInput.addEventListener('blur', hostInputBlur);
    hostInput.addEventListener('keydown', hostInputKeyDown);

    sendMock = vi.fn(async () => ({ summary: 'Sent screenshot to Alpha Agent' }));
    const handler: QitsElementShareHandler = {
      listTargets: async () => [
        { id: 'agent-1', label: 'Alpha Agent', detail: 'AGY · qits' },
        { id: 'agent-2', label: 'Beta Agent', detail: 'CLAUDE · qits' },
      ],
      preferredTargetId: () => 'agent-1',
      send: (req) => sendMock(req),
    };

    TestBed.configureTestingModule({
      providers: [
        { provide: QITS_ELEMENT_SHARE, useValue: handler },
        { provide: CAPTURE_TOAST_TIMEOUT_MS, useValue: 60_000 },
        provideQitsBearerSignIn({
          clientId: 'qits-spa',
          platformDomain: 'qits.example.org',
          callbackRoute: false,
        }),
        {
          provide: QitsTokens,
          useValue: { accessToken: async () => 'tok-browser-iso', retryToken: async () => null },
        },
        {
          provide: QITS_SIGN_IN_FETCH,
          useValue: async () =>
            new Response(
              JSON.stringify({
                agents: [
                  {
                    agentId: 'agy-iso',
                    workspaceRowId: 7,
                    runState: 'RUNNING',
                    harness: 'AGY',
                    sessionName: 'Iso Agent',
                    projectSlug: 'qits',
                    activity: 'IDLE',
                  },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        },
      ],
    });
    fixture = TestBed.createComponent(QitsCaptureButton);
    fixture.detectChanges();
  });

  afterEach(() => {
    document.removeEventListener('click', hostDocClick);
    document.removeEventListener('pointerdown', hostDocPointerDown);
    document.removeEventListener('pointerup', hostDocPointerUp);
    document.removeEventListener('mousedown', hostDocMouseDown);
    document.removeEventListener('mouseup', hostDocMouseUp);
    document.removeEventListener('auxclick', hostDocAuxClick);
    document.removeEventListener('keydown', hostDocKeyDown);
    hostInput.removeEventListener('blur', hostInputBlur);
    hostInput.removeEventListener('keydown', hostInputKeyDown);
    vi.restoreAllMocks();
    fixture.destroy();
    TestBed.resetTestingModule();
    window.fetch = originalFetch;
    resetCaptureForTesting();
    hostContainer.remove();
    document.querySelectorAll('[data-qits-pick-overlay]').forEach((n) => {
      if (n.tagName.toLowerCase() !== 'qits-capture-button') {
        n.remove();
      }
    });
  });

  function rootEl(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function clearHostSpies(): void {
    hostDocClick.mockClear();
    hostDocPointerDown.mockClear();
    hostDocPointerUp.mockClear();
    hostDocMouseDown.mockClear();
    hostDocMouseUp.mockClear();
    hostDocAuxClick.mockClear();
    hostDocKeyDown.mockClear();
    hostInputBlur.mockClear();
    hostInputKeyDown.mockClear();
  }

  it('preserves host input focus and suppresses host document listeners across dock, Agents popover, picker Cancel, and toast clicks', async () => {
    hostInput.focus();
    expect(document.activeElement).toBe(hostInput);
    clearHostSpies();

    // 1. Open Agents popover, click Refresh, then click Close via real browser clicks.
    const agentsBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!;
    await userEvent.click(agentsBtn);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('button.qits-agent-item')).not.toBeNull();
    });
    expect(document.activeElement).toBe(hostInput);
    expect(hostInputBlur).not.toHaveBeenCalled();
    expect(hostDocClick).not.toHaveBeenCalled();
    expect(hostDocPointerDown).not.toHaveBeenCalled();

    const refreshBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agents-refresh')!;
    await userEvent.click(refreshBtn);
    fixture.detectChanges();
    expect(document.activeElement).toBe(hostInput);
    expect(hostInputBlur).not.toHaveBeenCalled();
    expect(hostDocClick).not.toHaveBeenCalled();
    expect(hostDocPointerDown).not.toHaveBeenCalled();

    // Outside click still closes Agents popover via document:pointerdown.
    await userEvent.click(hostTarget);
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();
    expect(hostDocPointerDown).toHaveBeenCalled();

    // Re-focus host input and test camera dock button + picker Cancel.
    hostInput.focus();
    expect(document.activeElement).toBe(hostInput);
    clearHostSpies();

    const cameraBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-capture-button')!;
    await userEvent.click(cameraBtn);
    fixture.detectChanges();
    const cancelPickBtn = document.querySelector<HTMLButtonElement>('[data-qits-pick-cancel]')!;
    expect(cancelPickBtn).not.toBeNull();
    expect(document.activeElement).toBe(hostInput);
    expect(hostInputBlur).not.toHaveBeenCalled();

    await userEvent.click(cancelPickBtn);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.querySelector('[data-qits-pick-cancel]')).toBeNull();
    });
    expect(document.activeElement).toBe(hostInput);
    expect(hostInputBlur).not.toHaveBeenCalled();
    expect(hostDocPointerDown).not.toHaveBeenCalled();
    expect(hostDocMouseDown).not.toHaveBeenCalled();
    expect(hostDocPointerUp).not.toHaveBeenCalled();
    expect(hostDocMouseUp).not.toHaveBeenCalled();
    expect(hostDocAuxClick).not.toHaveBeenCalled();
    expect(hostDocClick).not.toHaveBeenCalled();

    // 2. Complete an element-share pick + send, then dismiss toast with X while preserving focus.
    const shareBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!;
    await userEvent.click(shareBtn);
    fixture.detectChanges();
    await userEvent.click(hostTarget);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).not.toBeNull();
    });
    expect(document.activeElement).toBe(hostInput);
    expect(hostInputBlur).not.toHaveBeenCalled();
    expect(hostDocPointerDown).not.toHaveBeenCalled();
    expect(hostDocClick).not.toHaveBeenCalled();

    const sendBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-send')!;
    await userEvent.click(sendBtn);
    let toastClose: HTMLButtonElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      toastClose = rootEl().querySelector<HTMLButtonElement>('button.qits-capture-toast-close');
      expect(toastClose).not.toBeNull();
    });
    expect(document.activeElement).toBe(hostInput);

    await userEvent.click(toastClose!);
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();
    expect(document.activeElement).toBe(hostInput);
    expect(hostInputBlur).not.toHaveBeenCalled();
    expect(hostDocPointerDown).not.toHaveBeenCalled();
    expect(hostDocClick).not.toHaveBeenCalled();
  });

  it('keeps capture note and element-share dialog textareas, selects, and labels focusable and interactive by mouse and keyboard', async () => {
    window.fetch = vi.fn().mockResolvedValue({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-6158' } }),
    }) as unknown as typeof fetch;

    // 1. Capture note dialog: clicking label focuses textarea, typing updates value, submit posts.
    await userEvent.click(rootEl().querySelector<HTMLButtonElement>('button.qits-capture-button')!);
    await userEvent.click(hostTarget);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('textarea#qits-capture-note-input')).not.toBeNull();
    });

    const noteLabel = rootEl().querySelector<HTMLLabelElement>(
      'label[for="qits-capture-note-input"]',
    )!;
    const noteTextarea = rootEl().querySelector<HTMLTextAreaElement>(
      'textarea#qits-capture-note-input',
    )!;
    hostInput.focus();
    clearHostSpies();

    await userEvent.click(noteLabel);
    expect(document.activeElement).toBe(noteTextarea);
    await userEvent.keyboard('Dialog note works');
    fixture.detectChanges();
    expect(noteTextarea.value).toBe('Dialog note works');
    expect(hostDocClick).not.toHaveBeenCalled();
    expect(hostDocPointerDown).not.toHaveBeenCalled();

    await userEvent.click(rootEl().querySelector<HTMLButtonElement>('button.qits-capture-cancel')!);
    fixture.detectChanges();
    expect(rootEl().querySelector('[role="dialog"]')).toBeNull();

    // 2. Element-share dialog: clicking target label focuses select, changing option works,
    //    clicking note label focuses textarea and typing works.
    await userEvent.click(
      rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!,
    );
    await userEvent.click(hostTarget);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('select#qits-element-share-target')).not.toBeNull();
    });

    const targetLabel = rootEl().querySelector<HTMLLabelElement>(
      'label[for="qits-element-share-target"]',
    )!;
    const select = rootEl().querySelector<HTMLSelectElement>('select#qits-element-share-target')!;
    const shareNoteLabel = rootEl().querySelector<HTMLLabelElement>(
      'label[for="qits-element-share-note"]',
    )!;
    const shareNote = rootEl().querySelector<HTMLTextAreaElement>(
      'textarea#qits-element-share-note',
    )!;
    clearHostSpies();

    await userEvent.click(targetLabel);
    expect(document.activeElement).toBe(select);
    await userEvent.selectOptions(select, 'agent-2');
    fixture.detectChanges();
    expect(select.value).toBe('agent-2');

    await userEvent.click(shareNoteLabel);
    expect(document.activeElement).toBe(shareNote);
    await userEvent.keyboard('Focus verified');
    fixture.detectChanges();
    expect(shareNote.value).toBe('Focus verified');
    expect(hostDocClick).not.toHaveBeenCalled();
    expect(hostDocPointerDown).not.toHaveBeenCalled();
  });

  it('intercepts Escape in capture phase over earlier host listeners when an overlay is open and passes through when idle', async () => {
    hostInput.focus();
    clearHostSpies();

    // 1. Idle: Escape reaches host input and host document listeners.
    await userEvent.keyboard('{Escape}');
    expect(hostInputKeyDown).toHaveBeenCalledTimes(1);
    expect(hostDocKeyDown).toHaveBeenCalledTimes(1);
    clearHostSpies();

    // 2. Agents popover open: Escape closes popover and never reaches host listeners.
    await userEvent.click(rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();
    });
    expect(document.activeElement).toBe(hostInput);
    clearHostSpies();

    await userEvent.keyboard('{Escape}');
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();
    expect(hostInputKeyDown).not.toHaveBeenCalled();
    expect(hostDocKeyDown).not.toHaveBeenCalled();

    // 3. Element-share preview dialog open: Escape closes dialog and never reaches host listeners.
    await userEvent.click(
      rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!,
    );
    await userEvent.click(hostTarget);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).not.toBeNull();
    });
    clearHostSpies();

    await userEvent.keyboard('{Escape}');
    fixture.detectChanges();
    expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    expect(hostInputKeyDown).not.toHaveBeenCalled();
    expect(hostDocKeyDown).not.toHaveBeenCalled();

    // 4. Idle again: Escape reaches host listeners normally.
    await userEvent.keyboard('{Escape}');
    expect(hostInputKeyDown).toHaveBeenCalledTimes(1);
    expect(hostDocKeyDown).toHaveBeenCalledTimes(1);
  });
});
