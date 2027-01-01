import {
  ApplicationRef,
  Component,
  createComponent,
  EnvironmentInjector,
  type ComponentRef,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import {
  QitsCaptureButton,
  resetAgentsVoicePopoverLoaderForTesting,
  setAgentsVoicePopoverLoaderForTesting,
} from './capture-button.component';
import { resetCaptureForTesting, setCaptureRelay } from './capture-config';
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

@Component({
  selector: 'qits-browser-test-shell',
  imports: [RouterOutlet],
  template: '<main id="browser-route-shell"><router-outlet /></main>',
})
class TestShell {}

@Component({
  selector: 'qits-browser-page-a',
  template: '<section id="page-a">Page A</section>',
})
class PageA {}

@Component({
  selector: 'qits-browser-page-b',
  template: '<section id="page-b">Page B</section>',
})
class PageB {}

class BrowserFakeAudioSocket implements AudioWebSocketLike {
  binaryType: BinaryType = 'arraybuffer';
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = WEB_SOCKET_CONNECTING;
  closed = false;

  constructor(readonly url: string) {}

  send(): void {
    // No-op in browser spec.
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

class BrowserFakeTerminalSocket implements WebSocketLike {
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

class BrowserFakeAudioEngine implements AgentAudioEngine {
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

describe('QitsCaptureButton Agents dock in Chromium (qits-6140)', () => {
  const INGEST_URL = 'https://workspaces.qits.example.org/workspaces/api/capture';
  let dockRef: ComponentRef<QitsCaptureButton> | null = null;
  let audioSockets: BrowserFakeAudioSocket[];
  let terminalSockets: BrowserFakeTerminalSocket[];
  let engines: BrowserFakeAudioEngine[];

  beforeEach(() => {
    audioSockets = [];
    terminalSockets = [];
    engines = [];
    setCaptureRelay({ ingestUrl: INGEST_URL, resourceAttributes: {} });

    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'alpha', component: PageA },
          { path: 'beta', component: PageB },
          { path: '', redirectTo: 'alpha', pathMatch: 'full' },
        ]),
        provideQitsBearerSignIn({
          clientId: 'qits-spa',
          platformDomain: 'qits.example.org',
          callbackRoute: false,
        }),
        {
          provide: QitsTokens,
          useValue: { accessToken: async () => 'tok-browser', retryToken: async () => null },
        },
        {
          provide: QITS_SIGN_IN_FETCH,
          useValue: async () =>
            new Response(
              JSON.stringify({
                agents: [
                  {
                    agentId: 'agy-live',
                    workspaceRowId: 42,
                    runState: 'RUNNING',
                    harness: 'AGY',
                    sessionName: 'Browser Voice Agent',
                    projectSlug: 'qits',
                    activity: 'WAITING',
                  },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        },
        {
          provide: QITS_AUDIO_WEB_SOCKET,
          useValue: (url: string) => {
            const ws = new BrowserFakeAudioSocket(url);
            audioSockets.push(ws);
            return ws;
          },
        },
        {
          provide: QITS_WEB_SOCKET,
          useValue: (url: string) => {
            const ws = new BrowserFakeTerminalSocket(url);
            terminalSockets.push(ws);
            return ws;
          },
        },
        {
          provide: QITS_AGENT_AUDIO_ENGINE_FACTORY,
          useValue: () => {
            const engine = new BrowserFakeAudioEngine();
            engines.push(engine);
            return engine;
          },
        },
      ],
    });
  });

  afterEach(() => {
    if (dockRef) {
      dockRef.location.nativeElement.remove();
      dockRef.destroy();
      dockRef = null;
    }
    resetAgentsVoicePopoverLoaderForTesting();
    resetVoiceRuntimeLoaderForTesting();
    TestBed.resetTestingModule();
    resetCaptureForTesting();
  });

  it('lazy-loads popover and voice runtime on click, starts/mutes/stops Voice Live, persists across SPA navigation, and reopens synchronously', async () => {
    const popoverLoader = vi.fn(() => import('./voice/agents-voice-popover.component'));
    const runtimeLoader = vi.fn(() => import('./voice/voice-runtime'));
    setAgentsVoicePopoverLoaderForTesting(popoverLoader);
    setVoiceRuntimeLoaderForTesting(runtimeLoader);

    const shellFixture = TestBed.createComponent(TestShell);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/alpha');
    shellFixture.detectChanges();
    expect(shellFixture.nativeElement.querySelector('#page-a')).not.toBeNull();

    // Mount <qits-capture-button> on document.body outside <router-outlet>, matching withFeatureCapture().
    const appRef = TestBed.inject(ApplicationRef);
    dockRef = createComponent(QitsCaptureButton, {
      environmentInjector: TestBed.inject(EnvironmentInjector),
    });
    appRef.attachView(dockRef.hostView);
    document.body.appendChild(dockRef.location.nativeElement);
    dockRef.changeDetectorRef.detectChanges();

    const dockEl = dockRef.location.nativeElement as HTMLElement;
    expect(dockEl.hasAttribute('data-qits-pick-overlay')).toBe(true);

    const agentsBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-agents-button')!;
    const cameraBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-capture-button')!;
    expect(agentsBtn).not.toBeNull();
    expect(cameraBtn).not.toBeNull();
    expect(dockEl.querySelectorAll('button.qits-capture-button')).toHaveLength(1);

    // Agents button is stacked directly above the camera button in the bottom-left dock.
    const agentsRect = agentsBtn.getBoundingClientRect();
    const cameraRect = cameraBtn.getBoundingClientRect();
    expect(agentsRect.bottom).toBeLessThanOrEqual(cameraRect.top);
    expect(Math.abs(agentsRect.left - cameraRect.left)).toBeLessThan(2);
    expect(popoverLoader).not.toHaveBeenCalled();
    expect(runtimeLoader).not.toHaveBeenCalled();

    const urlBefore = router.url;
    agentsBtn.click();
    dockRef.changeDetectorRef.detectChanges();
    expect(popoverLoader).toHaveBeenCalledTimes(1);
    expect(runtimeLoader).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelectorAll('button.qits-agent-item')).toHaveLength(1);
    });
    const popover = dockEl.querySelector<HTMLElement>('.qits-agents-popover')!;
    expect(popover.hasAttribute('data-qits-pick-overlay')).toBe(true);
    expect(router.url).toBe(urlBefore);

    // Click agent to start Voice Live without navigating or opening a terminal.
    dockEl.querySelector<HTMLButtonElement>('button.qits-agent-item')!.click();
    expect(engines[0].unlocked).toBe(true);
    await vi.waitFor(() => expect(audioSockets).toHaveLength(1));
    audioSockets[0].open();
    dockRef.changeDetectorRef.detectChanges();

    expect(terminalSockets).toHaveLength(1);
    terminalSockets[0].open();
    expect(terminalSockets[0].sent).toEqual([
      JSON.stringify({ type: 'data', data: '/voice live\r' }),
    ]);
    expect(router.url).toBe(urlBefore);

    // Close popover by clicking outside; active badge remains visible.
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    dockRef.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('.qits-agents-popover')).toBeNull();
    expect(dockEl.querySelector('.qits-agents-badge')).not.toBeNull();

    // Navigate to another SPA route: dock-started session stays live.
    await router.navigateByUrl('/beta');
    shellFixture.detectChanges();
    dockRef.changeDetectorRef.detectChanges();
    expect(shellFixture.nativeElement.querySelector('#page-b')).not.toBeNull();

    const voice = TestBed.inject(QitsAgentVoiceService);
    expect(voice.live()).toBe(true);
    expect(voice.activeAgentId()).toBe('agy-live');
    expect(audioSockets[0].closed).toBe(false);
    expect(engines[0].disposed).toBe(false);
    expect(dockEl.querySelector('.qits-agents-badge')).not.toBeNull();

    // Reopen popover synchronously on the new route (0 extra loader calls), mute, and stop cleanly.
    agentsBtn.click();
    dockRef.changeDetectorRef.detectChanges();
    expect(popoverLoader).toHaveBeenCalledTimes(1);
    expect(runtimeLoader).toHaveBeenCalledTimes(1);
    dockEl.querySelector<HTMLButtonElement>('button.qits-agents-mute')!.click();
    dockRef.changeDetectorRef.detectChanges();
    expect(voice.muted()).toBe(true);
    expect(engines[0].muted).toBe(true);

    dockEl.querySelector<HTMLButtonElement>('button.qits-agents-stop')!.click();
    dockRef.changeDetectorRef.detectChanges();
    expect(voice.active()).toBe(false);
    expect(audioSockets[0].closed).toBe(true);
    expect(engines[0].disposed).toBe(true);
    expect(dockEl.querySelector('.qits-agents-badge')).toBeNull();
    expect(terminalSockets).toHaveLength(2);
    terminalSockets[1].open();
    expect(terminalSockets[1].sent).toEqual([
      JSON.stringify({ type: 'data', data: '/voice stop\r' }),
    ]);
  });
});
