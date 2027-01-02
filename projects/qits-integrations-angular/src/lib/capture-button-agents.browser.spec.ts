import {
  ApplicationRef,
  Component,
  createComponent,
  EnvironmentInjector,
  type ComponentRef,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import { page } from 'vitest/browser';
import {
  QitsCaptureButton,
  resetAgentsVoicePopoverLoaderForTesting,
  setAgentsVoicePopoverLoaderForTesting,
} from './capture-button.component';
import { resetCaptureForTesting, setCaptureRelay } from './capture-config';
import {
  QITS_ELEMENT_SHARE,
  type QitsElementShareHandler,
  type QitsElementShareRequest,
} from './element-share';
import { captureScreenshot } from './screenshot-capture';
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
import type { QitsListedVoiceAgent } from './voice/voice-agents';
import {
  QITS_AGENT_AUDIO_ENGINE_FACTORY,
  QITS_AGENTS_POLL_INTERVAL_MS,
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

describe('QitsCaptureButton Agents dock in Chromium (qits-6140, qits-6151, qits-6181)', () => {
  const INGEST_URL = 'https://workspaces.qits.example.org/workspaces/api/capture';
  let dockRef: ComponentRef<QitsCaptureButton> | null = null;
  let audioSockets: BrowserFakeAudioSocket[];
  let terminalSockets: BrowserFakeTerminalSocket[];
  let engines: BrowserFakeAudioEngine[];
  let fetchHandler: (url: string, init: RequestInit) => Promise<Response>;
  let lastShareRequest: QitsElementShareRequest | null = null;

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  beforeEach(() => {
    audioSockets = [];
    terminalSockets = [];
    engines = [];
    lastShareRequest = null;
    setCaptureRelay({
      ingestUrl: INGEST_URL,
      resourceAttributes: { 'qits.project.slug': 'qits' },
    });
    fetchHandler = async () =>
      jsonResponse({
        agents: [
          {
            agentId: 'agy-live',
            workspaceRowId: 42,
            runState: 'RUNNING',
            kind: 'WORK',
            harness: 'AGY',
            sessionName: 'Browser Voice Agent',
            projectSlug: 'qits',
            activity: 'WAITING',
          },
        ],
      });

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
        { provide: QITS_AGENTS_POLL_INTERVAL_MS, useValue: 20 },
        {
          provide: QitsTokens,
          useValue: { accessToken: async () => 'tok-browser', retryToken: async () => null },
        },
        {
          provide: QITS_SIGN_IN_FETCH,
          useValue: async (url: string, init: RequestInit = {}) => fetchHandler(url, init),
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
          provide: QITS_ELEMENT_SHARE,
          useValue: {
            listTargets: async () => [{ id: 'agy-live', label: 'Browser Voice Agent' }],
            preferredTargetId: () => 'agy-live',
            send: async (req: QitsElementShareRequest) => {
              lastShareRequest = req;
              return { summary: 'Sent to Browser Voice Agent' };
            },
          } satisfies QitsElementShareHandler,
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

  function mountDock(): HTMLElement {
    const appRef = TestBed.inject(ApplicationRef);
    dockRef = createComponent(QitsCaptureButton, {
      environmentInjector: TestBed.inject(EnvironmentInjector),
    });
    appRef.attachView(dockRef.hostView);
    document.body.appendChild(dockRef.location.nativeElement);
    dockRef.changeDetectorRef.detectChanges();
    return dockRef.location.nativeElement as HTMLElement;
  }

  it('lazy-loads popover, opens All agents flyout submenu, starts/mutes/stops Voice Live, persists across SPA navigation, and reopens synchronously', async () => {
    const popoverLoader = vi.fn(() => import('./voice/agents-voice-popover.component'));
    const runtimeLoader = vi.fn(() => import('./voice/voice-runtime'));
    setAgentsVoicePopoverLoaderForTesting(popoverLoader);
    setVoiceRuntimeLoaderForTesting(runtimeLoader);

    const shellFixture = TestBed.createComponent(TestShell);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/alpha');
    shellFixture.detectChanges();
    expect(shellFixture.nativeElement.querySelector('#page-a')).not.toBeNull();

    const dockEl = mountDock();
    expect(dockEl.hasAttribute('data-qits-pick-overlay')).toBe(true);

    const agentsBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-agents-button')!;
    const cameraBtn = dockEl.querySelector<HTMLButtonElement>(
      'button.qits-capture-button:not(.qits-element-share-button)',
    )!;
    expect(agentsBtn).not.toBeNull();
    expect(cameraBtn).not.toBeNull();
    expect(dockEl.querySelectorAll('button.qits-capture-button')).toHaveLength(2);

    // Agents button is stacked directly above the camera button in the bottom-left dock.
    const agentsRect = agentsBtn.getBoundingClientRect();
    const cameraRect = cameraBtn.getBoundingClientRect();
    expect(agentsRect.bottom).toBeLessThanOrEqual(cameraRect.top);
    expect(Math.abs(agentsRect.left - cameraRect.left)).toBeLessThan(2);
    expect(popoverLoader).not.toHaveBeenCalled();
    expect(runtimeLoader).not.toHaveBeenCalled();

    const urlBefore = router.url;
    agentsBtn.click();
    dockRef!.changeDetectorRef.detectChanges();
    expect(popoverLoader).toHaveBeenCalledTimes(1);
    expect(runtimeLoader).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('button.qits-all-agents-trigger')).not.toBeNull();
    });
    const popover = dockEl.querySelector<HTMLElement>('.qits-agents-popover')!;
    expect(popover.hasAttribute('data-qits-pickable')).toBe(true);
    expect(popover.hasAttribute('data-qits-pick-overlay')).toBe(false);
    expect(router.url).toBe(urlBefore);

    // Worker agent is in the All agents submenu, not at top level.
    expect(dockEl.querySelector('.qits-agents-primary-list')?.textContent).not.toContain(
      'Browser Voice Agent',
    );
    const trigger = dockEl.querySelector<HTMLButtonElement>('button.qits-all-agents-trigger')!;
    trigger.click();
    dockRef!.changeDetectorRef.detectChanges();

    const submenu = dockEl.querySelector<HTMLElement>('#qits-all-agents-submenu')!;
    expect(submenu).not.toBeNull();
    expect(submenu.hasAttribute('data-qits-pick-overlay')).toBe(false);

    // On desktop viewport (>= 640px), the submenu renders as a side flyout to the right of the popover.
    if (window.innerWidth >= 640) {
      const popoverRect = popover.getBoundingClientRect();
      const submenuRect = submenu.getBoundingClientRect();
      expect(submenuRect.left).toBeGreaterThanOrEqual(popoverRect.right);
    }

    // Click worker agent inside All agents submenu to start Voice Live without navigating.
    submenu.querySelector<HTMLButtonElement>('button.qits-all-agent-item')!.click();
    expect(engines[0].unlocked).toBe(true);
    await vi.waitFor(() => expect(audioSockets).toHaveLength(1));
    audioSockets[0].open();
    dockRef!.changeDetectorRef.detectChanges();

    expect(terminalSockets).toHaveLength(1);
    terminalSockets[0].open();
    expect(terminalSockets[0].sent).toEqual([
      JSON.stringify({ type: 'data', data: '/voice live\r' }),
    ]);
    expect(router.url).toBe(urlBefore);

    // First Escape closes submenu and returns focus to trigger while keeping popover open.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    dockRef!.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('#qits-all-agents-submenu')).toBeNull();
    expect(dockEl.querySelector('.qits-agents-popover')).not.toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Close popover by clicking outside; active badge remains visible.
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    dockRef!.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('.qits-agents-popover')).toBeNull();
    expect(dockEl.querySelector('.qits-agents-badge')).not.toBeNull();

    // Navigate to another SPA route: dock-started session stays live.
    await router.navigateByUrl('/beta');
    shellFixture.detectChanges();
    dockRef!.changeDetectorRef.detectChanges();
    expect(shellFixture.nativeElement.querySelector('#page-b')).not.toBeNull();

    const voice = TestBed.inject(QitsAgentVoiceService);
    expect(voice.live()).toBe(true);
    expect(voice.activeAgentId()).toBe('agy-live');
    expect(audioSockets[0].closed).toBe(false);
    expect(engines[0].disposed).toBe(false);
    expect(dockEl.querySelector('.qits-agents-badge')).not.toBeNull();

    // Reopen popover synchronously on the new route (0 extra loader calls), mute, and stop cleanly.
    agentsBtn.click();
    dockRef!.changeDetectorRef.detectChanges();
    expect(popoverLoader).toHaveBeenCalledTimes(1);
    expect(runtimeLoader).toHaveBeenCalledTimes(1);
    dockEl.querySelector<HTMLButtonElement>('button.qits-agents-mute')!.click();
    dockRef!.changeDetectorRef.detectChanges();
    expect(voice.muted()).toBe(true);
    expect(engines[0].muted).toBe(true);

    dockEl.querySelector<HTMLButtonElement>('button.qits-agents-stop')!.click();
    dockRef!.changeDetectorRef.detectChanges();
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

  it('starts stopped Delivery Desk and Refiner and creates a node-placed Ad Hoc agent in Chromium with glass status bubbles turning green', async () => {
    let deliveryDeskStarted = false;
    let refinerStarted = false;
    let adhocCreated = false;
    let adhocCreateBody: unknown = null;
    let deliveryDeskStartUrl = '';
    let refinerStartUrl = '';

    const offlineWorkstation: QitsListedVoiceAgent = {
      agentId: 'adhoc-offline',
      workspaceRowId: 12,
      runState: 'RUNNING',
      kind: 'ADHOC',
      adhoc: true,
      harness: 'AGY',
      phase: 'PROVISIONING',
      phaseDetail: 'node away: workstation',
      displayName: 'Workstation',
    };

    const workerAgent: QitsListedVoiceAgent = {
      agentId: 'worker-browser-1',
      workspaceRowId: 15,
      runState: 'RUNNING',
      kind: 'WORKER',
      surface: 'project.agent',
      harness: 'AGY',
      entityId: 'qits-6181',
      projectSlug: 'qits',
    };

    fetchHandler = async (url, init) => {
      if (url.endsWith('/projects/api/projects/qits/agents/desk/start')) {
        deliveryDeskStartUrl = url;
        deliveryDeskStarted = true;
        return jsonResponse({ name: 'desk' });
      }
      if (url.endsWith('/projects/api/projects/qits/agents/refiner/start')) {
        refinerStartUrl = url;
        refinerStarted = true;
        return jsonResponse({ name: 'refiner' });
      }
      if (url.endsWith('/workspaces/api/adhoc/agents')) {
        adhocCreateBody = JSON.parse(String(init.body));
        adhocCreated = true;
        return jsonResponse({ agentId: 'adhoc-cluster-1' });
      }
      const agents: QitsListedVoiceAgent[] = [offlineWorkstation, workerAgent];
      if (adhocCreated) {
        agents.push({
          agentId: 'adhoc-cluster-1',
          workspaceRowId: 91,
          runState: 'RUNNING',
          kind: 'ADHOC',
          adhoc: true,
          harness: 'AGY',
          phase: 'READY',
          host: 'ws-proof',
          displayName: 'Cluster AdHoc',
          projectSlug: 'qits',
        });
      }
      if (deliveryDeskStarted) {
        agents.push({
          agentId: 'desk-live',
          workspaceRowId: 90,
          runState: 'RUNNING',
          kind: 'PROJECT',
          name: 'desk',
          surface: 'project.work',
          harness: 'AGY',
          phase: 'READY',
          projectSlug: 'qits',
        });
      }
      if (refinerStarted) {
        agents.push({
          agentId: 'refiner-desk',
          workspaceRowId: 92,
          runState: 'RUNNING',
          kind: 'PROJECT',
          name: 'refiner',
          surface: 'project.refiner',
          harness: 'AGY',
          phase: 'READY',
          projectSlug: 'qits',
        });
      }
      return jsonResponse({ agents });
    };

    const dockEl = mountDock();
    dockEl.querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('button.qits-agent-item-delivery-desk')).not.toBeNull();
      expect(dockEl.querySelector('button.qits-agent-item-refiner')).not.toBeNull();
    });

    // Primary list order: Ad Hoc (offline + create) -> Delivery Desk -> Refiner; worker stays out.
    const primaryList = dockEl.querySelector('.qits-agents-primary-list')!;
    expect(primaryList.textContent).not.toContain('qits-6181');
    const primaryButtons = Array.from(
      primaryList.querySelectorAll<HTMLButtonElement>('button.qits-agent-item'),
    );
    expect(primaryButtons.map((btn) => btn.className)).toEqual([
      expect.stringContaining('qits-agent-item-offline'),
      expect.stringContaining('qits-agent-item-adhoc-create'),
      expect.stringContaining('qits-agent-item-delivery-desk'),
      expect.stringContaining('qits-agent-item-refiner'),
    ]);

    // Offline Ad Hoc shows gray glass bubble + Offline, disabled.
    const offlineBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-agent-item-offline')!;
    expect(offlineBtn.disabled).toBe(true);
    expect(offlineBtn.querySelector('.qits-status-bubble-gray')).not.toBeNull();
    expect(offlineBtn.textContent).toContain('Offline');

    // Click red Ad Hoc creation entry -> POST home:'nodes', admin:false -> turns green.
    const adhocCreateBtn = dockEl.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc-create',
    )!;
    expect(adhocCreateBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();
    adhocCreateBtn.click();

    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(
        dockEl.querySelector('button.qits-agent-item-adhoc:not(.qits-agent-item-offline)'),
      ).not.toBeNull();
    });
    expect(adhocCreateBody).toEqual({ projectId: 'qits', home: 'nodes', admin: false });
    const greenAdhoc = dockEl.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc:not(.qits-agent-item-offline)',
    )!;
    expect(greenAdhoc.querySelector('.qits-status-bubble-green')).not.toBeNull();
    expect(greenAdhoc.textContent).toContain('Cluster AdHoc');

    // Click red Delivery Desk -> POST projects.qits.example.org/projects/api/projects/qits/agents/desk/start -> turns green -> click starts Voice Live.
    const deskBtn = dockEl.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-delivery-desk',
    )!;
    expect(deskBtn.textContent).toContain('Delivery Desk');
    expect(deskBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();
    deskBtn.click();

    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(deskBtn.querySelector('.qits-status-bubble-green')).not.toBeNull();
    });
    expect(deliveryDeskStartUrl).toBe(
      'https://projects.qits.example.org/projects/api/projects/qits/agents/desk/start',
    );
    expect(deskBtn.textContent).toContain('Voice');

    deskBtn.click();
    expect(engines[0].unlocked).toBe(true);
    await vi.waitFor(() => expect(audioSockets).toHaveLength(1));
    audioSockets[0].open();
    dockRef!.changeDetectorRef.detectChanges();
    const voice = TestBed.inject(QitsAgentVoiceService);
    expect(voice.activeAgentId()).toBe('desk-live');
    expect(voice.activeAgentLabel()).toBe('Delivery Desk');

    // Click red Refiner -> POST projects.qits.example.org -> turns green -> click switches Voice Live.
    const refinerBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-agent-item-refiner')!;
    expect(refinerBtn.textContent).toContain('Refiner');
    expect(refinerBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();
    refinerBtn.click();

    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(refinerBtn.querySelector('.qits-status-bubble-green')).not.toBeNull();
    });
    expect(refinerStartUrl).toBe(
      'https://projects.qits.example.org/projects/api/projects/qits/agents/refiner/start',
    );
    expect(refinerBtn.textContent).toContain('Voice');

    refinerBtn.click();
    expect(engines[1].unlocked).toBe(true);
    await vi.waitFor(() => expect(audioSockets).toHaveLength(2));
    audioSockets[1].open();
    dockRef!.changeDetectorRef.detectChanges();
    expect(voice.activeAgentId()).toBe('refiner-desk');

    // Worker stays inside #qits-all-agents-submenu alongside the other running agents.
    dockEl.querySelector<HTMLButtonElement>('button.qits-all-agents-trigger')!.click();
    dockRef!.changeDetectorRef.detectChanges();
    const submenu = dockEl.querySelector<HTMLElement>('#qits-all-agents-submenu')!;
    expect(submenu.textContent).toContain('qits-6181');
  });

  it('renders running Delivery Desk at top level with green glass bubble in Chromium and starts Voice Live synchronously', async () => {
    fetchHandler = async () =>
      jsonResponse({
        agents: [
          {
            agentId: 'desk-running',
            workspaceRowId: 51,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'desk',
            surface: 'project.work',
            harness: 'AGY',
            phase: 'READY',
            projectSlug: 'qits',
            activity: 'IDLE',
          },
          {
            agentId: 'refiner-running',
            workspaceRowId: 52,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'refiner',
            surface: 'project.refiner',
            harness: 'AGY',
            phase: 'READY',
            projectSlug: 'qits',
          },
          {
            agentId: 'worker-running',
            workspaceRowId: 53,
            runState: 'RUNNING',
            kind: 'WORKER',
            surface: 'project.agent',
            harness: 'CLAUDE',
            entityId: 'qits-6181',
            projectSlug: 'qits',
          },
        ],
      });

    const dockEl = mountDock();
    dockEl.querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('button.qits-agent-item-delivery-desk')).not.toBeNull();
    });

    const deskBtn = dockEl.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-delivery-desk',
    )!;
    const refinerBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-agent-item-refiner')!;
    expect(
      deskBtn.compareDocumentPosition(refinerBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(deskBtn.querySelector('.qits-status-bubble-green')).not.toBeNull();
    expect(deskBtn.textContent).toContain('Delivery Desk');
    expect(deskBtn.textContent).toContain('Voice');

    deskBtn.click();
    expect(engines[0].unlocked).toBe(true);
    await vi.waitFor(() => expect(audioSockets).toHaveLength(1));
    audioSockets[0].open();
    dockRef!.changeDetectorRef.detectChanges();

    const voice = TestBed.inject(QitsAgentVoiceService);
    expect(voice.activeAgentId()).toBe('desk-running');
    expect(voice.activeAgentLabel()).toBe('Delivery Desk');
    expect(deskBtn.classList.contains('qits-agent-item-active')).toBe(true);
    expect(deskBtn.getAttribute('aria-current')).toBe('true');

    // Workers remain in #qits-all-agents-submenu.
    expect(dockEl.querySelector('.qits-agents-primary-list')?.textContent).not.toContain(
      'qits-6181',
    );
    dockEl.querySelector<HTMLButtonElement>('button.qits-all-agents-trigger')!.click();
    dockRef!.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('#qits-all-agents-submenu')?.textContent).toContain('qits-6181');
  });

  it('shows clean fallback before node placement and Starting on <node> once assigned in Chromium (qits-6192)', async () => {
    let pollStage = 0;
    let resolvePoll2!: (res: Response) => void;
    let resolvePoll3!: (res: Response) => void;

    fetchHandler = async (url) => {
      if (url.endsWith('/projects/api/work/queue')) {
        return jsonResponse({ settings: { harnesses: [] }, quotas: [] });
      }
      if (url.endsWith('/workspaces/api/adhoc/agents')) {
        return jsonResponse({ agentId: 'adhoc-cluster-node' });
      }
      pollStage++;
      if (pollStage === 1) {
        return jsonResponse({ agents: [] });
      }
      if (pollStage === 2) {
        return new Promise<Response>((resolve) => {
          resolvePoll2 = resolve;
        });
      }
      if (pollStage === 3) {
        return new Promise<Response>((resolve) => {
          resolvePoll3 = resolve;
        });
      }
      return jsonResponse({
        agents: [
          {
            agentId: 'adhoc-cluster-node',
            workspaceRowId: 93,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'READY',
            host: 'ws-proof',
            displayName: 'Ad hoc 1',
            projectSlug: 'qits',
          },
        ],
      });
    };

    const dockEl = mountDock();
    dockEl.querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('button.qits-agent-item-adhoc-create')).not.toBeNull();
    });

    const createBtn = dockEl.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc-create',
    )!;
    createBtn.click();

    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(pollStage).toBe(2);
    });
    const detailText = () => createBtn.querySelector('.qits-agent-detail')?.textContent?.trim();
    expect(detailText()).toBe('Starting on cluster node…');
    expect(detailText()).not.toContain('undefined');

    resolvePoll2(
      jsonResponse({
        agents: [
          {
            agentId: 'adhoc-cluster-node',
            workspaceRowId: 93,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'PROVISIONING',
            host: 'ws-proof',
            displayName: 'Ad hoc 1',
            projectSlug: 'qits',
          },
        ],
      }),
    );

    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(detailText()).toBe('Starting on ws-proof…');
    });

    await vi.waitFor(() => expect(pollStage).toBe(3));
    resolvePoll3(
      jsonResponse({
        agents: [
          {
            agentId: 'adhoc-cluster-node',
            workspaceRowId: 93,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'READY',
            host: 'ws-proof',
            displayName: 'Ad hoc 1',
            projectSlug: 'qits',
          },
        ],
      }),
    );

    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('button.qits-agent-item-adhoc-create')).toBeNull();
    });
    const greenAdhoc = dockEl.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc:not(.qits-agent-item-offline)',
    )!;
    expect(greenAdhoc.querySelector('.qits-status-bubble-green')).not.toBeNull();
    expect(greenAdhoc.textContent).toContain('ws-proof');
  });

  it('renders yellow Unsupported glass bubbles for running non-voice agents vs gray Offline and green Voice in Chromium (qits-6195)', async () => {
    fetchHandler = async () =>
      jsonResponse({
        agents: [
          {
            agentId: 'adhoc-codex-running',
            workspaceRowId: 51,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'CODEX',
            phase: 'STARTING',
            host: 'ws-proof',
            projectSlug: 'qits',
            displayName: 'Codex Workspace',
          },
          {
            agentId: 'adhoc-agy-running',
            workspaceRowId: 52,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'STARTING',
            host: 'ws-proof',
            projectSlug: 'qits',
            displayName: 'Agy Workspace',
          },
          {
            agentId: 'adhoc-stopped',
            workspaceRowId: 53,
            runState: 'STOPPED',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'CODEX',
            displayName: 'Stopped Workspace',
          },
          {
            agentId: 'adhoc-away',
            workspaceRowId: 54,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'PROVISIONING',
            phaseDetail: 'node away: workstation',
            displayName: 'Away Workspace',
          },
          {
            agentId: 'desk-codex',
            workspaceRowId: 54,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'desk',
            surface: 'project.work',
            harness: 'CODEX',
            phase: 'READY',
            projectSlug: 'qits',
            activity: 'IDLE',
          },
          {
            agentId: 'refiner-codex',
            workspaceRowId: 55,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'refiner',
            surface: 'project.refiner',
            harness: 'CODEX',
            phase: 'READY',
            projectSlug: 'qits',
            activity: 'IDLE',
          },
        ],
      });

    const dockEl = mountDock();
    dockEl.querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('button.qits-agent-item-refiner')).not.toBeNull();
    });

    // Running AGY Ad Hoc (even with phase === 'STARTING') renders green glass bubble + Voice, never Starting.
    const availableAdhoc = dockEl.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc:not(.qits-agent-item-unsupported):not(.qits-agent-item-offline)',
    )!;
    expect(availableAdhoc).not.toBeNull();
    expect(availableAdhoc.disabled).toBe(false);
    expect(
      availableAdhoc.querySelector('.qits-status-bubble-green[data-status="green"]'),
    ).not.toBeNull();
    expect(availableAdhoc.textContent).toContain('Agy Workspace');
    expect(availableAdhoc.textContent).toContain('Voice');
    expect(availableAdhoc.textContent).not.toContain('Starting');

    // Running CODEX Ad Hoc renders static yellow glass bubble + Unsupported, disabled, never Offline/Starting.
    const unsupportedAdhoc = dockEl.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc.qits-agent-item-unsupported',
    )!;
    expect(unsupportedAdhoc).not.toBeNull();
    expect(unsupportedAdhoc.disabled).toBe(true);
    const yellowBubble = unsupportedAdhoc.querySelector<HTMLElement>(
      '.qits-status-bubble-yellow[data-status="yellow"]',
    )!;
    expect(yellowBubble).not.toBeNull();
    expect(getComputedStyle(yellowBubble).animationName).toBe('none');
    expect(getComputedStyle(yellowBubble).backgroundImage).toContain('radial-gradient');
    expect(unsupportedAdhoc.textContent).toContain('Codex Workspace');
    expect(unsupportedAdhoc.textContent).toContain('Unsupported');
    expect(unsupportedAdhoc.textContent).not.toContain('Offline');
    expect(unsupportedAdhoc.textContent).not.toContain('Starting');

    // Stopped & node-away Ad Hoc agents keep gray glass bubble + Offline.
    const offlineBtns = dockEl.querySelectorAll<HTMLButtonElement>(
      'button.qits-agent-item-adhoc.qits-agent-item-offline',
    );
    expect(offlineBtns).toHaveLength(2);
    for (const btn of offlineBtns) {
      expect(btn.disabled).toBe(true);
      expect(btn.querySelector('.qits-status-bubble-gray[data-status="gray"]')).not.toBeNull();
      expect(btn.textContent).toContain('Offline');
    }

    // Running CODEX Delivery Desk renders yellow glass bubble + Unsupported, disabled, never Starting/Start.
    const deskBtn = dockEl.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-delivery-desk',
    )!;
    expect(deskBtn.disabled).toBe(true);
    expect(
      deskBtn.querySelector('.qits-status-bubble-yellow[data-status="yellow"]'),
    ).not.toBeNull();
    expect(deskBtn.textContent).toContain('Unsupported');
    expect(deskBtn.textContent).not.toContain('Starting');
    expect(deskBtn.textContent).not.toContain('Start');

    // Running CODEX Refiner renders yellow glass bubble + Unsupported, disabled, never Starting/Start.
    const refinerBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-agent-item-refiner')!;
    expect(refinerBtn.disabled).toBe(true);
    expect(
      refinerBtn.querySelector('.qits-status-bubble-yellow[data-status="yellow"]'),
    ).not.toBeNull();
    expect(refinerBtn.textContent).toContain('Unsupported');
    expect(refinerBtn.textContent).not.toContain('Starting');
    expect(refinerBtn.textContent).not.toContain('Start');

    // Clicking the green running AGY Ad Hoc still starts Voice Live cleanly.
    availableAdhoc.click();
    expect(engines[0].unlocked).toBe(true);
    await vi.waitFor(() => expect(audioSockets).toHaveLength(1));
    audioSockets[0].open();
    dockRef!.changeDetectorRef.detectChanges();
    expect(TestBed.inject(QitsAgentVoiceService).activeAgentId()).toBe('adhoc-agy-running');
  });

  it('picks Agents popover and All agents submenu elements with accurate screenshots (qits-6202)', async () => {
    const startCalls: string[] = [];
    fetchHandler = async (url) => {
      if (url.includes('/start') || url.endsWith('/adhoc/agents')) {
        startCalls.push(url);
      }
      return jsonResponse({
        agents: [
          {
            agentId: 'adhoc-green',
            workspaceRowId: 11,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'READY',
            host: 'ws-proof',
            displayName: 'Green AdHoc',
            projectSlug: 'qits',
          },
          {
            agentId: 'worker-sub-1',
            workspaceRowId: 22,
            runState: 'RUNNING',
            kind: 'WORKER',
            surface: 'project.agent',
            harness: 'AGY',
            entityId: 'qits-6202',
            projectSlug: 'qits',
          },
        ],
      });
    };

    const decodePixels = async (base64: string) => {
      const img = document.createElement('img');
      img.src = `data:image/png;base64,${base64}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return {
        width: canvas.width,
        height: canvas.height,
        data: ctx.getImageData(0, 0, canvas.width, canvas.height).data,
      };
    };

    const dockEl = mountDock();
    dockEl.querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('button.qits-agent-item-adhoc')).not.toBeNull();
    });

    // Start element picker while Agents popover is open.
    const shareBtn = dockEl.querySelector<HTMLButtonElement>('button.qits-element-share-button')!;
    shareBtn.click();
    dockRef!.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('.qits-agents-popover')).not.toBeNull();

    // Picker chrome (overlay + hint) and dock buttons cannot be picked.
    const pickerOverlays = Array.from(
      document.querySelectorAll<HTMLElement>('body > [data-qits-pick-overlay]'),
    ).filter((el) => el !== dockEl);
    expect(pickerOverlays).toHaveLength(2);
    const [highlightEl, hintEl] = pickerOverlays;

    hintEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    dockEl
      .querySelector<HTMLButtonElement>('button.qits-agents-button')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(shareBtn.classList.contains('qits-capture-picking')).toBe(true);

    // Highlight and pick the green Ad Hoc agent row.
    const adhocRow = dockEl.querySelector<HTMLButtonElement>('button.qits-agent-item-adhoc')!;
    const rowRect = adhocRow.getBoundingClientRect();
    adhocRow.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    expect(highlightEl.style.display).toBe('block');
    expect(Math.abs(parseFloat(highlightEl.style.left) - rowRect.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(parseFloat(highlightEl.style.top) - rowRect.top)).toBeLessThanOrEqual(1);

    adhocRow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('.qits-element-share-dialog')).not.toBeNull();
    });
    expect(audioSockets).toHaveLength(0);
    expect(engines).toHaveLength(0);
    expect(startCalls).toHaveLength(0);

    // Send so we can inspect the real captured PNG screenshot of the agent row.
    dockEl.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(lastShareRequest).not.toBeNull();
    });
    const rowPixels = await decodePixels(lastShareRequest!.screenshot.dataBase64);
    expect(rowPixels.width).toBeGreaterThan(20);
    expect(rowPixels.height).toBeGreaterThan(10);
    // Verify dark popover surface (#1f2937 = rgb(31, 41, 55)) AND green status bubble pixels render.
    let darkBgCount = 0;
    let greenBubbleCount = 0;
    for (let i = 0; i < rowPixels.data.length; i += 4) {
      const [r, g, b, a] = [
        rowPixels.data[i],
        rowPixels.data[i + 1],
        rowPixels.data[i + 2],
        rowPixels.data[i + 3],
      ];
      if (a > 200 && r >= 20 && r <= 45 && g >= 30 && g <= 55 && b >= 45 && b <= 70) {
        darkBgCount++;
      }
      if (a > 200 && g > 150 && g > r + 40) {
        greenBubbleCount++;
      }
    }
    expect(darkBgCount).toBeGreaterThan(50);
    expect(greenBubbleCount).toBeGreaterThan(5);

    // Open "All agents" submenu (hover while picking on desktop >= 640px, or click-open before
    // starting the picker on narrow viewports) and pick a submenu entry.
    lastShareRequest = null;
    if (window.innerWidth >= 640) {
      shareBtn.click();
      dockRef!.changeDetectorRef.detectChanges();
      const allAgentsGroup = dockEl.querySelector<HTMLElement>('.qits-all-agents-group')!;
      allAgentsGroup.dispatchEvent(new MouseEvent('mouseenter'));
      dockRef!.changeDetectorRef.detectChanges();
    } else {
      dockEl.querySelector<HTMLButtonElement>('button.qits-all-agents-trigger')!.click();
      dockRef!.changeDetectorRef.detectChanges();
      shareBtn.click();
      dockRef!.changeDetectorRef.detectChanges();
    }
    const submenuItem = dockEl.querySelector<HTMLButtonElement>('button.qits-all-agent-item')!;
    expect(submenuItem).not.toBeNull();

    submenuItem.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(dockEl.querySelector('.qits-element-share-dialog')).not.toBeNull();
    });
    expect(audioSockets).toHaveLength(0);
    expect(engines).toHaveLength(0);
    dockEl.querySelector<HTMLButtonElement>('button.qits-element-share-send')!.click();
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(lastShareRequest).not.toBeNull();
    });
    expect(lastShareRequest!.screenshot.width).toBeGreaterThan(20);
    expect(lastShareRequest!.screenshot.height).toBeGreaterThan(10);

    // Full-page camera screenshot includes the open Agents popover at its viewport position while
    // excluding the dock buttons.
    const popoverRect = dockEl
      .querySelector<HTMLElement>('.qits-agents-popover')!
      .getBoundingClientRect();
    const fullShot = await captureScreenshot(document);
    expect(fullShot).toBeDefined();
    const fullImg = await decodePixels(fullShot!.dataBase64);
    const px = Math.round(popoverRect.left + 20);
    const py = Math.round(popoverRect.top + 12);
    const idx = (py * fullImg.width + px) * 4;
    expect(fullImg.data[idx + 3]).toBe(255);
    expect(fullImg.data[idx]).toBeLessThan(65);
    expect(fullImg.data[idx + 1]).toBeLessThan(75);
    expect(fullImg.data[idx + 2]).toBeLessThan(90);

    // Escape while picking ends only the picker and leaves popover + submenu open.
    shareBtn.click();
    dockRef!.changeDetectorRef.detectChanges();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await vi.waitFor(() => {
      dockRef!.changeDetectorRef.detectChanges();
      expect(shareBtn.classList.contains('qits-capture-picking')).toBe(false);
    });
    expect(dockEl.querySelector('.qits-agents-popover')).not.toBeNull();

    // Outside click when idle closes the popover.
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    dockRef!.changeDetectorRef.detectChanges();
    expect(dockEl.querySelector('.qits-agents-popover')).toBeNull();
  });

  it('renders harness quotas in the popover header without horizontal overflow on a phone viewport and degrades silently on queue failure (qits-6199)', async () => {
    const prevWidth = window.innerWidth;
    const prevHeight = window.innerHeight;
    await page.viewport(360, 640);

    try {
      fetchHandler = async (url) => {
        if (url.endsWith('/projects/api/work/queue')) {
          return jsonResponse({
            settings: { harnesses: ['AGY', 'CLAUDE', 'CODEX'] },
            quotas: [
              {
                harness: 'AGY',
                group: '3p',
                counts: false,
                window: 'FIVE_HOUR',
                usedPercent: 99,
                resetsAt: '2099-06-15T15:30:00Z',
              },
              {
                harness: 'AGY',
                group: 'gemini',
                counts: true,
                window: 'FIVE_HOUR',
                usedPercent: 18.84,
                resetsAt: '2099-06-15T15:30:00Z',
              },
              {
                harness: 'AGY',
                group: 'gemini',
                counts: true,
                window: 'WEEKLY',
                usedPercent: 7.16,
                resetsAt: '2099-06-20T00:00:00Z',
              },
              {
                harness: 'CLAUDE',
                counts: true,
                window: 'WEEKLY',
                usedPercent: 80,
                resetsAt: '2020-01-01T09:00:00Z',
              },
            ],
          });
        }
        return jsonResponse({
          agents: [
            {
              agentId: 'desk-phone',
              workspaceRowId: 60,
              runState: 'RUNNING',
              kind: 'PROJECT',
              name: 'desk',
              surface: 'project.work',
              harness: 'AGY',
              phase: 'READY',
              projectSlug: 'qits',
            },
          ],
        });
      };

      const dockEl = mountDock();
      dockEl.querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
      await vi.waitFor(() => {
        dockRef!.changeDetectorRef.detectChanges();
        expect(dockEl.querySelectorAll('.qits-agents-quota-harness')).toHaveLength(3);
      });

      const popover = dockEl.querySelector<HTMLElement>('.qits-agents-popover')!;
      const header = popover.querySelector<HTMLElement>('.qits-agents-popover-header')!;
      const cards = Array.from(header.querySelectorAll<HTMLElement>('.qits-agents-quota-harness'));

      expect(cards[0].textContent).toContain('Antigravity');
      expect(cards[0].textContent).toContain('5h');
      expect(cards[0].textContent).toContain('82% left');
      expect(cards[0].textContent).toContain('resets 2099-06-15 15:30 UTC');
      expect(cards[0].textContent).toContain('Weekly');
      expect(cards[0].textContent).toContain('93% left');
      expect(cards[0].textContent).toContain('resets 2099-06-20 00:00 UTC');
      expect(cards[0].textContent).not.toContain('1% left');

      expect(cards[1].textContent).toContain('Claude Code');
      expect(cards[1].textContent).toContain('Weekly');
      expect(cards[1].textContent).toContain('100% left');
      expect(cards[1].textContent).toContain('reset 2020-01-01 09:00 UTC');
      expect(cards[1].textContent).not.toContain('5h');

      expect(cards[2].textContent).toContain('CODEX');
      expect(cards[2].textContent).toContain('Not known');
      expect(cards[2].textContent).not.toMatch(/\d+%/);

      // Zero horizontal overflow inside popover, header, and every harness segment on 360px phone viewport.
      const popoverRect = popover.getBoundingClientRect();
      expect(popoverRect.left).toBeGreaterThanOrEqual(0);
      expect(popoverRect.right).toBeLessThanOrEqual(window.innerWidth + 0.5);
      expect(popover.scrollWidth).toBeLessThanOrEqual(popover.clientWidth + 1);
      expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth + 1);
      for (const card of cards) {
        expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1);
        expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(popoverRect.right + 0.5);
      }

      // Also verify 320px compact phone width stays free of horizontal overflow.
      await page.viewport(320, 568);
      dockRef!.changeDetectorRef.detectChanges();
      const narrowRect = popover.getBoundingClientRect();
      expect(narrowRect.right).toBeLessThanOrEqual(window.innerWidth + 0.5);
      expect(popover.scrollWidth).toBeLessThanOrEqual(popover.clientWidth + 1);
      expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth + 1);
      for (const card of cards) {
        expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1);
      }

      // Close, simulate work-queue failure, reopen: popover still lists agents silently with no error.
      dockEl.querySelector<HTMLButtonElement>('button.qits-agents-close')!.click();
      dockRef!.changeDetectorRef.detectChanges();

      fetchHandler = async (url) => {
        if (url.endsWith('/projects/api/work/queue')) {
          throw new TypeError('CORS blocked');
        }
        return jsonResponse({
          agents: [
            {
              agentId: 'desk-phone',
              workspaceRowId: 60,
              runState: 'RUNNING',
              kind: 'PROJECT',
              name: 'desk',
              surface: 'project.work',
              harness: 'AGY',
              phase: 'READY',
              projectSlug: 'qits',
            },
          ],
        });
      };

      dockEl.querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
      await vi.waitFor(() => {
        dockRef!.changeDetectorRef.detectChanges();
        expect(
          dockEl.querySelector('button.qits-agent-item-delivery-desk .qits-status-bubble-green'),
        ).not.toBeNull();
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      dockRef!.changeDetectorRef.detectChanges();

      expect(dockEl.querySelector('.qits-agents-error')).toBeNull();
      expect(dockEl.querySelector('.qits-agents-action-error')).toBeNull();
      expect(dockEl.querySelector('.qits-agents-quotas')).toBeNull();
    } finally {
      await page.viewport(prevWidth, prevHeight);
    }
  });
});
