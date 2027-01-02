import { DOCUMENT, PLATFORM_ID } from '@angular/core';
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
import { provideQitsBearerSignIn } from './sign-in/provide-qits-bearer-sign-in';
import { QITS_SIGN_IN_FETCH, QitsTokens } from './sign-in/qits-tokens';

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

describe('QitsCaptureButton host menu and focus isolation (qits-6158)', () => {
  const WORKSPACES_INGEST = 'https://workspaces.qits.example.org/workspaces/api/capture';
  let fixture: ComponentFixture<QitsCaptureButton>;
  let originalFetch: typeof fetch;
  let originalDecode: typeof HTMLImageElement.prototype.decode | undefined;
  let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
  let originalToDataURL: typeof HTMLCanvasElement.prototype.toDataURL;
  let originalCreateObjectURL: typeof URL.createObjectURL;
  let originalRevokeObjectURL: typeof URL.revokeObjectURL;
  let target: HTMLButtonElement;
  let hostInput: HTMLInputElement;
  let hostDocEscape: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let hostInputEscape: ReturnType<typeof vi.fn<(event: Event) => void>>;
  let sendMock: ReturnType<
    typeof vi.fn<(req: QitsElementShareRequest) => Promise<QitsElementShareResult | void>>
  >;

  beforeEach(() => {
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

    setCaptureRelay({
      ingestUrl: WORKSPACES_INGEST,
      resourceAttributes: { 'qits.repository.id': 'repo-1' },
    });

    target = document.createElement('button');
    target.id = 'isolation-target';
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

    hostInput = document.createElement('input');
    hostInput.id = 'host-combobox-input';
    document.body.append(target, hostInput);

    // Register earlier bubble-phase Escape listeners BEFORE mounting QitsCaptureButton.
    hostDocEscape = vi.fn();
    hostInputEscape = vi.fn();
    document.addEventListener('keydown', hostDocEscape);
    hostInput.addEventListener('keydown', hostInputEscape);

    const parsedPage = new URL('https://app.myproj.example.org/work');
    const docProxy = new Proxy(document, {
      get(obj, prop, receiver) {
        if (prop === 'location') {
          return {
            href: parsedPage.href,
            hostname: parsedPage.hostname,
            pathname: parsedPage.pathname,
            search: parsedPage.search,
          };
        }
        const value = Reflect.get(obj, prop, receiver);
        return typeof value === 'function' ? value.bind(obj) : value;
      },
    });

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
        { provide: PLATFORM_ID, useValue: 'browser' },
        { provide: DOCUMENT, useValue: docProxy },
        { provide: QITS_ELEMENT_SHARE, useValue: handler },
        provideQitsBearerSignIn({
          clientId: 'qits-spa',
          idpOrigin: 'https://idp.qits.example.org',
          callbackRoute: false,
        }),
        {
          provide: QitsTokens,
          useValue: { accessToken: async () => 'tok-iso', retryToken: async () => null },
        },
        {
          provide: QITS_SIGN_IN_FETCH,
          useValue: async () =>
            new Response(
              JSON.stringify({
                agents: [
                  {
                    agentId: 'agy-1',
                    workspaceRowId: 1,
                    runState: 'RUNNING',
                    harness: 'AGY',
                    sessionName: 'Alpha Session',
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
    document.removeEventListener('keydown', hostDocEscape);
    hostInput.removeEventListener('keydown', hostInputEscape);
    fixture.destroy();
    TestBed.resetTestingModule();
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
    hostInput.remove();
    document.querySelectorAll('[data-qits-pick-overlay]').forEach((n) => {
      if (n.tagName.toLowerCase() !== 'qits-capture-button') {
        n.remove();
      }
    });
  });

  function rootEl(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  async function openCaptureNoteDialog(): Promise<HTMLElement> {
    window.fetch = vi.fn().mockResolvedValue({
      status: 201,
      json: () => Promise.resolve({ work: { qualifiedId: 'qits-500' } }),
    }) as unknown as typeof fetch;
    rootEl().querySelector<HTMLButtonElement>('button.qits-capture-button')!.click();
    fixture.detectChanges();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    let dialog: HTMLElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      dialog = rootEl().querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
    });
    return dialog!;
  }

  async function openSharePreviewDialog(): Promise<HTMLElement> {
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    fixture.detectChanges();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    let dialog: HTMLElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      dialog = rootEl().querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
    });
    return dialog!;
  }

  it('stops pointer/mouse/click/touch propagation at <qits-capture-button> for dock, Agents popover, and toasts while preventing default only on non-editable mousedown', async () => {
    const isolatedEvents = [
      'pointerdown',
      'pointerup',
      'mousedown',
      'mouseup',
      'click',
      'auxclick',
      'contextmenu',
      'touchstart',
      'touchend',
    ] as const;
    const hostSpies = Object.fromEntries(isolatedEvents.map((type) => [type, vi.fn()]));
    for (const type of isolatedEvents) {
      document.addEventListener(type, hostSpies[type]);
    }

    try {
      const dispatchAndAssert = (el: HTMLElement, label: string): void => {
        for (const type of isolatedEvents) {
          const ev =
            type === 'mousedown' ||
            type === 'mouseup' ||
            type === 'click' ||
            type === 'auxclick' ||
            type === 'contextmenu'
              ? new MouseEvent(type, { bubbles: true, cancelable: true })
              : new Event(type, { bubbles: true, cancelable: true });
          el.dispatchEvent(ev);
          expect(hostSpies[type], `${label}: document:${type}`).not.toHaveBeenCalled();
          if (type === 'mousedown') {
            expect(ev.defaultPrevented, `${label}: mousedown defaultPrevented`).toBe(true);
          } else {
            expect(ev.defaultPrevented, `${label}: ${type} defaultPrevented`).toBe(false);
          }
        }
      };

      // 1. Dock buttons
      const agentsBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!;
      const cameraBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-capture-button')!;
      const shareBtn = rootEl().querySelector<HTMLButtonElement>(
        'button.qits-element-share-button',
      )!;
      expect(agentsBtn).not.toBeNull();
      expect(cameraBtn).not.toBeNull();
      expect(shareBtn).not.toBeNull();

      // Open Agents popover via click (does not bubble to host document).
      agentsBtn.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(rootEl().querySelector('button.qits-agent-item')).not.toBeNull();
      });
      expect(hostSpies['click']).not.toHaveBeenCalled();

      // Popover chrome & buttons isolate all 9 events.
      const popoverHeader = rootEl().querySelector<HTMLElement>('.qits-agents-popover-header')!;
      dispatchAndAssert(popoverHeader, 'agents popover header');

      // Close popover via its close button and verify click isolation.
      rootEl().querySelector<HTMLButtonElement>('button.qits-agents-close')!.click();
      fixture.detectChanges();
      expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();
      expect(hostSpies['click']).not.toHaveBeenCalled();

      // Non-click events on dock buttons stay isolated.
      for (const btn of [agentsBtn, cameraBtn, shareBtn]) {
        const pd = new Event('pointerdown', { bubbles: true, cancelable: true });
        const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        const ts = new Event('touchstart', { bubbles: true, cancelable: true });
        const te = new Event('touchend', { bubbles: true, cancelable: true });
        btn.dispatchEvent(pd);
        btn.dispatchEvent(md);
        btn.dispatchEvent(ts);
        btn.dispatchEvent(te);
        expect(pd.defaultPrevented).toBe(false);
        expect(md.defaultPrevented).toBe(true);
        expect(ts.defaultPrevented).toBe(false);
        expect(te.defaultPrevented).toBe(false);
      }
      for (const type of isolatedEvents) {
        expect(hostSpies[type], `dock ${type}`).not.toHaveBeenCalled();
      }

      // 2. Toast body & close button
      const dialog = await openCaptureNoteDialog();
      dialog.querySelector<HTMLButtonElement>('button.qits-capture-submit')!.click();
      let toast: HTMLElement | null = null;
      await vi.waitFor(() => {
        fixture.detectChanges();
        toast = rootEl().querySelector('.qits-capture-toast');
        expect(toast).not.toBeNull();
      });
      dispatchAndAssert(toast!.querySelector<HTMLElement>('.qits-capture-toast-message')!, 'toast');
      toast!.querySelector<HTMLButtonElement>('button.qits-capture-toast-close')!.click();
      fixture.detectChanges();
      expect(rootEl().querySelector('.qits-capture-toast')).toBeNull();
      for (const type of isolatedEvents) {
        expect(hostSpies[type], `toast ${type}`).not.toHaveBeenCalled();
      }
    } finally {
      for (const type of isolatedEvents) {
        document.removeEventListener(type, hostSpies[type]);
      }
    }
  });

  it('keeps dialog textarea, select, and label mousedown un-prevented while still stopping propagation to host document', async () => {
    const hostMouseDown = vi.fn();
    document.addEventListener('mousedown', hostMouseDown);

    try {
      // Capture note dialog: textarea and label do NOT preventDefault; Cancel/Submit DO.
      const noteDialog = await openCaptureNoteDialog();
      const noteTextarea = noteDialog.querySelector<HTMLTextAreaElement>('textarea')!;
      const noteLabel = noteDialog.querySelector<HTMLLabelElement>('label')!;
      const noteCancel = noteDialog.querySelector<HTMLButtonElement>('button.qits-capture-cancel')!;

      const taMd = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      noteTextarea.dispatchEvent(taMd);
      expect(taMd.defaultPrevented).toBe(false);

      const labelMd = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      noteLabel.dispatchEvent(labelMd);
      expect(labelMd.defaultPrevented).toBe(false);

      const textNodeMd = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      noteLabel.firstChild!.dispatchEvent(textNodeMd);
      expect(textNodeMd.defaultPrevented).toBe(false);

      const cancelMd = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      noteCancel.dispatchEvent(cancelMd);
      expect(cancelMd.defaultPrevented).toBe(true);
      expect(hostMouseDown).not.toHaveBeenCalled();

      noteCancel.click();
      fixture.detectChanges();

      // Element-share dialog: select, option, textarea, and labels do NOT preventDefault; buttons DO.
      const shareDialog = await openSharePreviewDialog();
      const select = shareDialog.querySelector<HTMLSelectElement>('select')!;
      const option = select.querySelector<HTMLOptionElement>('option')!;
      const shareTextarea = shareDialog.querySelector<HTMLTextAreaElement>('textarea')!;
      const shareLabel = shareDialog.querySelector<HTMLLabelElement>('label')!;
      const shareCancel = shareDialog.querySelector<HTMLButtonElement>(
        'button.qits-element-share-cancel',
      )!;

      for (const el of [select, option, shareTextarea, shareLabel]) {
        const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        el.dispatchEvent(md);
        expect(md.defaultPrevented, el.tagName).toBe(false);
      }
      const shareCancelMd = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      shareCancel.dispatchEvent(shareCancelMd);
      expect(shareCancelMd.defaultPrevented).toBe(true);
      expect(hostMouseDown).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('mousedown', hostMouseDown);
    }
  });

  it('intercepts Escape in capture phase ahead of earlier-registered host listeners only while an overlay is open', async () => {
    // 1. Idle: Escape passes through untouched to both host input and host document.
    const idleEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    hostInput.dispatchEvent(idleEsc);
    expect(idleEsc.defaultPrevented).toBe(false);
    expect(hostInputEscape).toHaveBeenCalledTimes(1);
    expect(hostDocEscape).toHaveBeenCalledTimes(1);

    hostInputEscape.mockClear();
    hostDocEscape.mockClear();

    // 2. Agents popover open: Escape closes popover and never reaches host listeners.
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();

    const agentsEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    hostInput.dispatchEvent(agentsEsc);
    fixture.detectChanges();
    expect(agentsEsc.defaultPrevented).toBe(true);
    expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();
    expect(hostInputEscape).not.toHaveBeenCalled();
    expect(hostDocEscape).not.toHaveBeenCalled();

    // 3. Capture note dialog open: Escape closes dialog and never reaches host listeners.
    await openCaptureNoteDialog();
    const noteEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(noteEsc);
    fixture.detectChanges();
    expect(noteEsc.defaultPrevented).toBe(true);
    expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    expect(hostDocEscape).not.toHaveBeenCalled();

    // 4. Element-share preview dialog open: Escape closes dialog and never reaches host listeners.
    await openSharePreviewDialog();
    const shareEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    hostInput.dispatchEvent(shareEsc);
    fixture.detectChanges();
    expect(shareEsc.defaultPrevented).toBe(true);
    expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    expect(hostInputEscape).not.toHaveBeenCalled();
    expect(hostDocEscape).not.toHaveBeenCalled();

    // 5. Element-share sending in flight: Escape is still intercepted so host menus stay open,
    //    while the modal dialog stays open until send settles.
    let releaseSend!: (res: QitsElementShareResult) => void;
    sendMock.mockImplementationOnce(
      () => new Promise<QitsElementShareResult>((resolve) => (releaseSend = resolve)),
    );
    const sendingDialog = await openSharePreviewDialog();
    sendingDialog.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    fixture.detectChanges();

    const sendingEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    hostInput.dispatchEvent(sendingEsc);
    fixture.detectChanges();
    expect(sendingEsc.defaultPrevented).toBe(true);
    expect(rootEl().querySelector('[role="dialog"]')).not.toBeNull();
    expect(hostInputEscape).not.toHaveBeenCalled();
    expect(hostDocEscape).not.toHaveBeenCalled();

    releaseSend({ summary: 'Sent screenshot to Alpha Agent' });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).toBeNull();
    });

    // 6. Back to idle (only toast visible): Escape reaches host listeners again.
    const toastEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    hostInput.dispatchEvent(toastEsc);
    expect(toastEsc.defaultPrevented).toBe(false);
    expect(hostInputEscape).toHaveBeenCalledTimes(1);
    expect(hostDocEscape).toHaveBeenCalledTimes(1);
  });

  it('still closes an open Agents popover on outside pointerdown while ignoring inside pointerdown', async () => {
    const hostPointerDown = vi.fn();
    document.addEventListener('pointerdown', hostPointerDown);

    try {
      rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();
      });

      // Inside pointerdown stays open and never reaches host document:pointerdown.
      rootEl()
        .querySelector<HTMLElement>('.qits-agents-popover')!
        .dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
      fixture.detectChanges();
      expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();
      expect(hostPointerDown).not.toHaveBeenCalled();

      // Outside pointerdown closes the Agents popover.
      target.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
      fixture.detectChanges();
      expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();
      expect(hostPointerDown).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('pointerdown', hostPointerDown);
    }
  });

  it('leaves open Agents popover open on Escape and outside pointerdown while picking or capturing, and preserves host Escape isolation (qits-6202)', async () => {
    // Open Agents popover and All agents submenu.
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('button.qits-all-agents-trigger')).not.toBeNull();
    });
    rootEl().querySelector<HTMLButtonElement>('button.qits-all-agents-trigger')!.click();
    fixture.detectChanges();
    expect(rootEl().querySelector('#qits-all-agents-submenu')).not.toBeNull();

    // Start element picker -> popover and submenu stay open.
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();
    expect(rootEl().querySelector('#qits-all-agents-submenu')).not.toBeNull();
    expect(
      rootEl()
        .querySelector<HTMLButtonElement>('button.qits-element-share-button')!
        .classList.contains('qits-capture-picking'),
    ).toBe(true);

    // Outside pointerdown while picking does NOT close the popover.
    target.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();
    expect(rootEl().querySelector('#qits-all-agents-submenu')).not.toBeNull();

    // Escape while picking ends ONLY the picker, isolates host listeners, and leaves popover + submenu open.
    const pickEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    hostInput.dispatchEvent(pickEsc);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        rootEl()
          .querySelector<HTMLButtonElement>('button.qits-element-share-button')!
          .classList.contains('qits-capture-picking'),
      ).toBe(false);
    });
    expect(pickEsc.defaultPrevented).toBe(true);
    expect(hostInputEscape).not.toHaveBeenCalled();
    expect(hostDocEscape).not.toHaveBeenCalled();
    expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();
    expect(rootEl().querySelector('#qits-all-agents-submenu')).not.toBeNull();

    // Also verify Escape during share-capturing is swallowed without closing the popover.
    let resolveDecode!: () => void;
    HTMLImageElement.prototype.decode = vi.fn(
      () => new Promise<void>((resolve) => (resolveDecode = resolve)),
    );
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-button')!.click();
    fixture.detectChanges();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        rootEl()
          .querySelector<HTMLButtonElement>('button.qits-element-share-button')!
          .classList.contains('qits-capture-busy'),
      ).toBe(true);
    });

    const capturingEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    hostInput.dispatchEvent(capturingEsc);
    fixture.detectChanges();
    expect(capturingEsc.defaultPrevented).toBe(true);
    expect(hostInputEscape).not.toHaveBeenCalled();
    expect(hostDocEscape).not.toHaveBeenCalled();
    expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();
    expect(rootEl().querySelector('#qits-all-agents-submenu')).not.toBeNull();

    resolveDecode();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rootEl().querySelector('[role="dialog"]')).not.toBeNull();
    });
    // Cancel share preview dialog -> back to idle; popover is still open, and outside click now closes it.
    rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-cancel')!.click();
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();

    target.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();
  });
});
