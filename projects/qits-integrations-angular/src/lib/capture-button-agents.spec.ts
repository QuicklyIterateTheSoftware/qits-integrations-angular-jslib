import { DOCUMENT, PLATFORM_ID, type EnvironmentProviders, type Provider } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  QitsCaptureButton,
  resetAgentsVoicePopoverLoaderForTesting,
  setAgentsVoicePopoverLoaderForTesting,
} from './capture-button.component';
import { resetCaptureForTesting, setCaptureRelay } from './capture-config';
import { QitsBearerFetch } from './sign-in/bearer-fetch';
import {
  QITS_WEB_SOCKET,
  WEB_SOCKET_CLOSED,
  WEB_SOCKET_CONNECTING,
  WEB_SOCKET_OPEN,
  type WebSocketLike,
} from './sign-in/bearer-web-socket';
import { provideQitsBearerSignIn } from './sign-in/provide-qits-bearer-sign-in';
import { QITS_SIGN_IN_FETCH, QitsTokens } from './sign-in/qits-tokens';
import {
  QitsAgentVoiceService,
  resetVoiceRuntimeLoaderForTesting,
  setVoiceRuntimeLoaderForTesting,
} from './voice/agent-voice.service';
import {
  QITS_AGENT_AUDIO_ENGINE_FACTORY,
  QITS_AUDIO_WEB_SOCKET,
  type AgentAudioEngine,
  type AudioWebSocketLike,
} from './voice/voice-tokens';

class MockAudioSocket implements AudioWebSocketLike {
  binaryType: BinaryType = 'arraybuffer';
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = WEB_SOCKET_CONNECTING;
  closed = false;

  constructor(readonly url: string) {}

  send(): void {
    // No-op in unit spec.
  }

  close(): void {
    this.closed = true;
    this.readyState = WEB_SOCKET_CLOSED;
  }

  open(): void {
    this.readyState = WEB_SOCKET_OPEN;
    this.onopen?.(new Event('open'));
  }
}

class MockTerminalSocket implements WebSocketLike {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = WEB_SOCKET_CONNECTING;
  readonly sent: string[] = [];

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = WEB_SOCKET_CLOSED;
  }

  open(): void {
    this.readyState = WEB_SOCKET_OPEN;
    this.onopen?.(new Event('open'));
  }
}

class MockAudioEngine implements AgentAudioEngine {
  unlocked = false;
  muted = false;
  disposed = false;

  unlock(): void {
    this.unlocked = true;
  }

