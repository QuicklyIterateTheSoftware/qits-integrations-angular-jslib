import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  CAPTURE_TOAST_AUTO_DISMISS_MS,
  CAPTURE_TOAST_TIMEOUT_MS,
  QitsCaptureButton,
} from './capture-button.component';
import { resetCaptureForTesting, setCaptureRelay } from './capture-config';
import {
  QITS_ELEMENT_SHARE,
  type QitsElementShareHandler,
  type QitsElementShareRequest,
  type QitsElementShareResult,
  type QitsElementShareTarget,
} from './element-share';

const RELAY = {
  ingestUrl: 'http://qits:8080/api/capture',
  resourceAttributes: { 'qits.repository.id': 'repo-1' },
};

const TARGETS: readonly QitsElementShareTarget[] = [
  { id: 'agent-1', label: 'Alpha Agent', detail: 'AGY · qits' },
];

describe('QitsCaptureButton toast notifications', () => {
  let fixture: ComponentFixture<QitsCaptureButton>;
  let realSetTimeout: typeof globalThis.setTimeout;
  let originalFetch: typeof fetch;
  let originalDecode: typeof HTMLImageElement.prototype.decode | undefined;
  let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
  let originalToDataURL: typeof HTMLCanvasElement.prototype.toDataURL;
  let originalCreateObjectURL: typeof URL.createObjectURL;
  let originalRevokeObjectURL: typeof URL.revokeObjectURL;
  let target: HTMLButtonElement;
  let listTargetsMock: ReturnType<typeof vi.fn<() => Promise<readonly QitsElementShareTarget[]>>>;
  let sendMock: ReturnType<
    typeof vi.fn<(req: QitsElementShareRequest) => Promise<QitsElementShareResult | void>>
  >;

  beforeEach(() => {
    realSetTimeout = globalThis.setTimeout.bind(globalThis);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // jsdom has no matchMedia; capture-payload reads .matches.
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    originalFetch = window.fetch;
    originalDecode = HTMLImageElement.prototype.decode;
    originalGetContext = HTMLCanvasElement.prototype.getContext;
    originalToDataURL = HTMLCanvasElement.prototype.toDataURL;
    originalCreateObjectURL = URL.createObjectURL;
    originalRevokeObjectURL = URL.revokeObjectURL;

    HTMLImageElement.prototype.decode = vi.fn().mockResolvedValue(undefined);
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      scale: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      fillStyle: '',
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = vi
      .fn()
      .mockReturnValue('data:image/png;base64,iVBORw0KGgo=');
    URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-preview');
    URL.revokeObjectURL = vi.fn();

    setCaptureRelay(RELAY);

    target = document.createElement('button');
    target.id = 'unit-target';
    target.textContent = 'Target';
    target.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 120,
        bottom: 40,
        width: 120,
        height: 40,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(target);

    listTargetsMock = vi.fn(async () => TARGETS);
    sendMock = vi.fn(async () => ({ summary: 'Sent screenshot to Alpha Agent' }));
    const handler: QitsElementShareHandler = {
      listTargets: () => listTargetsMock(),
      preferredTargetId: () => 'agent-1',
      send: (req) => sendMock(req),
    };

    TestBed.configureTestingModule({
      providers: [{ provide: QITS_ELEMENT_SHARE, useValue: handler }],
    });
    fixture = TestBed.createComponent(QitsCaptureButton);
    fixture.detectChanges();
  });

  afterEach(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    fixture.destroy();
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.fetch = originalFetch;
    if (originalDecode) {
      HTMLImageElement.prototype.decode = originalDecode;
    } else {
      delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
    }
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    HTMLCanvasElement.prototype.toDataURL = originalToDataURL;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    resetCaptureForTesting();
    target.remove();
    document.querySelectorAll('[data-qits-pick-overlay]').forEach((n) => {
      if (n.tagName.toLowerCase() !== 'qits-capture-button') {
        n.remove();
      }
    });
  });

  function rootEl(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function realTick(ms = 5): Promise<void> {
    return new Promise<void>((resolve) => realSetTimeout(resolve, ms));
  }

  async function waitForCondition(predicate: () => boolean, description: string): Promise<void> {
    for (let i = 0; i < 400; i++) {
      fixture.detectChanges();
      if (predicate()) {
        return;
      }
      await realTick(5);
    }
    throw new Error(`Timed out waiting for ${description}`);
  }

  function stubFetch(
    response: Partial<Response> | Promise<Partial<Response>>,
  ): ReturnType<typeof vi.fn> {
    const mock = vi.fn().mockReturnValue(Promise.resolve(response));
    window.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  async function completeCaptureFlow(response: Partial<Response>): Promise<void> {
    stubFetch(response);
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-button')!.click();
    fixture.detectChanges();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await waitForCondition(
      () => rootEl().querySelector('[role="dialog"]') !== null,
      'capture note dialog',
    );
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-submit')!.click();
    await waitForCondition(
      () => rootEl().querySelector('.qits-capture-toast') !== null,
      'capture toast',
    );
  }

  async function completeShareFlow(): Promise<void> {
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    fixture.detectChanges();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await waitForCondition(
      () => rootEl().querySelector('[role="dialog"]') !== null,
      'share preview dialog',
    );
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    await waitForCondition(
      () => rootEl().querySelector('.qits-capture-toast') !== null,
      'share-sent toast',
    );
  }

  async function triggerShareErrorFlow(error: Error): Promise<void> {
    listTargetsMock.mockRejectedValueOnce(error);
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    fixture.detectChanges();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await waitForCondition(
      () => rootEl().querySelector('.qits-capture-toast') !== null,
      'share-error toast',
    );
  }

  it('defaults CAPTURE_TOAST_TIMEOUT_MS to 5000 ms', () => {
    expect(CAPTURE_TOAST_AUTO_DISMISS_MS).toBe(5_000);
    expect(TestBed.inject(CAPTURE_TOAST_TIMEOUT_MS)).toBe(5_000);
  });

  it('auto-dismisses filed toast after 5000 ms and clears toast state back to idle', async () => {
    await completeCaptureFlow({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-42' } }),
    });

    const toast = rootEl().querySelector('.qits-capture-toast')!;
    expect(toast.getAttribute('role')).toBe('status');
    expect(toast.classList.contains('qits-capture-filed')).toBe(true);
    expect(toast.querySelector('.qits-capture-toast-message')?.textContent?.trim()).toBe(
      'Filed qits-42',
    );
    const closeBtn = toast.querySelector<HTMLButtonElement>('button.qits-capture-toast-close')!;
    expect(closeBtn).not.toBeNull();
    expect(closeBtn.getAttribute('aria-label')).toBe('Dismiss notification');
    expect(closeBtn.getAttribute('title')).toBe('Dismiss');
    expect(closeBtn.classList.contains('qits-capture-button')).toBe(false);
    expect(rootEl().querySelectorAll('button.qits-capture-button')).toHaveLength(2);

    vi.advanceTimersByTime(CAPTURE_TOAST_AUTO_DISMISS_MS - 1);
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).not.toBeNull();

    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    const instance = fixture.componentInstance as unknown as {
      state: () => string;
      filed: () => string;
    };
    expect(instance.state()).toBe('idle');
    expect(instance.filed()).toBe('');
  });

  it('auto-dismisses share-sent toast after 5000 ms and clears toast state back to idle', async () => {
    await completeShareFlow();

    const toast = rootEl().querySelector('.qits-capture-toast')!;
    expect(toast.getAttribute('role')).toBe('status');
    expect(toast.classList.contains('qits-capture-filed')).toBe(true);
    expect(toast.querySelector('.qits-capture-toast-message')?.textContent?.trim()).toBe(
      'Sent screenshot to Alpha Agent',
    );

    vi.advanceTimersByTime(CAPTURE_TOAST_AUTO_DISMISS_MS - 1);
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).not.toBeNull();

    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    const instance = fixture.componentInstance as unknown as {
      state: () => string;
      shareSummary: () => string;
    };
    expect(instance.state()).toBe('idle');
    expect(instance.shareSummary()).toBe('');
  });

  it('keeps capture error toast visible past 5000 ms and dismisses immediately via X button', async () => {
    await completeCaptureFlow({ status: 500 });

    const toast = rootEl().querySelector('.qits-capture-toast')!;
    expect(toast.getAttribute('role')).toBe('alert');
    expect(toast.classList.contains('qits-capture-filed')).toBe(false);
    expect(toast.querySelector('.qits-capture-toast-message')?.textContent?.trim()).toBe(
      'Capture failed — press to retry',
    );

    vi.advanceTimersByTime(30_000);
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).not.toBeNull();

    // Non-modal toast never intercepts Escape.
    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    document.dispatchEvent(escEvent);
    fixture.detectChanges();
    expect(escEvent.defaultPrevented).toBe(false);
    expect(rootEl().querySelector('.qits-capture-toast')).not.toBeNull();

    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-toast-close')!.click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();
    expect((fixture.componentInstance as unknown as { state: () => string }).state()).toBe('idle');
  });

  it('keeps share-error toast visible past 5000 ms and dismisses immediately via X button', async () => {
    await triggerShareErrorFlow(new Error('Targets unavailable'));

    const toast = rootEl().querySelector('.qits-capture-toast')!;
    expect(toast.getAttribute('role')).toBe('alert');
    expect(toast.classList.contains('qits-capture-filed')).toBe(false);
    expect(toast.querySelector('.qits-capture-toast-message')?.textContent?.trim()).toBe(
      'Targets unavailable',
    );

    vi.advanceTimersByTime(30_000);
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).not.toBeNull();

    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-toast-close')!.click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    const instance = fixture.componentInstance as unknown as {
      state: () => string;
      shareError: () => string;
    };
    expect(instance.state()).toBe('idle');
    expect(instance.shareError()).toBe('');
  });

  it('dismisses filed and share-sent toasts immediately on X click and cancels pending timer', async () => {
    await completeCaptureFlow({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-43' } }),
    });
    expect(vi.getTimerCount()).toBe(1);

    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-toast-close')!.click();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    fixture.detectChanges();
    expect(vi.getTimerCount()).toBe(0);
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    await completeShareFlow();
    expect(vi.getTimerCount()).toBe(1);

    clearSpy.mockClear();
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-toast-close')!.click();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    fixture.detectChanges();
    expect(vi.getTimerCount()).toBe(0);
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();
  });

  it('cancels pending toast timer when starting a new capture or element share flow', async () => {
    // Start new capture while filed toast timer is active.
    await completeCaptureFlow({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-44' } }),
    });
    expect(vi.getTimerCount()).toBe(1);

    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-button')!.click();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    fixture.detectChanges();
    expect(vi.getTimerCount()).toBe(0);
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    vi.advanceTimersByTime(CAPTURE_TOAST_AUTO_DISMISS_MS + 1_000);
    fixture.detectChanges();
    expect(
      rootEl()
        .querySelector<HTMLButtonElement>('button.qits-capture-button')!
        .classList.contains('qits-capture-picking'),
    ).toBe(true);

    // Cancel picking via Escape before starting next scenario.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await waitForCondition(
      () =>
        !rootEl()
          .querySelector<HTMLButtonElement>('button.qits-capture-button')!
          .classList.contains('qits-capture-picking'),
      'capture pick cancel',
    );

    // Start new element share while share-sent toast timer is active.
    await completeShareFlow();
    expect(vi.getTimerCount()).toBe(1);

    clearSpy.mockClear();
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    fixture.detectChanges();
    expect(vi.getTimerCount()).toBe(0);
    expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();

    vi.advanceTimersByTime(CAPTURE_TOAST_AUTO_DISMISS_MS + 1_000);
    fixture.detectChanges();
    expect(
      rootEl()
        .querySelector<HTMLButtonElement>('button.qits-element-share-button')!
        .classList.contains('qits-capture-picking'),
    ).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await waitForCondition(
      () =>
        !rootEl()
          .querySelector<HTMLButtonElement>('button.qits-element-share-button')!
          .classList.contains('qits-capture-picking'),
      'share pick cancel',
    );
  });

  it('clears pending toast timer on component destroy with no post-destroy side effects', async () => {
    await completeCaptureFlow({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-45' } }),
    });
    expect(vi.getTimerCount()).toBe(1);

    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    fixture.destroy();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    expect(() => vi.advanceTimersByTime(CAPTURE_TOAST_AUTO_DISMISS_MS + 1_000)).not.toThrow();
  });

  it('does not schedule a timer when an in-flight capture submit resolves after destroy', async () => {
    let releaseIngest!: (r: Partial<Response>) => void;
    const mockFetch = stubFetch(new Promise<Partial<Response>>((r) => (releaseIngest = r)));

    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-button')!.click();
    fixture.detectChanges();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await waitForCondition(
      () => rootEl().querySelector('[role="dialog"]') !== null,
      'capture note dialog',
    );

    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-submit')!.click();
    await waitForCondition(() => mockFetch.mock.calls.length > 0, 'capture POST dispatch');

    fixture.destroy();
    releaseIngest({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-46' } }),
    });
    await realTick(20);

    expect(vi.getTimerCount()).toBe(0);
  });
});
