import { DOCUMENT, PLATFORM_ID, type EnvironmentProviders, type Provider } from '@angular/core';
import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  QitsCaptureButton,
  resetAgentsVoicePopoverLoaderForTesting,
  resetAgentTerminalDialogLoaderForTesting,
  setAgentsVoicePopoverLoaderForTesting,
  setAgentTerminalDialogLoaderForTesting,
} from './capture-button.component';
import { resetCaptureForTesting, setCaptureRelay } from './capture-config';
import {
  QITS_ELEMENT_SHARE,
  type QitsElementShareHandler,
  type QitsElementShareRequest,
} from './element-share';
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
  NATIVE_VOICE_BRIDGE_WINDOW_KEY,
  type QitsNativeVoiceBridgePort,
} from './voice/native-voice-bridge';
import { partitionDockAgents, type QitsListedVoiceAgent } from './voice/voice-agents';
import {
  QITS_AGENT_AUDIO_ENGINE_FACTORY,
  QITS_AGENTS_POLL_INTERVAL_MS,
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

  serverClose(code: number, reason = ''): void {
    this.readyState = WEB_SOCKET_CLOSED;
    this.onclose?.(new CloseEvent('close', { code, reason, wasClean: code === 1000 }));
  }
}

class MockTerminalSocket implements WebSocketLike {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = WEB_SOCKET_CONNECTING;
  closed = false;
  readonly sent: string[] = [];

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = WEB_SOCKET_CLOSED;
  }

  open(): void {
    this.readyState = WEB_SOCKET_OPEN;
    this.onopen?.(new Event('open'));
  }

  deliver(text: string): void {
    this.onmessage?.(new MessageEvent<string>('message', { data: text }));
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

describe('partitionDockAgents (qits-6151, qits-6181)', () => {
  it('partitions Ad Hoc available/offline, singular Delivery Desk, singular Refiner, and allActiveAgents', () => {
    const raw: QitsListedVoiceAgent[] = [
      {
        agentId: 'adhoc-offline-away',
        workspaceRowId: 10,
        runState: 'RUNNING',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'AGY',
        phase: 'PROVISIONING',
        phaseDetail: 'node away: workstation',
        displayName: 'Workstation AdHoc',
      },
      {
        agentId: 'adhoc-ready-1',
        workspaceRowId: 11,
        runState: 'RUNNING',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'AGY',
        phase: 'READY',
        sessionName: 'Cluster AdHoc 1',
        host: 'ws-proof',
        projectSlug: 'shop',
        activity: 'IDLE',
      },
      {
        agentId: 'adhoc-stopped',
        workspaceRowId: 12,
        runState: 'STOPPED',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'CLAUDE',
        displayName: 'Stopped AdHoc',
      },
      {
        agentId: 'adhoc-ready-2',
        workspaceRowId: 13,
        runState: 'RUNNING',
        adhoc: true,
        harness: 'CLAUDE',
        displayName: 'Cluster AdHoc 2',
      },
      {
        agentId: 'adhoc-removed',
        workspaceRowId: 14,
        state: 'REMOVED',
        runState: 'STOPPED',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'AGY',
        displayName: 'Removed AdHoc',
      },
      {
        agentId: 'worker-1',
        workspaceRowId: 20,
        runState: 'RUNNING',
        kind: 'WORKER',
        surface: 'project.agent',
        harness: 'AGY',
        entityId: 'qits-6151',
        projectSlug: 'qits',
        activity: 'WORKING',
      },
      {
        agentId: 'refinement-room-1',
        workspaceRowId: 25,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'epic-chat',
        surface: 'epic.chat',
        harness: 'AGY',
        phase: 'READY',
        projectSlug: 'qits',
      },
      {
        agentId: 'desk-1',
        workspaceRowId: 29,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'desk',
        surface: 'project.work',
        sessionName: 'desk',
        harness: 'AGY',
        phase: 'READY',
        projectSlug: 'qits',
        activity: 'IDLE',
      },
      {
        agentId: 'refiner-1',
        workspaceRowId: 30,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'refiner',
        surface: 'project.refiner',
        harness: 'AGY',
        phase: 'READY',
        projectSlug: 'qits',
        activity: 'IDLE',
      },
    ];

    const part = partitionDockAgents(raw);
    expect(part.hasAvailableAdhoc).toBe(true);
    expect(part.adhocAgents.map((a) => [a.agentId, a.status])).toEqual([
      ['adhoc-ready-1', 'available'],
      ['adhoc-ready-2', 'available'],
      ['adhoc-offline-away', 'offline'],
      ['adhoc-stopped', 'offline'],
    ]);
    expect(part.adhocAgents[0].detail).toContain('ws-proof');
    expect(part.adhocAgents[2].detail).toContain('node away: workstation');

    expect(part.deliveryDesk.status).toBe('running');
    expect(part.deliveryDesk.title).toBe('Delivery Desk');
    expect(part.deliveryDesk.agentId).toBe('desk-1');
    expect(part.deliveryDesk.voiceAgent?.agentId).toBe('desk-1');
    expect(part.deliveryDesk.voiceAgent?.title).toBe('Delivery Desk');

    expect(part.refiner.status).toBe('running');
    expect(part.refiner.title).toBe('Refiner');
    expect(part.refiner.agentId).toBe('refiner-1');
    expect(part.refiner.voiceAgent?.agentId).toBe('refiner-1');
    expect(part.refiner.voiceAgent?.title).toBe('Refiner');

    expect(part.allActiveAgents.map((a) => a.agentId)).toEqual([
      'adhoc-ready-1',
      'adhoc-ready-2',
      'worker-1',
      'refinement-room-1',
      'desk-1',
      'refiner-1',
    ]);
    expect(part.allRunningAgents.map((a) => [a.agentId, a.voiceSupported])).toEqual([
      ['adhoc-ready-1', true],
      ['adhoc-ready-2', true],
      ['worker-1', true],
      ['refinement-room-1', true],
      ['desk-1', true],
      ['refiner-1', true],
    ]);
  });

  it('always returns stopped Delivery Desk and Refiner when missing or node-away, starting while provisioning, and tie-breaks on qits project', () => {
    const empty = partitionDockAgents([]);
    expect(empty.hasAvailableAdhoc).toBe(false);
    expect(empty.adhocAgents).toEqual([]);
    expect(empty.deliveryDesk.status).toBe('stopped');
    expect(empty.deliveryDesk.title).toBe('Delivery Desk');
    expect(empty.deliveryDesk.detail).toBe('Desk workspace');
    expect(empty.refiner.status).toBe('stopped');
    expect(empty.refiner.title).toBe('Refiner');
    expect(empty.refiner.detail).toBe('Desk workspace');
    expect(empty.allActiveAgents).toEqual([]);

    const starting = partitionDockAgents([
      {
        agentId: 'desk-start',
        workspaceRowId: 30,
        runState: 'RUNNING',
        kind: 'PROJECT',
        surface: 'project.work',
        harness: 'AGY',
        phase: 'PROVISIONING',
      },
      {
        agentId: 'refiner-start',
        workspaceRowId: 31,
        runState: 'RUNNING',
        kind: 'PROJECT',
        surface: 'project.refiner',
        harness: 'AGY',
        phase: 'PROVISIONING',
      },
    ]);
    expect(starting.deliveryDesk.status).toBe('starting');
    expect(starting.deliveryDesk.detail).toBe('Desk workspace · Provisioning');
    expect(starting.refiner.status).toBe('starting');
    expect(starting.refiner.detail).toBe('Desk workspace · Provisioning');

    const away = partitionDockAgents([
      {
        agentId: 'desk-away',
        workspaceRowId: 30,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'desk',
        harness: 'AGY',
        phase: 'PROVISIONING',
        phaseDetail: 'node away: desk-node',
      },
      {
        agentId: 'refiner-away',
        workspaceRowId: 31,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'refiner',
        harness: 'AGY',
        phase: 'PROVISIONING',
        phaseDetail: 'node away: desk-node',
      },
    ]);
    expect(away.deliveryDesk.status).toBe('stopped');
    expect(away.deliveryDesk.detail).toBe('node away: desk-node');
    expect(away.refiner.status).toBe('stopped');
    expect(away.refiner.detail).toBe('node away: desk-node');

    const tieBreak = partitionDockAgents([
      {
        agentId: 'desk-shop',
        workspaceRowId: 40,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'desk',
        surface: 'project.work',
        harness: 'AGY',
        phase: 'READY',
        projectSlug: 'shop',
      },
      {
        agentId: 'desk-qits',
        workspaceRowId: 41,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'desk',
        surface: 'project.work',
        harness: 'CLAUDE',
        phase: 'READY',
        repositoryProjectSlug: 'qits',
      },
      {
        agentId: 'refiner-qits-starting',
        workspaceRowId: 42,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'refiner',
        harness: 'AGY',
        phase: 'PROVISIONING',
        projectSlug: 'qits',
      },
      {
        agentId: 'refiner-shop-running',
        workspaceRowId: 43,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'refiner',
        harness: 'AGY',
        phase: 'READY',
        projectSlug: 'shop',
      },
    ]);
    expect(tieBreak.deliveryDesk.status).toBe('running');
    expect(tieBreak.deliveryDesk.agentId).toBe('desk-qits');
    expect(tieBreak.deliveryDesk.voiceAgent?.title).toBe('Delivery Desk');
    // Higher rank (running) beats lower rank (starting) even when lower rank is qits.
    expect(tieBreak.refiner.status).toBe('running');
    expect(tieBreak.refiner.agentId).toBe('refiner-shop-running');
  });

  it('classifies running non-voice agents as unsupported, keeps offline/stopped gray, and does not treat already-running agents as starting (qits-6195)', () => {
    const part = partitionDockAgents([
      {
        agentId: 'adhoc-stopped-codex',
        workspaceRowId: 10,
        runState: 'STOPPED',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'CODEX',
        displayName: 'Stopped Codex',
      },
      {
        agentId: 'adhoc-codex-running',
        workspaceRowId: 11,
        runState: 'RUNNING',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'CODEX',
        phase: 'READY',
        host: 'ws-proof',
        projectSlug: 'qits',
        activity: 'IDLE',
        displayName: 'Running Codex',
      },
      {
        agentId: 'adhoc-codex-phase-starting',
        workspaceRowId: 12,
        runState: 'RUNNING',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'CODEX',
        phase: 'STARTING',
        host: 'ws-proof',
        projectSlug: 'qits',
        displayName: 'Codex Phase Starting',
      },
      {
        agentId: 'adhoc-away-codex',
        workspaceRowId: 13,
        runState: 'RUNNING',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'CODEX',
        phase: 'READY',
        phaseDetail: 'node away: workstation',
        displayName: 'Away Codex',
      },
      {
        agentId: 'adhoc-unreachable-codex',
        workspaceRowId: null,
        runState: 'RUNNING',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'CODEX',
        phase: 'STARTING',
        displayName: 'Unreachable Codex',
      },
      {
        agentId: 'adhoc-agy-phase-starting',
        workspaceRowId: 14,
        runState: 'RUNNING',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'AGY',
        phase: 'STARTING',
        host: 'ws-proof',
        projectSlug: 'qits',
        displayName: 'Running Agy',
      },
      {
        agentId: 'desk-codex',
        workspaceRowId: 29,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'desk',
        surface: 'project.work',
        harness: 'CODEX',
        phase: 'STARTING',
        projectSlug: 'qits',
        activity: 'IDLE',
      },
      {
        agentId: 'refiner-codex',
        workspaceRowId: 30,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'refiner',
        surface: 'project.refiner',
        harness: 'CODEX',
        phase: 'STARTING',
        projectSlug: 'qits',
        activity: 'IDLE',
      },
    ]);

    expect(part.hasAvailableAdhoc).toBe(true);
    expect(part.adhocAgents.map((a) => [a.agentId, a.status])).toEqual([
      ['adhoc-agy-phase-starting', 'available'],
      ['adhoc-codex-running', 'unsupported'],
      ['adhoc-codex-phase-starting', 'unsupported'],
      ['adhoc-stopped-codex', 'offline'],
      ['adhoc-away-codex', 'offline'],
      ['adhoc-unreachable-codex', 'offline'],
    ]);
    expect(part.adhocAgents[0].voiceAgent?.agentId).toBe('adhoc-agy-phase-starting');
    expect(part.adhocAgents[0].detail).not.toContain('Starting');
    expect(part.adhocAgents[1].voiceAgent).toBeNull();
    expect(part.adhocAgents[1].detail).toBe('CODEX · qits · ws-proof · Idle');
    expect(part.adhocAgents[2].voiceAgent).toBeNull();
    expect(part.adhocAgents[2].detail).toBe('CODEX · qits · ws-proof');
    expect(part.adhocAgents[2].detail).not.toContain('Starting');
    expect(part.adhocAgents[5].detail).not.toContain('Starting');

    expect(part.deliveryDesk.status).toBe('unsupported');
    expect(part.deliveryDesk.agentId).toBe('desk-codex');
    expect(part.deliveryDesk.voiceAgent).toBeNull();
    expect(part.deliveryDesk.detail).toBe('CODEX · qits · Idle');
    expect(part.deliveryDesk.detail).not.toContain('Starting');

    expect(part.refiner.status).toBe('unsupported');
    expect(part.refiner.agentId).toBe('refiner-codex');
    expect(part.refiner.voiceAgent).toBeNull();
    expect(part.refiner.detail).toBe('CODEX · qits · Idle');
    expect(part.refiner.detail).not.toContain('Starting');

    // Running voice-capable Delivery Desk and Refiner with phase === 'STARTING' are already running, not starting.
    const runningNamedAgents = partitionDockAgents([
      {
        agentId: 'desk-running',
        workspaceRowId: 30,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'desk',
        surface: 'project.work',
        harness: 'AGY',
        phase: 'STARTING',
        projectSlug: 'qits',
      },
      {
        agentId: 'refiner-running',
        workspaceRowId: 31,
        runState: 'RUNNING',
        kind: 'PROJECT',
        name: 'refiner',
        harness: 'AGY',
        phase: 'STARTING',
        projectSlug: 'qits',
      },
    ]);
    expect(runningNamedAgents.deliveryDesk.status).toBe('running');
    expect(runningNamedAgents.deliveryDesk.voiceAgent?.agentId).toBe('desk-running');
    expect(runningNamedAgents.refiner.status).toBe('running');
    expect(runningNamedAgents.refiner.voiceAgent?.agentId).toBe('refiner-running');

    // Genuinely queued Delivery Desk and Refiner (not yet RUNNING) stay starting.
    const queuedNamedAgents = partitionDockAgents([
      {
        agentId: 'desk-queued',
        workspaceRowId: null,
        runState: 'QUEUED',
        kind: 'PROJECT',
        name: 'desk',
        surface: 'project.work',
        harness: 'AGY',
        phase: 'STARTING',
      },
      {
        agentId: 'refiner-queued',
        workspaceRowId: null,
        runState: 'QUEUED',
        kind: 'PROJECT',
        name: 'refiner',
        harness: 'AGY',
        phase: 'STARTING',
      },
    ]);
    expect(queuedNamedAgents.deliveryDesk.status).toBe('starting');
    expect(queuedNamedAgents.refiner.status).toBe('starting');

    // Only unsupported Ad Hoc present => hasAvailableAdhoc stays false.
    const onlyUnsupported = partitionDockAgents([
      {
        agentId: 'adhoc-codex-only',
        workspaceRowId: 15,
        runState: 'RUNNING',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'CODEX',
        phase: 'READY',
        displayName: 'Only Codex',
      },
    ]);
    expect(onlyUnsupported.hasAvailableAdhoc).toBe(false);
    expect(onlyUnsupported.adhocAgents[0].status).toBe('unsupported');
    expect(onlyUnsupported.allActiveAgents).toEqual([]);
    expect(onlyUnsupported.allRunningAgents.map((a) => [a.agentId, a.voiceSupported])).toEqual([
      ['adhoc-codex-only', false],
    ]);
    expect(onlyUnsupported.allRunningAgents[0].voiceAgent).toBeNull();
  });
});

describe('QitsCaptureButton Agents Voice Live dock', () => {
  const INGEST = 'https://workspaces.qits.example.org/workspaces/api/capture';
  let fixture: ComponentFixture<QitsCaptureButton> | null = null;
  let audioSockets: MockAudioSocket[];
  let terminalSockets: MockTerminalSocket[];
  let engines: MockAudioEngine[];
  let fetchCalls: { url: string; init: RequestInit }[];
  let fetchHandler: (url: string, init: RequestInit) => Promise<Response>;
  let tokenRenewals = signal(0);
  let currentAccessToken = 'tok-1';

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
    fetchCalls = [];
    tokenRenewals = signal(0);
    currentAccessToken = 'tok-1';
    fetchHandler = async () =>
      jsonResponse({
        agents: [
          {
            agentId: 'agy-1',
            workspaceRowId: 1,
            runState: 'RUNNING',
            kind: 'WORK',
            harness: 'AGY',
            sessionName: 'Alpha Session',
            projectSlug: 'qits',
            activity: 'IDLE',
          },
          {
            agentId: 'claude-1',
            workspaceRowId: 2,
            runState: 'RUNNING',
            kind: 'WORK',
            harness: 'CLAUDE',
            entityId: 'qits-6140',
            projectSlug: 'qits',
            activity: 'WORKING',
          },
          {
            agentId: 'asleep-1',
            workspaceRowId: 3,
            runState: 'RUNNING',
            kind: 'ADHOC',
            harness: 'AGY',
            adhoc: true,
            phase: 'QUEUED',
            displayName: 'Asleep AdHoc',
          },
        ],
      });
  });

  afterEach(() => {
    fixture?.destroy();
    fixture = null;
    resetAgentsVoicePopoverLoaderForTesting();
    resetAgentTerminalDialogLoaderForTesting();
    resetVoiceRuntimeLoaderForTesting();
    TestBed.resetTestingModule();
    resetCaptureForTesting();
  });

  function mount(options: {
    pageHref?: string;
    ingestUrl?: string | null;
    resourceAttributes?: Record<string, string>;
    withBearer?: boolean;
    pollIntervalMs?: number;
    elementShare?: QitsElementShareHandler;
  }): ComponentFixture<QitsCaptureButton> {
    const pageHref = options.pageHref ?? 'https://app.myproj.example.org/dashboard';
    const parsedPage = new URL(pageHref);
    setCaptureRelay(
      options.ingestUrl === null
        ? null
        : {
            ingestUrl: options.ingestUrl ?? INGEST,
            resourceAttributes: options.resourceAttributes ?? {},
          },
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
      { provide: QITS_AGENTS_POLL_INTERVAL_MS, useValue: options.pollIntervalMs ?? 20 },
    ];
    if (options.elementShare) {
      providers.push({ provide: QITS_ELEMENT_SHARE, useValue: options.elementShare });
    }

    if (options.withBearer !== false) {
      providers.push(
        provideQitsBearerSignIn({
          clientId: 'qits-spa',
          idpOrigin: 'https://idp.qits.example.org',
          callbackRoute: false,
        }),
        {
          provide: QitsTokens,
          useValue: {
            accessToken: async () => currentAccessToken,
            retryToken: async () => null,
            renewals: tokenRenewals.asReadonly(),
          },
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

  async function openPopover(): Promise<void> {
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    fixture!.detectChanges();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agent-item-refiner')).not.toBeNull();
    });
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

  it('keeps top-level focused on Ad Hoc + always-visible Refiner, moves workers to All agents submenu, lazy-loads once, and preserves Voice Live', async () => {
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
      expect(rootEl().querySelector('button.qits-agent-item-refiner')).not.toBeNull();
    });

    await vi.waitFor(() => {
      expect(fetchCalls).toHaveLength(2);
    });
    const agentsCall = fetchCalls.find((c) => c.url.includes('/workspaces/api/agents'));
    const queueCall = fetchCalls.find((c) => c.url.includes('/projects/api/work/queue'));
    expect(agentsCall?.url).toBe(
      'https://workspaces.qits.example.org/workspaces/api/agents?state=ACTIVE',
    );
    expect(agentsCall?.init.credentials).toBe('omit');
    expect(new Headers(agentsCall?.init.headers).get('authorization')).toBe('Bearer tok-1');
    expect(queueCall?.url).toBe('https://projects.qits.example.org/projects/api/work/queue');
    expect(queueCall?.init.credentials).toBe('omit');
    expect(new Headers(queueCall?.init.headers).get('authorization')).toBe('Bearer tok-1');

    // Top-level shows offline Ad Hoc (gray + Offline), red Ad Hoc creation entry, red Delivery
    // Desk, and red Refiner in that exact order; workers (Alpha Session, qits-6140) are NOT at the
    // top level.
    const primaryList = rootEl().querySelector('.qits-agents-primary-list')!;
    expect(primaryList.textContent).not.toContain('Alpha Session');
    expect(primaryList.textContent).not.toContain('qits-6140');

    const primaryRows = Array.from(primaryList.querySelectorAll<HTMLElement>('.qits-agent-item'));
    expect(primaryRows.map((row) => row.className)).toEqual([
      expect.stringContaining('qits-agent-item-offline'),
      expect.stringContaining('qits-agent-item-adhoc-create'),
      expect.stringContaining('qits-agent-item-delivery-desk'),
      expect.stringContaining('qits-agent-item-refiner'),
    ]);

    const offlineAdhoc = primaryList.querySelector<HTMLElement>('div.qits-agent-item-offline')!;
    expect(offlineAdhoc).not.toBeNull();
    expect(offlineAdhoc.textContent).toContain('Asleep AdHoc');
    expect(offlineAdhoc.textContent).toContain('Offline');
    expect(offlineAdhoc.querySelector('.qits-status-bubble-gray')).not.toBeNull();
    expect(offlineAdhoc.querySelector('button')).toBeNull();

    const createAdhocBtn = primaryList.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc-create',
    )!;
    expect(createAdhocBtn).not.toBeNull();
    expect(createAdhocBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();

    const deliveryDeskBtn = primaryList.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-delivery-desk',
    )!;
    expect(deliveryDeskBtn).not.toBeNull();
    expect(deliveryDeskBtn.textContent).toContain('Delivery Desk');
    expect(deliveryDeskBtn.textContent).toContain('Start');
    expect(deliveryDeskBtn.getAttribute('aria-label')).toBe('Start Delivery Desk');
    expect(deliveryDeskBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();

    const refinerBtn = primaryList.querySelector<HTMLButtonElement>(
      'button.qits-agent-item-refiner',
    )!;
    expect(refinerBtn).not.toBeNull();
    expect(refinerBtn.textContent).toContain('Refiner');
    expect(refinerBtn.textContent).toContain('Start');
    expect(refinerBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();

    // All agents trigger shows count 2 and opens the submenu containing Alpha Session and qits-6140.
    const trigger = rootEl().querySelector<HTMLButtonElement>('button.qits-all-agents-trigger')!;
    expect(trigger.getAttribute('aria-haspopup')).toBe('true');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.querySelector('.qits-all-agents-count')?.textContent?.trim()).toBe('2');

    trigger.click();
    fixture!.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const submenuItems = rootEl().querySelectorAll<HTMLElement>('div.qits-all-agent-item');
    expect(submenuItems).toHaveLength(2);
    expect(submenuItems[0].textContent).toContain('Alpha Session');
    expect(submenuItems[0].textContent).toContain('AGY · qits · Idle');
    expect(submenuItems[1].textContent).toContain('qits-6140');
    expect(submenuItems[1].textContent).toContain('CLAUDE · qits · Working');

    // Clicking row body starts no voice call; clicking microphone icon button starts Voice Live synchronously.
    submenuItems[0].querySelector<HTMLElement>('.qits-agent-title')!.click();
    expect(engines).toHaveLength(0);
    expect(audioSockets).toHaveLength(0);

    submenuItems[0].querySelector<HTMLButtonElement>('button.qits-agent-mic-btn')!.click();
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

    // Transient drop shows Reconnecting… in popover and aria-label, then recovers seamlessly.
    audioSockets[0].serverClose(1006, '');
    fixture!.detectChanges();
    expect(voice.state()).toBe('reconnecting');
    expect(voice.active()).toBe(true);
    expect(rootEl().querySelector('.qits-agents-active-meta')?.textContent).toContain(
      'Reconnecting…',
    );
    expect(agentsBtn.getAttribute('aria-label')).toBe('Agents — Voice Live reconnecting');
    await vi.waitFor(() => expect(audioSockets).toHaveLength(2));
    audioSockets[1].open();
    fixture!.detectChanges();
    expect(voice.live()).toBe(true);
    expect(engines).toHaveLength(1);
    expect(engines[0].disposed).toBe(false);

    // Mute and unmute.
    const muteBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agents-mute')!;
    expect(muteBtn.getAttribute('aria-pressed')).toBe('false');
    muteBtn.click();
    fixture!.detectChanges();
    expect(voice.muted()).toBe(true);
    expect(engines[0].muted).toBe(true);
    expect(muteBtn.getAttribute('aria-pressed')).toBe('true');
    expect(muteBtn.textContent?.trim()).toBe('Unmute');

    // First Escape closes the submenu while keeping the popover open.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    fixture!.detectChanges();
    expect(rootEl().querySelector('#qits-all-agents-submenu')).toBeNull();
    expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    // Second Escape closes the popover; live muted badge remains reactive on Agents button.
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

  it('shows running Delivery Desk with green glass bubble before Refiner and starts Voice Live synchronously', async () => {
    fetchHandler = async () =>
      jsonResponse({
        agents: [
          {
            agentId: 'adhoc-live-1',
            workspaceRowId: 10,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'READY',
            sessionName: 'Live AdHoc',
            projectSlug: 'qits',
          },
          {
            agentId: 'desk-live-1',
            workspaceRowId: 20,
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
            agentId: 'refiner-live-1',
            workspaceRowId: 30,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'refiner',
            surface: 'project.refiner',
            harness: 'AGY',
            phase: 'READY',
            projectSlug: 'qits',
          },
          {
            agentId: 'worker-live-1',
            workspaceRowId: 40,
            runState: 'RUNNING',
            kind: 'WORKER',
            surface: 'project.agent',
            harness: 'AGY',
            entityId: 'qits-6181',
            projectSlug: 'qits',
          },
        ],
      });

    mount({ pageHref: 'https://qits.example.org/' });
    await openPopover();

    const primaryRows = Array.from(
      rootEl().querySelectorAll<HTMLElement>('.qits-agents-primary-list .qits-agent-item'),
    );
    expect(primaryRows.map((row) => row.className)).toEqual([
      expect.stringContaining('qits-agent-item-adhoc'),
      expect.stringContaining('qits-agent-item-delivery-desk'),
      expect.stringContaining('qits-agent-item-refiner'),
    ]);
    expect(rootEl().querySelector('.qits-agents-primary-list')?.textContent).not.toContain(
      'qits-6181',
    );

    const deskRow = rootEl().querySelector<HTMLElement>('div.qits-agent-item-delivery-desk')!;
    expect(deskRow).not.toBeNull();
    expect(deskRow.querySelector('.qits-status-bubble-green')?.getAttribute('data-status')).toBe(
      'green',
    );
    expect(deskRow.textContent).toContain('Delivery Desk');

    // Terminal button sits immediately to the left of the Microphone button.
    const deskTermBtn = deskRow.querySelector<HTMLButtonElement>('button.qits-agent-terminal-btn')!;
    const deskMicBtn = deskRow.querySelector<HTMLButtonElement>('button.qits-agent-mic-btn')!;
    expect(deskTermBtn.getAttribute('aria-label')).toBe('Open terminal for Delivery Desk');
    expect(deskMicBtn.getAttribute('aria-label')).toBe('Start voice call with Delivery Desk');
    expect(deskMicBtn.getAttribute('aria-pressed')).toBe('false');
    expect(
      deskTermBtn.compareDocumentPosition(deskMicBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Clicking the row body does nothing; clicking the mic button starts Voice Live synchronously.
    deskRow.querySelector<HTMLElement>('.qits-agent-title')!.click();
    expect(engines).toHaveLength(0);

    deskMicBtn.click();
    expect(engines[0].unlocked).toBe(true);
    await vi.waitFor(() => expect(audioSockets).toHaveLength(1));
    audioSockets[0].open();
    fixture!.detectChanges();

    const voice = TestBed.inject(QitsAgentVoiceService);
    expect(voice.activeAgentId()).toBe('desk-live-1');
    expect(voice.activeAgentLabel()).toBe('Delivery Desk');
    expect(deskRow.classList.contains('qits-agent-item-active')).toBe(true);
    expect(deskMicBtn.getAttribute('aria-pressed')).toBe('true');
    expect(deskMicBtn.getAttribute('aria-label')).toBe('Delivery Desk — Live');
    expect(deskMicBtn.classList.contains('qits-agent-mic-btn-live')).toBe(true);
  });

  it('starts stopped Delivery Desk via sibling projectsOrigin, shows starting feedback, prevents double-clicks, polls until green, then starts Voice Live', async () => {
    let pollCount = 0;
    let resolveStartPost!: (res: Response) => void;
    fetchHandler = async (url, init) => {
      if (url.endsWith('/projects/api/work/queue')) {
        return jsonResponse({ settings: { harnesses: [] }, quotas: [] });
      }
      if (url.endsWith('/projects/api/projects/qits/agents/desk/start')) {
        expect(init.method).toBe('POST');
        expect(init.credentials).toBe('omit');
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer tok-1');
        return new Promise<Response>((resolve) => {
          resolveStartPost = resolve;
        });
      }
      pollCount++;
      if (pollCount === 1) {
        return jsonResponse({ agents: [] });
      }
      if (pollCount === 2) {
        return jsonResponse({
          agents: [
            {
              agentId: 'desk-1',
              workspaceRowId: 76,
              runState: 'RUNNING',
              kind: 'PROJECT',
              name: 'desk',
              surface: 'project.work',
              harness: 'AGY',
              phase: 'PROVISIONING',
              projectSlug: 'qits',
            },
          ],
        });
      }
      return jsonResponse({
        agents: [
          {
            agentId: 'desk-1',
            workspaceRowId: 76,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'desk',
            surface: 'project.work',
            harness: 'AGY',
            phase: 'READY',
            projectSlug: 'qits',
            activity: 'IDLE',
          },
        ],
      });
    };

    mount({ pageHref: 'https://shop.example.org/orders', pollIntervalMs: 15 });
    await openPopover();

    const deskBtn = rootEl().querySelector<HTMLButtonElement>(
      'button.qits-agent-item-delivery-desk',
    )!;
    expect(deskBtn.querySelector('.qits-status-bubble-red')?.getAttribute('data-status')).toBe(
      'red',
    );
    expect(deskBtn.getAttribute('aria-label')).toBe('Start Delivery Desk');
    expect(deskBtn.textContent).toContain('Start');

    // Click twice rapidly — only one POST is sent.
    deskBtn.click();
    fixture!.detectChanges();
    expect(deskBtn.disabled).toBe(true);
    expect(deskBtn.getAttribute('aria-busy')).toBe('true');
    expect(deskBtn.getAttribute('aria-label')).toBe('Delivery Desk — starting');
    expect(deskBtn.textContent).toContain('Starting…');
    expect(deskBtn.querySelector('.qits-status-bubble-starting')?.getAttribute('data-status')).toBe(
      'starting',
    );
    deskBtn.click();

    await vi.waitFor(() => {
      expect(fetchCalls.filter((c) => c.url.includes('/desk/start'))).toHaveLength(1);
    });
    const startCalls = fetchCalls.filter((c) => c.url.includes('/desk/start'));
    expect(startCalls[0].url).toBe(
      'https://projects.qits.example.org/projects/api/projects/qits/agents/desk/start',
    );

    resolveStartPost(jsonResponse({ name: 'desk', state: 'RUNNING' }));

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(
        rootEl().querySelector('div.qits-agent-item-delivery-desk .qits-status-bubble-green'),
      ).not.toBeNull();
    });
    const runningDeskRow = rootEl().querySelector<HTMLElement>(
      'div.qits-agent-item-delivery-desk',
    )!;
    const deskMicBtn = runningDeskRow.querySelector<HTMLButtonElement>(
      'button.qits-agent-mic-btn',
    )!;
    expect(
      runningDeskRow.querySelector<HTMLButtonElement>('button.qits-agent-terminal-btn'),
    ).not.toBeNull();

    // Clicking mic button on green Delivery Desk starts Voice Live synchronously.
    deskMicBtn.click();
    expect(engines[0].unlocked).toBe(true);
    await vi.waitFor(() => expect(audioSockets).toHaveLength(1));
    audioSockets[0].open();
    fixture!.detectChanges();
    const voice = TestBed.inject(QitsAgentVoiceService);
    expect(voice.activeAgentId()).toBe('desk-1');
    expect(voice.activeAgentLabel()).toBe('Delivery Desk');
  });

  it('starts stopped Refiner via sibling projectsOrigin, shows starting feedback, prevents double-clicks, polls until green, then starts Voice Live', async () => {
    let pollCount = 0;
    let resolveStartPost!: (res: Response) => void;
    fetchHandler = async (url, init) => {
      if (url.endsWith('/projects/api/work/queue')) {
        return jsonResponse({ settings: { harnesses: [] }, quotas: [] });
      }
      if (url.endsWith('/projects/api/projects/qits/agents/refiner/start')) {
        expect(init.method).toBe('POST');
        expect(init.credentials).toBe('omit');
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer tok-1');
        return new Promise<Response>((resolve) => {
          resolveStartPost = resolve;
        });
      }
      pollCount++;
      if (pollCount === 1) {
        return jsonResponse({ agents: [] });
      }
      if (pollCount === 2) {
        return jsonResponse({
          agents: [
            {
              agentId: 'refiner-1',
              workspaceRowId: 77,
              runState: 'RUNNING',
              kind: 'PROJECT',
              name: 'refiner',
              surface: 'project.refiner',
              harness: 'AGY',
              phase: 'PROVISIONING',
              projectSlug: 'qits',
            },
          ],
        });
      }
      return jsonResponse({
        agents: [
          {
            agentId: 'refiner-1',
            workspaceRowId: 77,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'refiner',
            surface: 'project.refiner',
            harness: 'AGY',
            phase: 'READY',
            projectSlug: 'qits',
            activity: 'IDLE',
          },
        ],
      });
    };

    mount({ pageHref: 'https://shop.example.org/orders', pollIntervalMs: 15 });
    await openPopover();

    const refinerBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agent-item-refiner')!;
    expect(refinerBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();
    expect(refinerBtn.textContent).toContain('Start');

    // Click twice rapidly — only one POST is sent.
    refinerBtn.click();
    fixture!.detectChanges();
    expect(refinerBtn.disabled).toBe(true);
    expect(refinerBtn.textContent).toContain('Starting…');
    expect(refinerBtn.querySelector('.qits-status-bubble-starting')).not.toBeNull();
    refinerBtn.click();

    await vi.waitFor(() => {
      expect(fetchCalls.filter((c) => c.url.includes('/refiner/start'))).toHaveLength(1);
    });
    const startCalls = fetchCalls.filter((c) => c.url.includes('/refiner/start'));
    expect(startCalls[0].url).toBe(
      'https://projects.qits.example.org/projects/api/projects/qits/agents/refiner/start',
    );

    resolveStartPost(jsonResponse({ name: 'refiner', state: 'RUNNING' }));

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(
        rootEl().querySelector('div.qits-agent-item-refiner .qits-status-bubble-green'),
      ).not.toBeNull();
    });
    const runningRefinerRow = rootEl().querySelector<HTMLElement>('div.qits-agent-item-refiner')!;
    const refinerMicBtn = runningRefinerRow.querySelector<HTMLButtonElement>(
      'button.qits-agent-mic-btn',
    )!;
    expect(
      runningRefinerRow.querySelector<HTMLButtonElement>('button.qits-agent-terminal-btn'),
    ).not.toBeNull();

    // Clicking mic button on green Refiner starts Voice Live synchronously.
    refinerMicBtn.click();
    expect(engines[0].unlocked).toBe(true);
    await vi.waitFor(() => expect(audioSockets).toHaveLength(1));
    audioSockets[0].open();
    fixture!.detectChanges();
    const voice = TestBed.inject(QitsAgentVoiceService);
    expect(voice.activeAgentId()).toBe('refiner-1');
    expect(voice.activeAgentLabel()).toBe('Refiner');
  });

  it('creates a non-admin node-placed Ad Hoc agent when zero are available (including when existing ones are offline), polls until green, and hides creation row', async () => {
    let listCalls = 0;
    let createPayload: unknown = null;
    let resolveCreate!: (res: Response) => void;
    fetchHandler = async (url, init) => {
      if (url.endsWith('/projects/api/work/queue')) {
        return jsonResponse({ settings: { harnesses: [] }, quotas: [] });
      }
      if (url.endsWith('/workspaces/api/adhoc/agents')) {
        expect(init.method).toBe('POST');
        expect(init.credentials).toBe('omit');
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer tok-1');
        createPayload = JSON.parse(String(init.body));
        return new Promise<Response>((resolve) => {
          resolveCreate = resolve;
        });
      }
      listCalls++;
      const offlineWorkstation: QitsListedVoiceAgent = {
        agentId: 'adhoc-workstation',
        workspaceRowId: 5,
        runState: 'RUNNING',
        kind: 'ADHOC',
        adhoc: true,
        harness: 'AGY',
        phase: 'PROVISIONING',
        phaseDetail: 'node away: workstation',
        displayName: 'Workstation',
      };
      if (listCalls === 1) {
        return jsonResponse({ agents: [offlineWorkstation] });
      }
      if (listCalls === 2) {
        return jsonResponse({
          agents: [
            offlineWorkstation,
            {
              agentId: 'adhoc-node-new',
              workspaceRowId: 88,
              runState: 'RUNNING',
              kind: 'ADHOC',
              adhoc: true,
              harness: 'AGY',
              phase: 'PROVISIONING',
              projectSlug: 'shop',
              displayName: 'Shop AdHoc',
            },
          ],
        });
      }
      return jsonResponse({
        agents: [
          offlineWorkstation,
          {
            agentId: 'adhoc-node-new',
            workspaceRowId: 88,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'READY',
            host: 'ws-proof',
            projectSlug: 'shop',
            displayName: 'Shop AdHoc',
            activity: 'IDLE',
          },
        ],
      });
    };

    mount({ pageHref: 'https://shop.example.org/checkout', pollIntervalMs: 15 });
    await openPopover();

    // Existing offline Ad Hoc agent is shown with gray bubble + Offline, AND red creation entry is shown.
    expect(rootEl().querySelector('div.qits-agent-item-offline')?.textContent).toContain(
      'Workstation',
    );
    const createBtn = rootEl().querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc-create',
    )!;
    expect(createBtn).not.toBeNull();
    expect(createBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();

    // Double-click guard while request is in flight.
    createBtn.click();
    fixture!.detectChanges();
    expect(createBtn.disabled).toBe(true);
    expect(createBtn.textContent).toContain('Creating…');
    expect(createBtn.querySelector('.qits-status-bubble-starting')).not.toBeNull();
    createBtn.click();

    await vi.waitFor(() => {
      expect(createPayload).not.toBeNull();
    });
    expect(createPayload).toEqual({
      projectId: 'shop',
      home: 'nodes',
      admin: false,
    });
    expect(fetchCalls.filter((c) => c.url.endsWith('/workspaces/api/adhoc/agents'))).toHaveLength(
      1,
    );

    resolveCreate(jsonResponse({ agentId: 'adhoc-node-new' }));

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('button.qits-agent-item-adhoc-create')).toBeNull();
    });

    const availableAdhoc = rootEl().querySelector<HTMLElement>(
      'div.qits-agent-item-adhoc:not(.qits-agent-item-offline)',
    )!;
    expect(availableAdhoc).not.toBeNull();
    expect(availableAdhoc.querySelector('.qits-status-bubble-green')).not.toBeNull();
    expect(availableAdhoc.textContent).toContain('Shop AdHoc');
    expect(availableAdhoc.textContent).toContain('ws-proof');
    expect(availableAdhoc.querySelector('button.qits-agent-terminal-btn')).not.toBeNull();
    expect(availableAdhoc.querySelector('button.qits-agent-mic-btn')).not.toBeNull();
  });

  it('shows actual cluster node name in Starting on <node> once known from poll, with clean fallback before assignment (qits-6192)', async () => {
    let pollStage = 0;
    let resolvePoll2!: (res: Response) => void;
    let resolvePoll3!: (res: Response) => void;
    fetchHandler = async (url) => {
      if (url.endsWith('/projects/api/work/queue')) {
        return jsonResponse({ settings: { harnesses: [] }, quotas: [] });
      }
      if (url.endsWith('/workspaces/api/adhoc/agents')) {
        return jsonResponse({ agentId: 'adhoc-node-poll', host: '   ', workspace: { host: null } });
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
            agentId: 'adhoc-node-poll',
            workspaceRowId: 90,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'READY',
            host: 'ws-proof',
            projectSlug: 'qits',
            displayName: 'Ad hoc 1',
          },
        ],
      });
    };

    mount({ pageHref: 'https://qits.example.org/', pollIntervalMs: 15 });
    await openPopover();

    const createBtn = rootEl().querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc-create',
    )!;
    createBtn.click();

    // Before placement node is assigned (blank host in create response), fallback stays clean.
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(pollStage).toBe(2);
    });
    const detailEl = () => createBtn.querySelector('.qits-agent-detail')?.textContent?.trim();
    expect(detailEl()).toBe('Starting on cluster node…');
    expect(detailEl()).not.toContain('undefined');
    expect(createBtn.getAttribute('aria-label')).toBe('Ad Hoc agent — starting');

    // Poll reports assigned placement node while still PROVISIONING -> updates to 'Starting on ws-proof…'.
    resolvePoll2(
      jsonResponse({
        agents: [
          {
            agentId: 'adhoc-node-poll',
            workspaceRowId: 90,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'PROVISIONING',
            host: 'ws-proof',
            projectSlug: 'qits',
            displayName: 'Ad hoc 1',
          },
        ],
      }),
    );

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(detailEl()).toBe('Starting on ws-proof…');
    });
    expect(createBtn.getAttribute('aria-label')).toBe('Ad Hoc agent — starting on ws-proof');

    // Once poll reports READY, creation row disappears and available Ad Hoc row renders.
    await vi.waitFor(() => expect(pollStage).toBe(3));
    resolvePoll3(
      jsonResponse({
        agents: [
          {
            agentId: 'adhoc-node-poll',
            workspaceRowId: 90,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'READY',
            host: 'ws-proof',
            projectSlug: 'qits',
            displayName: 'Ad hoc 1',
          },
        ],
      }),
    );
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('button.qits-agent-item-adhoc-create')).toBeNull();
    });
  });

  it('shows Starting on <node> immediately from create response host/workspace.host and clears stale node on failure (qits-6192)', async () => {
    let createAttempt = 0;
    let resolveNextPoll: ((res: Response) => void) | null = null;
    fetchHandler = async (url) => {
      if (url.endsWith('/projects/api/work/queue')) {
        return jsonResponse({ settings: { harnesses: [] }, quotas: [] });
      }
      if (url.endsWith('/workspaces/api/adhoc/agents')) {
        createAttempt++;
        if (createAttempt === 1) {
          return jsonResponse({
            agentId: 'adhoc-node-1',
            workspace: { id: 101, workspaceId: 'ws-101', host: '  ws-proof  ' },
          });
        }
        return jsonResponse({ agentId: 'adhoc-node-2' });
      }
      if (createAttempt === 0) {
        return jsonResponse({ agents: [] });
      }
      return new Promise<Response>((resolve) => {
        resolveNextPoll = resolve;
      });
    };

    mount({ pageHref: 'https://qits.example.org/', pollIntervalMs: 15 });
    await openPopover();

    const createBtn = rootEl().querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc-create',
    )!;
    createBtn.click();

    // Immediately displays trimmed node name from create response before poll settles.
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(createBtn.querySelector('.qits-agent-detail')?.textContent?.trim()).toBe(
        'Starting on ws-proof…',
      );
    });
    expect(createBtn.getAttribute('aria-label')).toBe('Ad Hoc agent — starting on ws-proof');

    // First attempt fails -> clears pending node state so second attempt without a node falls back cleanly.
    await vi.waitFor(() => expect(resolveNextPoll).not.toBeNull());
    resolveNextPoll!(
      jsonResponse({
        agents: [
          {
            agentId: 'adhoc-node-1',
            workspaceRowId: 101,
            runState: 'FAILED',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phaseDetail: 'node crashed',
          },
        ],
      }),
    );
    resolveNextPoll = null;

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(createBtn.disabled).toBe(false);
    });

    createBtn.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(createBtn.querySelector('.qits-agent-detail')?.textContent?.trim()).toBe(
        'Starting on cluster node…',
      );
    });
    expect(createBtn.textContent).not.toContain('ws-proof');
  });

  it('supports All agents submenu via hover (with leave delay) and keyboard ArrowRight / ArrowLeft / Escape', async () => {
    mount({ pageHref: 'https://qits.example.org/' });
    await openPopover();

    const group = rootEl().querySelector<HTMLElement>('.qits-all-agents-group')!;
    const trigger = rootEl().querySelector<HTMLButtonElement>('button.qits-all-agents-trigger')!;

    // Hover opens submenu on desktop, mouseleave closes after short delay.
    group.dispatchEvent(new MouseEvent('mouseenter'));
    fixture!.detectChanges();
    expect(rootEl().querySelector('#qits-all-agents-submenu')).not.toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    group.dispatchEvent(new MouseEvent('mouseleave'));
    fixture!.detectChanges();
    // Still open immediately (diagonal movement delay), then closes.
    expect(rootEl().querySelector('#qits-all-agents-submenu')).not.toBeNull();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('#qits-all-agents-submenu')).toBeNull();
    });

    // ArrowRight opens submenu and moves focus into submenu; ArrowLeft closes and returns focus.
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture!.detectChanges();
    expect(rootEl().querySelector('#qits-all-agents-submenu')).not.toBeNull();

    const submenu = rootEl().querySelector<HTMLElement>('#qits-all-agents-submenu')!;
    submenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    fixture!.detectChanges();
    expect(rootEl().querySelector('#qits-all-agents-submenu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('surfaces inline error alerts on Delivery Desk / Refiner / Ad Hoc start failures, re-enables buttons, and stops polling on close', async () => {
    fetchHandler = async (url) => {
      if (url.endsWith('/desk/start')) {
        return jsonResponse({ message: 'Desk agent start refused' }, 409);
      }
      if (url.endsWith('/refiner/start')) {
        return jsonResponse({ message: 'Desk workspace quota exceeded' }, 409);
      }
      if (url.endsWith('/workspaces/api/adhoc/agents')) {
        return jsonResponse({ message: 'No placement nodes online' }, 503);
      }
      return jsonResponse({ agents: [] });
    };

    mount({ pageHref: 'https://qits.example.org/', pollIntervalMs: 15 });
    await openPopover();

    const deskBtn = rootEl().querySelector<HTMLButtonElement>(
      'button.qits-agent-item-delivery-desk',
    )!;
    deskBtn.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-action-error')?.textContent).toContain(
        'Desk agent start refused',
      );
    });
    expect(deskBtn.disabled).toBe(false);
    expect(deskBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();

    const refinerBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agent-item-refiner')!;
    refinerBtn.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-action-error')?.textContent).toContain(
        'Desk workspace quota exceeded',
      );
    });
    expect(refinerBtn.disabled).toBe(false);
    expect(refinerBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();

    const createBtn = rootEl().querySelector<HTMLButtonElement>(
      'button.qits-agent-item-adhoc-create',
    )!;
    createBtn.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-action-error')?.textContent).toContain(
        'No placement nodes online',
      );
    });
    expect(createBtn.disabled).toBe(false);
    expect(createBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();

    // Verify startRefusal during Delivery Desk polling surfaces inline error and re-enables button.
    fetchHandler = async (url) => {
      if (url.endsWith('/desk/start')) {
        return jsonResponse({ name: 'desk' });
      }
      return jsonResponse({
        agents: [
          {
            agentId: 'desk-refused',
            workspaceRowId: 98,
            runState: 'STOPPED',
            kind: 'PROJECT',
            name: 'desk',
            surface: 'project.work',
            harness: 'AGY',
            startRefusal: 'Host memory exhausted',
          },
        ],
      });
    };

    deskBtn.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-action-error')?.textContent).toContain(
        'Host memory exhausted',
      );
    });
    expect(deskBtn.disabled).toBe(false);
    expect(deskBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();

    // Now start polling for a starting Delivery Desk, then close the popover and verify polling stops.
    fetchHandler = async (url) => {
      if (url.endsWith('/desk/start')) {
        return jsonResponse({ name: 'desk' });
      }
      return jsonResponse({
        agents: [
          {
            agentId: 'desk-slow',
            workspaceRowId: 99,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'desk',
            surface: 'project.work',
            harness: 'AGY',
            phase: 'PROVISIONING',
          },
        ],
      });
    };

    deskBtn.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(deskBtn.textContent).toContain('Starting…');
    });

    // Close popover — polling timer must be cleared immediately.
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-close')!.click();
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();

    const callsAtClose = fetchCalls.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(fetchCalls.length).toBe(callsAtClose);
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

    // Pending loading shell carries data-qits-pickable (not data-qits-pick-overlay) and Loading status.
    const shell = rootEl().querySelector<HTMLElement>('.qits-agents-popover')!;
    expect(shell).not.toBeNull();
    expect(shell.hasAttribute('data-qits-pickable')).toBe(true);
    expect(shell.hasAttribute('data-qits-pick-overlay')).toBe(false);
    expect(shell.querySelector('.qits-agents-status')?.textContent).toContain('Loading agents');

    // Reject popover chunk -> retryable error UI.
    rejectPopover(new Error('Chunk load failed'));
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-error')?.textContent).toContain(
        'Chunk load failed',
      );
    });

    // Retry succeeds and loads the real popover + top-level Refiner + All agents submenu.
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-retry')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('button.qits-agent-item-refiner')).not.toBeNull();
    });
    expect(popoverLoader).toHaveBeenCalledTimes(2);
    expect(runtimeLoader).toHaveBeenCalledTimes(1);
  });

  it('shows retryable error state when active agents fetch fails and shows Ad Hoc + Delivery Desk + Refiner even when empty', async () => {
    fetchHandler = async () => new Response('boom', { status: 503 });
    mount({});
    const bearerFetch = TestBed.inject(QitsBearerFetch);
    expect(bearerFetch).toBeDefined();

    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-error')?.textContent).toContain('HTTP 503');
    });

    fetchHandler = async () => jsonResponse({ agents: [] });
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-retry')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('button.qits-agent-item-adhoc-create')).not.toBeNull();
      expect(rootEl().querySelector('button.qits-agent-item-delivery-desk')).not.toBeNull();
      expect(rootEl().querySelector('button.qits-agent-item-refiner')).not.toBeNull();
    });
    const primaryButtons = Array.from(
      rootEl().querySelectorAll<HTMLButtonElement>(
        '.qits-agents-primary-list button.qits-agent-item',
      ),
    );
    expect(primaryButtons.map((btn) => btn.className)).toEqual([
      expect.stringContaining('qits-agent-item-adhoc-create'),
      expect.stringContaining('qits-agent-item-delivery-desk'),
      expect.stringContaining('qits-agent-item-refiner'),
    ]);
    expect(rootEl().querySelector('.qits-all-agents-count')?.textContent?.trim()).toBe('0');

    // Opening All agents submenu when empty renders clean empty state.
    rootEl().querySelector<HTMLButtonElement>('button.qits-all-agents-trigger')!.click();
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-agents-empty')?.textContent?.trim()).toBe(
      'No active running agents',
    );
  });

  it('delegates dock Voice Live start, mute, and stop to the Android WebView bridge without loading browser audio runtime', async () => {
    const sent: string[] = [];
    const listeners = new Set<(event: { readonly data?: unknown }) => void>();
    const nativePort: QitsNativeVoiceBridgePort = {
      postMessage(message: string) {
        sent.push(message);
      },
      addEventListener(_type, listener) {
        listeners.add(listener);
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener);
      },
    };
    const emitNative = (payload: Record<string, unknown>) => {
      const data = JSON.stringify(payload);
      for (const listener of [...listeners]) {
        listener({ data });
      }
    };

    const win = window as unknown as Record<string, unknown>;
    win[NATIVE_VOICE_BRIDGE_WINDOW_KEY] = nativePort;
    const runtimeLoader = vi.fn(() => import('./voice/voice-runtime'));
    setVoiceRuntimeLoaderForTesting(runtimeLoader);

    try {
      mount({ pageHref: 'https://qits.example.org/' });
      await openPopover();

      // Popover opens without ever loading the lazy browser audio runtime chunk.
      expect(runtimeLoader).not.toHaveBeenCalled();

      rootEl().querySelector<HTMLButtonElement>('button.qits-all-agents-trigger')!.click();
      fixture!.detectChanges();

      const agentRows = rootEl().querySelectorAll<HTMLElement>('div.qits-all-agent-item');
      expect(agentRows).toHaveLength(2);
      agentRows[1].querySelector<HTMLButtonElement>('button.qits-agent-mic-btn')!.click();
      fixture!.detectChanges();

      expect(runtimeLoader).not.toHaveBeenCalled();
      expect(engines).toHaveLength(0);
      expect(audioSockets).toHaveLength(0);
      expect(sent.map((raw) => JSON.parse(raw))).toEqual([
        { type: 'sync' },
        {
          type: 'start',
          agentId: 'claude-1',
          agentLabel: 'qits-6140',
          harness: 'CLAUDE',
        },
      ]);

      // Native transitions to Live -> active banner & mute/stop controls render.
      emitNative({
        type: 'state',
        state: 'live',
        agentId: 'claude-1',
        agentLabel: 'qits-6140',
        harness: 'CLAUDE',
        muted: false,
        error: null,
        hint: null,
      });
      fixture!.detectChanges();

      expect(rootEl().querySelector('.qits-agents-active-name')?.textContent?.trim()).toBe(
        'qits-6140',
      );
      rootEl().querySelector<HTMLButtonElement>('button.qits-agents-mute')!.click();
      expect(JSON.parse(sent.at(-1)!)).toEqual({ type: 'toggleMute' });

      emitNative({
        type: 'state',
        state: 'live',
        agentId: 'claude-1',
        agentLabel: 'qits-6140',
        harness: 'CLAUDE',
        muted: true,
        error: null,
        hint: null,
      });
      fixture!.detectChanges();
      expect(rootEl().querySelector('button.qits-agents-mute')?.textContent?.trim()).toBe('Unmute');

      rootEl().querySelector<HTMLButtonElement>('button.qits-agents-stop')!.click();
      fixture!.detectChanges();
      expect(JSON.parse(sent.at(-1)!)).toEqual({ type: 'stop', sendStopCommand: true });
      expect(rootEl().querySelector('.qits-agents-active')).toBeNull();
    } finally {
      delete win[NATIVE_VOICE_BRIDGE_WINDOW_KEY];
    }
  });

  it('renders yellow Unsupported for running non-voice agents, keeps gray Offline for stopped/away agents, and never shows Starting once RUNNING (qits-6195)', async () => {
    fetchHandler = async () =>
      jsonResponse({
        agents: [
          {
            agentId: 'adhoc-codex-live',
            workspaceRowId: 21,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'CODEX',
            phase: 'STARTING',
            host: 'ws-proof',
            projectSlug: 'qits',
            displayName: 'Codex AdHoc',
          },
          {
            agentId: 'adhoc-agy-live',
            workspaceRowId: 22,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'STARTING',
            host: 'ws-proof',
            projectSlug: 'qits',
            displayName: 'Agy AdHoc',
          },
          {
            agentId: 'adhoc-stopped',
            workspaceRowId: 23,
            runState: 'STOPPED',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'CODEX',
            displayName: 'Stopped AdHoc',
          },
          {
            agentId: 'adhoc-away',
            workspaceRowId: 24,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'PROVISIONING',
            phaseDetail: 'node away: workstation',
            displayName: 'Away AdHoc',
          },
          {
            agentId: 'desk-codex',
            workspaceRowId: 24,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'desk',
            surface: 'project.work',
            harness: 'CODEX',
            phase: 'STARTING',
            projectSlug: 'qits',
            activity: 'IDLE',
          },
          {
            agentId: 'refiner-codex',
            workspaceRowId: 25,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'refiner',
            surface: 'project.refiner',
            harness: 'CODEX',
            phase: 'STARTING',
            projectSlug: 'qits',
            activity: 'IDLE',
          },
        ],
      });

    mount({ pageHref: 'https://qits.example.org/' });
    await openPopover();

    // Available AGY Ad Hoc (even with phase === 'STARTING' while RUNNING) shows green + terminal & mic buttons, never Starting.
    const availableRow = rootEl().querySelector<HTMLElement>(
      'div.qits-agent-item-adhoc:not(.qits-agent-item-unsupported):not(.qits-agent-item-offline)',
    )!;
    expect(availableRow).not.toBeNull();
    expect(
      availableRow.querySelector('.qits-status-bubble-green[data-status="green"]'),
    ).not.toBeNull();
    expect(availableRow.textContent).toContain('Agy AdHoc');
    expect(availableRow.textContent).not.toContain('Starting');
    expect(availableRow.querySelector('button.qits-agent-terminal-btn')).not.toBeNull();
    expect(availableRow.querySelector('button.qits-agent-mic-btn')).not.toBeNull();

    // Running non-voice CODEX Ad Hoc shows yellow bubble + enabled terminal button + mic-slot spacer, never Offline/Starting.
    const unsupportedAdhoc = rootEl().querySelector<HTMLElement>(
      'div.qits-agent-item-adhoc.qits-agent-item-unsupported',
    )!;
    expect(unsupportedAdhoc).not.toBeNull();
    expect(
      unsupportedAdhoc.querySelector('.qits-status-bubble-yellow[data-status="yellow"]'),
    ).not.toBeNull();
    expect(unsupportedAdhoc.textContent).toContain('Codex AdHoc');
    expect(unsupportedAdhoc.textContent).not.toContain('Offline');
    expect(unsupportedAdhoc.textContent).not.toContain('Starting');
    expect(
      unsupportedAdhoc
        .querySelector<HTMLButtonElement>('button.qits-agent-terminal-btn')
        ?.getAttribute('aria-label'),
    ).toBe('Open terminal for Codex AdHoc');
    expect(unsupportedAdhoc.querySelector('button.qits-agent-mic-btn')).toBeNull();
    expect(
      unsupportedAdhoc.querySelector('.qits-agent-icon-spacer[aria-hidden="true"]'),
    ).not.toBeNull();

    // Stopped and node-away Ad Hoc agents keep gray bubble + Offline with no action buttons.
    const offlineRows = rootEl().querySelectorAll<HTMLElement>(
      'div.qits-agent-item-adhoc.qits-agent-item-offline',
    );
    expect(offlineRows).toHaveLength(2);
    for (const row of offlineRows) {
      expect(row.querySelector('.qits-status-bubble-gray[data-status="gray"]')).not.toBeNull();
      expect(row.textContent).toContain('Offline');
      expect(row.querySelector('button')).toBeNull();
    }

    // Running CODEX Delivery Desk shows yellow bubble + enabled terminal button + spacer, never Starting or Start.
    const deskRow = rootEl().querySelector<HTMLElement>('div.qits-agent-item-delivery-desk')!;
    expect(deskRow).not.toBeNull();
    expect(deskRow.classList.contains('qits-agent-item-unsupported')).toBe(true);
    expect(
      deskRow.querySelector('.qits-status-bubble-yellow[data-status="yellow"]'),
    ).not.toBeNull();
    expect(
      deskRow
        .querySelector<HTMLButtonElement>('button.qits-agent-terminal-btn')
        ?.getAttribute('aria-label'),
    ).toBe('Open terminal for Delivery Desk');
    expect(deskRow.querySelector('button.qits-agent-mic-btn')).toBeNull();
    expect(deskRow.querySelector('.qits-agent-icon-spacer[aria-hidden="true"]')).not.toBeNull();
    expect(deskRow.textContent).not.toContain('Starting');
    expect(deskRow.textContent).not.toContain('Start');

    // Running CODEX Refiner shows yellow bubble + enabled terminal button + spacer, never Starting or Start.
    const refinerRow = rootEl().querySelector<HTMLElement>('div.qits-agent-item-refiner')!;
    expect(refinerRow).not.toBeNull();
    expect(refinerRow.classList.contains('qits-agent-item-unsupported')).toBe(true);
    expect(
      refinerRow.querySelector('.qits-status-bubble-yellow[data-status="yellow"]'),
    ).not.toBeNull();
    expect(
      refinerRow
        .querySelector<HTMLButtonElement>('button.qits-agent-terminal-btn')
        ?.getAttribute('aria-label'),
    ).toBe('Open terminal for Refiner');
    expect(refinerRow.querySelector('button.qits-agent-mic-btn')).toBeNull();
    expect(refinerRow.querySelector('.qits-agent-icon-spacer[aria-hidden="true"]')).not.toBeNull();
    expect(refinerRow.textContent).not.toContain('Starting');
    expect(refinerRow.textContent).not.toContain('Start');

    // Clicking the body of unsupported rows triggers neither Voice Live nor Delivery Desk / Refiner start.
    unsupportedAdhoc.querySelector<HTMLElement>('.qits-agent-title')!.click();
    deskRow.querySelector<HTMLElement>('.qits-agent-title')!.click();
    refinerRow.querySelector<HTMLElement>('.qits-agent-title')!.click();
    fixture!.detectChanges();
    expect(audioSockets).toHaveLength(0);
    expect(fetchCalls.filter((c) => c.url.includes('/desk/start'))).toHaveLength(0);
    expect(fetchCalls.filter((c) => c.url.includes('/refiner/start'))).toHaveLength(0);
  });

  it('clears Starting state and switches to yellow Unsupported when a started Delivery Desk or Refiner comes up running on an unsupported harness (qits-6195)', async () => {
    let pollCount = 0;
    fetchHandler = async (url) => {
      if (url.endsWith('/projects/api/work/queue')) {
        return jsonResponse({ settings: { harnesses: [] }, quotas: [] });
      }
      if (url.endsWith('/projects/api/projects/qits/agents/desk/start')) {
        return jsonResponse({ name: 'desk' });
      }
      if (url.endsWith('/projects/api/projects/qits/agents/refiner/start')) {
        return jsonResponse({ name: 'refiner' });
      }
      pollCount++;
      if (pollCount === 1) {
        return jsonResponse({ agents: [] });
      }
      if (pollCount === 2) {
        return jsonResponse({
          agents: [
            {
              agentId: 'desk-codex-start',
              workspaceRowId: 43,
              runState: 'RUNNING',
              kind: 'PROJECT',
              name: 'desk',
              surface: 'project.work',
              harness: 'CODEX',
              phase: 'PROVISIONING',
              projectSlug: 'qits',
            },
            {
              agentId: 'refiner-codex-start',
              workspaceRowId: 44,
              runState: 'RUNNING',
              kind: 'PROJECT',
              name: 'refiner',
              harness: 'CODEX',
              phase: 'PROVISIONING',
              projectSlug: 'qits',
            },
          ],
        });
      }
      return jsonResponse({
        agents: [
          {
            agentId: 'desk-codex-start',
            workspaceRowId: 43,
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
            agentId: 'refiner-codex-start',
            workspaceRowId: 44,
            runState: 'RUNNING',
            kind: 'PROJECT',
            name: 'refiner',
            harness: 'CODEX',
            phase: 'READY',
            projectSlug: 'qits',
            activity: 'IDLE',
          },
        ],
      });
    };

    mount({ pageHref: 'https://qits.example.org/', pollIntervalMs: 15 });
    await openPopover();

    const deskBtn = rootEl().querySelector<HTMLButtonElement>(
      'button.qits-agent-item-delivery-desk',
    )!;
    const refinerBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agent-item-refiner')!;
    expect(deskBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();
    expect(refinerBtn.querySelector('.qits-status-bubble-red')).not.toBeNull();

    deskBtn.click();
    refinerBtn.click();
    fixture!.detectChanges();
    expect(deskBtn.textContent).toContain('Starting…');
    expect(deskBtn.querySelector('.qits-status-bubble-starting')).not.toBeNull();
    expect(refinerBtn.textContent).toContain('Starting…');
    expect(refinerBtn.querySelector('.qits-status-bubble-starting')).not.toBeNull();

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(
        rootEl().querySelector(
          'div.qits-agent-item-delivery-desk .qits-status-bubble-yellow[data-status="yellow"]',
        ),
      ).not.toBeNull();
      expect(
        rootEl().querySelector(
          'div.qits-agent-item-refiner .qits-status-bubble-yellow[data-status="yellow"]',
        ),
      ).not.toBeNull();
    });
    const unsupportedDesk = rootEl().querySelector<HTMLElement>(
      'div.qits-agent-item-delivery-desk',
    )!;
    const unsupportedRefiner = rootEl().querySelector<HTMLElement>('div.qits-agent-item-refiner')!;
    expect(unsupportedDesk.querySelector('button.qits-agent-terminal-btn')).not.toBeNull();
    expect(unsupportedDesk.querySelector('button.qits-agent-mic-btn')).toBeNull();
    expect(unsupportedDesk.textContent).not.toContain('Starting');
    expect(unsupportedRefiner.querySelector('button.qits-agent-terminal-btn')).not.toBeNull();
    expect(unsupportedRefiner.querySelector('button.qits-agent-mic-btn')).toBeNull();
    expect(unsupportedRefiner.textContent).not.toContain('Starting');
  });

  it('lazy-loads the full-screen terminal dialog strictly on first terminal icon click, handles chunk retry, forwards renewals/OSC/paste, ignores Escape, and keeps Voice Live running (qits-6201)', async () => {
    let rejectFirstLoad!: (err: Error) => void;
    const terminalLoader = vi
      .fn<() => Promise<typeof import('./voice/agent-terminal-dialog.component')>>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirstLoad = reject;
          }),
      )
      .mockImplementationOnce(() => import('./voice/agent-terminal-dialog.component'));
    setAgentTerminalDialogLoaderForTesting(terminalLoader);

    fetchHandler = async (url, init) => {
      if (url.endsWith('/workspaces/agent/codex-adhoc/images')) {
        expect(init.method).toBe('POST');
        expect(new Headers(init.headers).get('content-type')).toBe('image/png');
        return jsonResponse({ path: '/tmp/pasted-1.png' });
      }
      return jsonResponse({
        agents: [
          {
            agentId: 'agy-adhoc',
            workspaceRowId: 10,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'AGY',
            phase: 'READY',
            sessionName: 'Alpha AdHoc',
            projectSlug: 'qits',
          },
          {
            agentId: 'codex-adhoc',
            workspaceRowId: 11,
            runState: 'RUNNING',
            kind: 'ADHOC',
            adhoc: true,
            harness: 'CODEX',
            phase: 'READY',
            sessionName: 'Codex AdHoc',
            projectSlug: 'qits',
          },
        ],
      });
    };

    mount({ pageHref: 'https://qits.example.org/' });
    expect(terminalLoader).not.toHaveBeenCalled();

    await openPopover();
    // Opening the popover never loads the terminal dialog chunk.
    expect(terminalLoader).not.toHaveBeenCalled();

    // Start Voice Live on Alpha AdHoc via mic button: still zero terminal dialog loads.
    const alphaRow = rootEl().querySelector<HTMLElement>('[data-agent-id="agy-adhoc"]')!;
    alphaRow.querySelector<HTMLButtonElement>('button.qits-agent-mic-btn')!.click();
    await vi.waitFor(() => expect(audioSockets).toHaveLength(1));
    audioSockets[0].open();
    fixture!.detectChanges();
    const voice = TestBed.inject(QitsAgentVoiceService);
    expect(voice.live()).toBe(true);
    expect(terminalLoader).not.toHaveBeenCalled();

    // Click terminal icon on voice-unsupported Codex AdHoc: closes popover, opens loading shell, loads chunk once.
    const codexRow = rootEl().querySelector<HTMLElement>('[data-agent-id="codex-adhoc"]')!;
    codexRow.querySelector<HTMLButtonElement>('button.qits-agent-terminal-btn')!.click();
    fixture!.detectChanges();

    expect(terminalLoader).toHaveBeenCalledTimes(1);
    expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();
    expect(rootEl().querySelector('.qits-terminal-dialog-shell')).not.toBeNull();
    expect(voice.live()).toBe(true);

    // Escape on loading shell never closes it.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    fixture!.detectChanges();
    expect(rootEl().querySelector('.qits-terminal-dialog-shell')).not.toBeNull();

    // Chunk load fails -> retryable error -> Retry succeeds.
    rejectFirstLoad(new Error('Terminal chunk failed'));
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-terminal-shell-error')?.textContent).toContain(
        'Terminal chunk failed',
      );
    });
    rootEl().querySelector<HTMLButtonElement>('button.qits-terminal-shell-retry')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelector('qits-agent-terminal-dialog')).not.toBeNull();
    });
    expect(terminalLoader).toHaveBeenCalledTimes(2);

    // Terminal dialog opened a /tui socket for codex-adhoc and preserves active Voice Live call.
    const tuiSocket = terminalSockets.find((s) =>
      s.url.endsWith('/workspaces/agent/codex-adhoc/tui'),
    )!;
    expect(tuiSocket).toBeDefined();
    tuiSocket.open();
    tuiSocket.deliver('hello codex');
    fixture!.detectChanges();
    expect(rootEl().querySelector('qits-terminal-screen pre')?.textContent).toContain(
      'hello codex',
    );
    expect(voice.live()).toBe(true);
    expect(audioSockets[0].closed).toBe(false);

    // Token renewal forwards refreshed token frame over TUI socket.
    currentAccessToken = 'tok-renewed';
    tokenRenewals.update((n) => n + 1);
    fixture!.detectChanges();
    await vi.waitFor(() => {
      expect(tuiSocket.sent).toContain(JSON.stringify({ type: 'token', token: 'tok-renewed' }));
    });

    // Image paste uploads via QitsBearerFetch and writes bracketed paste path to TUI socket.
    const group = rootEl().querySelector<HTMLElement>('qits-terminal-screen [role="group"]')!;
    const png = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' });
    const pasteEvent = new Event('paste', { cancelable: true, bubbles: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', { value: { files: [png], items: [] } });
    group.dispatchEvent(pasteEvent);
    await vi.waitFor(() => {
      expect(tuiSocket.sent).toContain(
        JSON.stringify({ type: 'data', data: '\x1b[200~/tmp/pasted-1.png\x1b[201~' }),
      );
    });

    // Escape pressed while terminal dialog is open never closes the dialog and never bubbles to document.
    const hostEscapeCalls: string[] = [];
    const onHostEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hostEscapeCalls.push(e.key);
    };
    document.addEventListener('keydown', onHostEscape);
    try {
      const dialogEl = rootEl().querySelector<HTMLElement>('.qits-terminal-dialog')!;
      dialogEl.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      fixture!.detectChanges();
      expect(rootEl().querySelector('qits-agent-terminal-dialog')).not.toBeNull();
      expect(hostEscapeCalls).toEqual([]);
    } finally {
      document.removeEventListener('keydown', onHostEscape);
    }

    // Close terminal via X button: detaches TUI socket, closes dialog, Voice Live call survives!
    rootEl().querySelector<HTMLButtonElement>('button.qits-terminal-close')!.click();
    fixture!.detectChanges();
    expect(rootEl().querySelector('qits-agent-terminal-dialog')).toBeNull();
    expect(tuiSocket.closed).toBe(true);
    expect(voice.live()).toBe(true);
    expect(audioSockets[0].closed).toBe(false);
    expect(engines[0].disposed).toBe(false);

    // Reopening terminal uses cached chunk (no extra loader call).
    await openPopover();
    rootEl()
      .querySelector<HTMLButtonElement>(
        '[data-agent-id="agy-adhoc"] button.qits-agent-terminal-btn',
      )!
      .click();
    fixture!.detectChanges();
    expect(terminalLoader).toHaveBeenCalledTimes(2);
    expect(rootEl().querySelector('qits-agent-terminal-dialog')).not.toBeNull();
  });

  it('keeps Agents popover open on picker/camera start, picks agent & hover submenu rows without starting voice/agent, and protects submenu while capturing (qits-6202)', async () => {
    const originalDecode = HTMLImageElement.prototype.decode;
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    const originalToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    let decodeHold: () => void = () => undefined;
    let holdNextDecode = false;

    HTMLImageElement.prototype.decode = vi.fn(() => {
      if (holdNextDecode) {
        holdNextDecode = false;
        return new Promise<void>((resolve) => {
          decodeHold = resolve;
        });
      }
      return Promise.resolve();
    });
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      scale: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      fillStyle: '',
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = vi
      .fn()
      .mockReturnValue('data:image/png;base64,iVBORw0KGgo=');
    URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-agents-preview');
    URL.revokeObjectURL = vi.fn();

    const sentRequests: QitsElementShareRequest[] = [];
    const elementShare: QitsElementShareHandler = {
      listTargets: async () => [{ id: 'agy-1', label: 'Alpha Session' }],
      preferredTargetId: () => 'agy-1',
      send: async (req) => {
        sentRequests.push(req);
        return { summary: 'Sent to Alpha Session' };
      },
    };

    try {
      mount({ pageHref: 'https://qits.example.org/', elementShare });
      await openPopover();

      const popover = rootEl().querySelector<HTMLElement>('.qits-agents-popover')!;
      expect(popover.hasAttribute('data-qits-pickable')).toBe(true);
      expect(popover.hasAttribute('data-qits-pick-overlay')).toBe(false);

      // Start element picker while Agents popover is open -> popover stays open.
      const shareBtn = rootEl().querySelector<HTMLButtonElement>(
        'button.qits-element-share-button',
      )!;
      shareBtn.click();
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();
      expect(shareBtn.classList.contains('qits-capture-picking')).toBe(true);

      // Dock buttons and picker hint cannot be picked.
      const agentsBtn = rootEl().querySelector<HTMLButtonElement>('button.qits-agents-button')!;
      agentsBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      fixture!.detectChanges();
      expect(shareBtn.classList.contains('qits-capture-picking')).toBe(true);

      // Pick the stopped Delivery Desk row: resolves without starting Delivery Desk or voice.
      const deskRow = rootEl().querySelector<HTMLButtonElement>(
        'button.qits-agent-item-delivery-desk',
      )!;
      deskRow.getBoundingClientRect = () =>
        ({
          left: 16,
          top: 100,
          right: 296,
          bottom: 140,
          width: 280,
          height: 40,
          x: 16,
          y: 100,
          toJSON: () => ({}),
        }) as DOMRect;
      deskRow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

      await vi.waitFor(() => {
        fixture!.detectChanges();
        expect(rootEl().querySelector('[role="dialog"]')).not.toBeNull();
      });
      expect(audioSockets).toHaveLength(0);
      expect(engines).toHaveLength(0);
      expect(fetchCalls.filter((c) => c.url.includes('/desk/start'))).toHaveLength(0);
      expect(fetchCalls.filter((c) => c.url.includes('/adhoc/agents'))).toHaveLength(0);

      // Cancel preview dialog -> Agents popover is still open.
      rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-cancel')!.click();
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();

      // Start picker again, hover-open "All agents" submenu while picking, and pick an entry
      // while async capture is in flight so isCapturing prevents mouseleave from dismissing it.
      holdNextDecode = true;
      shareBtn.click();
      fixture!.detectChanges();

      const allAgentsGroup = rootEl().querySelector<HTMLElement>('.qits-all-agents-group')!;
      allAgentsGroup.dispatchEvent(new MouseEvent('mouseenter'));
      fixture!.detectChanges();
      const submenu = rootEl().querySelector<HTMLElement>('#qits-all-agents-submenu')!;
      expect(submenu).not.toBeNull();
      expect(submenu.hasAttribute('data-qits-pick-overlay')).toBe(false);

      const submenuMicBtn = submenu.querySelector<HTMLButtonElement>(
        'div.qits-all-agent-item button.qits-agent-mic-btn',
      )!;
      submenuMicBtn.getBoundingClientRect = () =>
        ({
          left: 560,
          top: 126,
          right: 588,
          bottom: 154,
          width: 28,
          height: 28,
          x: 560,
          y: 126,
          toJSON: () => ({}),
        }) as DOMRect;
      submenuMicBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

      await vi.waitFor(() => {
        fixture!.detectChanges();
        expect(shareBtn.classList.contains('qits-capture-busy')).toBe(true);
      });
      // Mouse leaves the submenu while capture is in flight -> isCapturing keeps submenu open.
      allAgentsGroup.dispatchEvent(new MouseEvent('mouseleave'));
      await new Promise((resolve) => setTimeout(resolve, 220));
      fixture!.detectChanges();
      expect(rootEl().querySelector('#qits-all-agents-submenu')).not.toBeNull();
      expect(audioSockets).toHaveLength(0);
      expect(engines).toHaveLength(0);
      expect(rootEl().querySelector('.qits-terminal-dialog')).toBeNull();

      decodeHold();
      await vi.waitFor(() => {
        fixture!.detectChanges();
        expect(rootEl().querySelector('[role="dialog"]')).not.toBeNull();
      });
      rootEl().querySelector<HTMLButtonElement>('button.qits-element-share-cancel')!.click();
      fixture!.detectChanges();
      expect(sentRequests).toHaveLength(0);

      // Camera capture also keeps the Agents popover open while picking, and Escape ends only the picker.
      const cameraBtn = rootEl().querySelector<HTMLButtonElement>(
        'button.qits-capture-button:not(.qits-element-share-button)',
      )!;
      cameraBtn.click();
      fixture!.detectChanges();
      expect(cameraBtn.classList.contains('qits-capture-picking')).toBe(true);
      expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      await vi.waitFor(() => {
        fixture!.detectChanges();
        expect(cameraBtn.classList.contains('qits-capture-picking')).toBe(false);
      });
      expect(rootEl().querySelector('.qits-agents-popover')).not.toBeNull();

      // Without a running picker, clicking outside still closes the Agents popover.
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
      fixture!.detectChanges();
      expect(rootEl().querySelector('.qits-agents-popover')).toBeNull();
    } finally {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      if (originalDecode) {
        HTMLImageElement.prototype.decode = originalDecode;
      } else {
        delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
      }
      HTMLCanvasElement.prototype.getContext = originalGetContext;
      HTMLCanvasElement.prototype.toDataURL = originalToDataURL;
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });

  it('renders segmented harness quota left in the popover header, excludes counts: false, handles passed resetsAt and Not known, and refreshes on header Refresh (qits-6199)', async () => {
    let queueReads = 0;
    const futureFiveHour = '2099-06-15T15:30:45Z';
    const futureWeekly = '2099-06-20T00:00:00Z';
    const passedReset = '2020-01-01T08:15:00Z';

    fetchHandler = async (url) => {
      if (url.endsWith('/projects/api/work/queue')) {
        queueReads++;
        if (queueReads === 1) {
          return jsonResponse({
            settings: { harnesses: ['AGY', 'CLAUDE', 'CODEX'] },
            quotas: [
              {
                harness: 'AGY',
                group: '3p',
                counts: false,
                window: 'FIVE_HOUR',
                usedPercent: 99,
                resetsAt: futureFiveHour,
              },
              {
                harness: 'AGY',
                group: 'gemini',
                counts: true,
                window: 'WEEKLY',
                usedPercent: 7.16,
                resetsAt: futureWeekly,
              },
              {
                harness: 'AGY',
                group: 'gemini',
                counts: true,
                window: 'FIVE_HOUR',
                usedPercent: 18.84,
                resetsAt: futureFiveHour,
              },
              {
                harness: 'CLAUDE',
                counts: true,
                window: 'WEEKLY',
                usedPercent: 97,
                resetsAt: futureWeekly,
                heldUntil: futureWeekly,
              },
              {
                harness: 'CODEX',
                group: 'unused',
                counts: false,
                window: 'FIVE_HOUR',
                usedPercent: 40,
                resetsAt: futureFiveHour,
              },
            ],
          });
        }
        return jsonResponse({
          settings: { harnesses: ['AGY', 'CLAUDE'] },
          quotas: [
            {
              harness: 'AGY',
              group: 'gemini',
              counts: true,
              window: 'FIVE_HOUR',
              usedPercent: 85,
              resetsAt: passedReset,
            },
          ],
        });
      }
      return jsonResponse({ agents: [] });
    };

    mount({ pageHref: 'https://qits.example.org/' });
    await openPopover();

    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelectorAll('.qits-agents-quota-harness')).toHaveLength(3);
    });

    const header = rootEl().querySelector<HTMLElement>('.qits-agents-popover-header')!;
    const cards = Array.from(header.querySelectorAll<HTMLElement>('.qits-agents-quota-harness'));
    expect(cards.map((c) => c.getAttribute('data-harness'))).toEqual(['AGY', 'CLAUDE', 'CODEX']);

    // Antigravity: 5h before Weekly, counts: false (99% used -> 1% left) excluded.
    const agyLimits = Array.from(
      cards[0].querySelectorAll<HTMLElement>('.qits-agents-quota-limit'),
    );
    expect(cards[0].querySelector('.qits-agents-quota-harness-name')?.textContent?.trim()).toBe(
      'Antigravity',
    );
    expect(agyLimits).toHaveLength(2);
    expect(agyLimits[0].textContent).toContain('5h');
    expect(agyLimits[0].textContent).toContain('82% left');
    expect(agyLimits[0].textContent).toContain('resets 2099-06-15 15:30 UTC');
    expect(agyLimits[0].classList.contains('qits-agents-quota-limit-low')).toBe(false);
    expect(agyLimits[1].textContent).toContain('Weekly');
    expect(agyLimits[1].textContent).toContain('93% left');
    expect(agyLimits[1].textContent).toContain('resets 2099-06-20 00:00 UTC');
    expect(cards[0].textContent).not.toContain('1% left');

    // Claude Code: only Weekly reported (never fabricates 5h), highlighted as low/held.
    const claudeLimits = Array.from(
      cards[1].querySelectorAll<HTMLElement>('.qits-agents-quota-limit'),
    );
    expect(cards[1].querySelector('.qits-agents-quota-harness-name')?.textContent?.trim()).toBe(
      'Claude Code',
    );
    expect(claudeLimits).toHaveLength(1);
    expect(claudeLimits[0].textContent).toContain('Weekly');
    expect(claudeLimits[0].textContent).toContain('3% left');
    expect(claudeLimits[0].textContent).toContain('resets 2099-06-20 00:00 UTC');
    expect(claudeLimits[0].classList.contains('qits-agents-quota-limit-low')).toBe(true);
    expect(cards[1].textContent).not.toContain('5h');

    // CODEX: only counts: false entry -> Not known, never a number.
    expect(cards[2].querySelector('.qits-agents-quota-harness-name')?.textContent?.trim()).toBe(
      'CODEX',
    );
    expect(cards[2].querySelectorAll('.qits-agents-quota-limit')).toHaveLength(0);
    expect(cards[2].querySelector('.qits-agents-quota-unknown')?.textContent?.trim()).toBe(
      'Not known',
    );
    expect(cards[2].textContent).not.toMatch(/\d+%/);

    // Header Refresh reloads both agents and work-queue quotas; passed resetsAt shows 100% left.
    rootEl().querySelector<HTMLButtonElement>('button.qits-agents-refresh')!.click();
    await vi.waitFor(() => {
      fixture!.detectChanges();
      expect(rootEl().querySelectorAll('.qits-agents-quota-harness')).toHaveLength(2);
    });
    expect(queueReads).toBe(2);

    const refreshedCards = Array.from(
      header.querySelectorAll<HTMLElement>('.qits-agents-quota-harness'),
    );
    expect(refreshedCards[0].textContent).toContain('5h');
    expect(refreshedCards[0].textContent).toContain('100% left');
    expect(refreshedCards[0].textContent).toContain('reset 2020-01-01 08:15 UTC');
    expect(refreshedCards[0].textContent).not.toContain('15% left');

    expect(refreshedCards[1].querySelector('.qits-agents-quota-unknown')?.textContent?.trim()).toBe(
      'Not known',
    );
    expect(refreshedCards[1].textContent).not.toMatch(/\d+%/);
  });

  it('fails silently when GET /projects/api/work/queue errors so the popover still opens and lists agents normally (qits-6199)', async () => {
    for (const failure of [
      async () => new Response('forbidden', { status: 403 }),
      async () => new Response('server error', { status: 500 }),
      async () => {
        throw new TypeError('Failed to fetch');
      },
      async () => new Response('not-json', { status: 200 }),
    ]) {
      fixture?.destroy();
      TestBed.resetTestingModule();
      fetchCalls = [];
      fetchHandler = async (url) => {
        if (url.endsWith('/projects/api/work/queue')) {
          return failure();
        }
        return jsonResponse({
          agents: [
            {
              agentId: 'desk-ok',
              workspaceRowId: 10,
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

      mount({ pageHref: 'https://qits.example.org/' });
      await openPopover();
      // Give the parallel queue request a microtask turn to settle.
      await new Promise((resolve) => setTimeout(resolve, 10));
      fixture!.detectChanges();

      expect(rootEl().querySelector('.qits-agents-error')).toBeNull();
      expect(rootEl().querySelector('.qits-agents-action-error')).toBeNull();
      expect(rootEl().querySelector('.qits-agents-quotas')).toBeNull();
      expect(
        rootEl().querySelector('div.qits-agent-item-delivery-desk .qits-status-bubble-green'),
      ).not.toBeNull();
    }
  });
});