  async startCapture(): Promise<void> {
    // Resolves immediately.
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  playPcm(): void {
    // No-op.
  }

  clearPlayback(): void {
    // No-op.
  }

  dispose(): void {
    this.disposed = true;
  }
}

describe('QitsCaptureButton Agents Voice Live dock', () => {
  const INGEST = 'https://workspaces.qits.example.org/workspaces/api/capture';
  let fixture: ComponentFixture<QitsCaptureButton> | null = null;
  let audioSockets: MockAudioSocket[];
  let terminalSockets: MockTerminalSocket[];
  let engines: MockAudioEngine[];
  let fetchCalls: { url: string; init: RequestInit }[];
  let fetchHandler: (url: string, init: RequestInit) => Promise<Response>;

  beforeEach(() => {
    audioSockets = [];
    terminalSockets = [];
    engines = [];
    fetchCalls = [];
    fetchHandler = async () =>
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
            {
              agentId: 'claude-1',
              workspaceRowId: 2,
              runState: 'RUNNING',
              harness: 'CLAUDE',
              entityId: 'qits-6140',
              projectSlug: 'qits',
              activity: 'WORKING',
            },
            {
              agentId: 'asleep-1',
              workspaceRowId: 3,
              runState: 'RUNNING',
              harness: 'AGY',
              adhoc: true,
              phase: 'QUEUED',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
  });

  afterEach(() => {
    fixture?.destroy();
    fixture = null;
    resetAgentsVoicePopoverLoaderForTesting();
    resetVoiceRuntimeLoaderForTesting();
    TestBed.resetTestingModule();
    resetCaptureForTesting();
  });

  function mount(options: {
    pageHref?: string;
    ingestUrl?: string | null;
    withBearer?: boolean;
  }): ComponentFixture<QitsCaptureButton> {
    const pageHref = options.pageHref ?? 'https://app.myproj.example.org/dashboard';
    const parsedPage = new URL(pageHref);
    setCaptureRelay(
      options.ingestUrl === null
        ? null
        : { ingestUrl: options.ingestUrl ?? INGEST, resourceAttributes: {} },
    );
    const docProxy = new Proxy(document, {
      get(target, prop, receiver) {
        if (prop === 'location') {
          return {
            href: pageHref,
            hostname: parsedPage.hostname,
            pathname: parsedPage.pathname,
            search: parsedPage.search,
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const providers: (Provider | EnvironmentProviders)[] = [
      { provide: PLATFORM_ID, useValue: 'browser' },
      { provide: DOCUMENT, useValue: docProxy },
    ];

    if (options.withBearer !== false) {
      providers.push(
        provideQitsBearerSignIn({
          clientId: 'qits-spa',
          idpOrigin: 'https://idp.qits.example.org',
          callbackRoute: false,
        }),
        {
          provide: QitsTokens,
          useValue: { accessToken: async () => 'tok-1', retryToken: async () => null },
        },
        {
          provide: QITS_SIGN_IN_FETCH,
          useValue: async (url: string, init: RequestInit = {}) => {
            fetchCalls.push({ url, init });
            return fetchHandler(url, init);
          },
        },
      );
    }

    providers.push(
      {
        provide: QITS_AUDIO_WEB_SOCKET,
        useValue: (url: string) => {
          const ws = new MockAudioSocket(url);
          audioSockets.push(ws);
          return ws;
        },
      },
      {
        provide: QITS_WEB_SOCKET,
        useValue: (url: string) => {
          const ws = new MockTerminalSocket(url);
          terminalSockets.push(ws);
          return ws;
        },
      },
      {
        provide: QITS_AGENT_AUDIO_ENGINE_FACTORY,
        useValue: () => {
          const engine = new MockAudioEngine();
          engines.push(engine);
          return engine;
        },
      },
    );

    TestBed.configureTestingModule({ providers });
    fixture = TestBed.createComponent(QitsCaptureButton);
    fixture.detectChanges();
    return fixture;
  }

  function rootEl(): HTMLElement {
    return fixture!.nativeElement as HTMLElement;
  }

  it('hides the Agents button without bearer auth or on untrusted/public/nodes/foreign origins', () => {
    mount({ withBearer: false });
    expect(rootEl().querySelector('button.qits-agents-button')).toBeNull();
    expect(rootEl().querySelectorAll('button.qits-capture-button')).toHaveLength(1);

    for (const badPage of [
      'https://public.example.org/',
      'https://public.qits.example.org/',
      'https://web1.nodes.example.org/',
      'https://node.example.org/',
      'https://example.org/',
      'https://evil.test/',
    ]) {
      fixture?.destroy();
      TestBed.resetTestingModule();
      mount({ pageHref: badPage });
      expect(rootEl().querySelector('button.qits-agents-button'), badPage).toBeNull();
    }
  });

  it('lazy-loads popover and voice runtime on first click, unlocks synchronously, and reopens synchronously with 0 extra loader calls', async () => {
    const popoverLoader = vi.fn(() => import('./voice/agents-voice-popover.component'));
    const runtimeLoader = vi.fn(() => import('./voice/voice-runtime'));
    setAgentsVoicePopoverLoaderForTesting(popoverLoader);
    setVoiceRuntimeLoaderForTesting(runtimeLoader);

    mount({ pageHref: 'https://app.myproj.example.org/work' });

    const agentsBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!;
    expect(agentsBtn).not.toBeNull();
    expect(agentsBtn.classList.contains('qits-capture-button')).toBe(false);
    expect(rootEl().querySelectorAll('button.qits-capture-button')).toHaveLength(1);
    expect(agentsBtn.getAttribute('aria-expanded')).toBe('false');
    // Zero lazy chunks loaded on initial mount.
    expect(popoverLoader).not.toHaveBeenCalled();
    expect(runtimeLoader).not.toHaveBeenCalled();

    agentsBtn.click();
    fixture!.detectChanges();
    expect(agentsBtn.getAttribute('aria-expanded')).toBe('true');
    expect(popoverLoader).toHaveBeenCalledTimes(1);
    expect(runtimeLoader).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelectorAll('button.qits-agent-item')).toHaveLength(2);
    });

    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe(
      'https://workspaces.qits.example.org/workspaces/api/agents?state=ACTIVE',
    );
    expect(fetchCalls[0].init.credentials).toBe('omit');
    expect(new Headers(fetchCalls[0].init.headers).get('authorization')).toBe('Bearer tok-1');

    const items = rootEl().querySelectorAll<HTMLButtonElement>('button.qits-agent-item');
    expect(items[0].textContent).toContain('Alpha Session');
    expect(items[0].textContent).toContain('AGY · qits · Idle');
    expect(items[1].textContent).toContain('qits-6140');
    expect(items[1].textContent).toContain('CLAUDE · qits · Working');

    // Start Voice Live synchronously on AGY agent (warm path: engine.unlock runs inside click gesture).
    items[0].click();
    expect(engines[0].unlocked).toBe(true);
    await vi.waitFor(() => expect(audioSockets).toHaveLength(1));
    audioSockets[0].open();
    fixture!.detectChanges();

    expect(terminalSockets).toHaveLength(1);
    terminalSockets[0].open();
    expect(terminalSockets[0].sent).toEqual([
      JSON.stringify({ type: 'data', data: '/voice live\r' }),
    ]);

    const voice = TestBed.inject(QitsAgentVoiceService);
    expect(voice.live()).toBe(true);
    expect(voice.activeAgentId()).toBe('agy-1');
    expect(voice.sessionOrigin()).toBe('dock');
    expect(rootEl().querySelector('.qits-agents-badge')).not.toBeNull();

    // Mute and unmute.
    const muteBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agents-mute')!;
    expect(muteBtn.getAttribute('aria-pressed')).toBe('false');
    muteBtn.click();
    fixture!.detectChanges();
    expect(voice.muted()).toBe(true);
    expect(engines[0].muted).toBe(true);
    expect(muteBtn.getAttribute('aria-pressed')).toBe('true');
    expect(muteBtn.textContent?.trim()).toBe('Unmute');

    // Close popover via Escape — live muted badge remains reactive on Agents button.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();
    expect(rootEl().querySelector('.qits-agents-badge')).not.toBeNull();
    expect(rootEl().querySelector('.qits-agents-badge-muted')).not.toBeNull();
    voice.setMuted(false);
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-agents-badge-muted')).toBeNull();

    // Reopen synchronously from cache with zero extra loader calls and stop immediately.
    agentsBtn.click();
    fixture!.detectChanges();
    expect(popoverLoader).toHaveBeenCalledTimes(1);
    expect(runtimeLoader).toHaveBeenCalledTimes(1);
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-stop')!.click();
    fixture!.detectChanges();
    expect(voice.active()).toBe(false);
    expect(rootEl().querySelector('.qits-agents-badge')).toBeNull();
    expect(terminalSockets).toHaveLength(2);
    terminalSockets[1].open();
    expect(terminalSockets[1].sent).toEqual([
      JSON.stringify({ type: 'data', data: '/voice stop\r' }),
    ]);
  });

  it('shows loading shell and retryable error state when a lazy voice chunk fails to load', async () => {
    let rejectPopover!: (err: Error) => void;
    const popoverLoader = vi
      .fn<() => Promise<typeof import('./voice/agents-voice-popover.component')>>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectPopover = reject;
          }),
      )
      .mockImplementationOnce(() => import('./voice/agents-voice-popover.component'));
    const runtimeLoader = vi.fn(() => import('./voice/voice-runtime'));
    setAgentsVoicePopoverLoaderForTesting(popoverLoader);
    setVoiceRuntimeLoaderForTesting(runtimeLoader);

    mount({});
    const agentsBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!;
    agentsBtn.click();
    fixture!.detectChanges();

    // Pending loading shell preserves data-qits-pick-overlay and Loading status.
    const shell = rootEl().querySelector<HTMLElement>('.qits-agents-popover')!;
    expect(shell).not.toBeNull();
    expect(shell.hasAttribute('data-qits-pick-overlay')).toBe(true);
    expect(shell.querySelector('.qits-agents-status')?.textContent).toContain('Loading agents');

    // Reject popover chunk -> retryable error UI.
    rejectPopover(new Error('Chunk load failed'));
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-error')?.textContent).toContain(
        'Chunk load failed',
      );
    });

    // Retry succeeds and loads the real popover + agent list.
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-retry')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelectorAll('button.qits-agent-item')).toHaveLength(2);
    });
    expect(popoverLoader).toHaveBeenCalledTimes(2);
    expect(runtimeLoader).toHaveBeenCalledTimes(1);
  });

  it('shows retryable error state when active agents fetch fails', async () => {
    fetchHandler = async () => new Response('boom', { status: 503 });
    mount({});
    const bearerFetch = TestBed.inject(QitsBearerFetch);
    expect(bearerFetch).toBeDefined();

    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-error')?.textContent).toContain('HTTP 503');
    });

    fetchHandler = async () =>
      new Response(JSON.stringify({ agents: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-retry')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-empty')?.textContent).toContain(
        'No running AGY or CLAUDE agents',
      );
    });
  });
});
