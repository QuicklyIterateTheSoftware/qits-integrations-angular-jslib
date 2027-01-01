import { DOCUMENT, Injector, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BEARER_PROTOCOL,
  QITS_WEB_SOCKET,
  WEB_SOCKET_CLOSED,
  WEB_SOCKET_CONNECTING,
  WEB_SOCKET_OPEN,
  type WebSocketLike,
} from '../sign-in/bearer-web-socket';
import { provideQitsBearerSignIn } from '../sign-in/provide-qits-bearer-sign-in';
import { QitsTokens } from '../sign-in/qits-tokens';
import {
  BrowserAgentAudioEngine,
  QITS_AGENT_AUDIO_ENGINE_FACTORY,
  type AgentAudioEngine,
} from './agent-audio-engine';
import {
  AgentVoiceBridge,
  CLAUDE_NO_OPEN_HINT,
  isVoiceLiveHarness,
  MIC_CLASSIFICATION_DELAY_MS,
  NO_OPEN_HINT,
  NO_OPEN_HINT_DELAY_MS,
  SUPERSEDED_ERROR,
  voiceLiveCommands,
} from './agent-voice-bridge';
import {
  QitsAgentVoiceService,
  resetVoiceRuntimeLoaderForTesting,
  setVoiceRuntimeLoaderForTesting,
} from './agent-voice.service';
import {
  AUDIO_FRAME_DATA,
  AUDIO_FRAME_OPEN,
  decodeOuterFrame,
  encodeMicwireFrame,
  encodeOuterFrame,
  MICWIRE_FRAME_AUDIO,
  MICWIRE_FRAME_CLEAR,
} from './audio-bridge-protocol';
import {
  BearerBinaryWebSocket,
  createDefaultAudioSocketFactory,
  QITS_AUDIO_WEB_SOCKET,
  type AudioWebSocketLike,
} from './audio-socket';
import { MIC_CHUNK_BYTES, Pcm16kResampler } from './pcm-resampler';
import { sendAgentTerminalCommand } from './terminal-command';
import { filterVoiceLiveAgents } from './voice-agents';

const enc = new TextEncoder();
const dec = new TextDecoder();

class FakeAudioSocket implements AudioWebSocketLike {
  binaryType: BinaryType = 'blob';
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = WEB_SOCKET_CONNECTING;
  readonly sent: Uint8Array[] = [];
  closed = false;

  constructor(readonly url: string) {}

  send(data: BufferSource): void {
    const bytes =
      data instanceof ArrayBuffer
        ? new Uint8Array(data.slice(0))
        : new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    this.sent.push(bytes);
  }

  close(): void {
    this.closed = true;
    this.readyState = WEB_SOCKET_CLOSED;
  }

  open(): void {
    this.readyState = WEB_SOCKET_OPEN;
    this.onopen?.(new Event('open'));
  }

  deliver(frame: Uint8Array): void {
    const copy = new Uint8Array(frame.byteLength);
    copy.set(frame);
    this.onmessage?.(new MessageEvent('message', { data: copy.buffer }));
  }

  serverClose(code: number, reason = '', withError = false): void {
    this.readyState = WEB_SOCKET_CLOSED;
    if (withError) this.onerror?.(new Event('error'));
    this.onclose?.(new CloseEvent('close', { code, reason, wasClean: code === 1000 }));
  }
}

class FakeTerminalSocket implements WebSocketLike {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = WEB_SOCKET_CONNECTING;
  readonly sent: string[] = [];
  closed = false;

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
}

class FakeAudioEngine implements AgentAudioEngine {
  unlocked = false;
  disposed = false;
  muted = false;
  readonly muteCalls: boolean[] = [];
  clearCount = 0;
  readonly played: { readonly samples: Float32Array; readonly sampleRate: number }[] = [];
  onChunk: ((pcm: Uint8Array) => void) | null = null;

  unlock(): void {
    this.unlocked = true;
  }

  async startCapture(onChunk: (pcm16kS16Le: Uint8Array) => void): Promise<void> {
    this.onChunk = onChunk;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.muteCalls.push(muted);
  }

  playPcm(samples: Float32Array, sampleRate: number): void {
    this.played.push({ samples, sampleRate });
  }

  clearPlayback(): void {
    this.clearCount++;
  }

  dispose(): void {
    this.disposed = true;
  }
}

describe('Pcm16kResampler', () => {
  it('resamples 48 kHz mono float audio into 1,280-byte 16 kHz s16le chunks', () => {
    const resampler = new Pcm16kResampler(48_000);
    const input = new Float32Array(1920).fill(0.25); // 40 ms @ 48 kHz -> 640 samples @ 16 kHz
    const chunks = resampler.push(input);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].byteLength).toBe(MIC_CHUNK_BYTES);
  });
});

describe('sendAgentTerminalCommand', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens /workspaces/agent/<id>/terminal, sends only a data frame with no resize, and closes cleanly', async () => {
    const sockets: FakeTerminalSocket[] = [];
    const promise = sendAgentTerminalCommand({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent/42',
      command: '/voice live\r',
      openWebSocket: (url) => {
        const ws = new FakeTerminalSocket(url);
        sockets.push(ws);
        return ws;
      },
      closeDelayMs: 50,
    });

    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe(
      'wss://workspaces.qits.example.org/workspaces/agent/agent%2F42/terminal',
    );

    sockets[0].open();
    expect(sockets[0].sent).toEqual([JSON.stringify({ type: 'data', data: '/voice live\r' })]);
    expect(sockets[0].sent.some((frame) => frame.includes('"resize"'))).toBe(false);
    expect(sockets[0].closed).toBe(false);

    vi.advanceTimersByTime(50);
    expect(await promise).toBe(true);
    expect(sockets[0].closed).toBe(true);
  });

  it('closes and resolves false when the handshake times out', async () => {
    const sockets: FakeTerminalSocket[] = [];
    const promise = sendAgentTerminalCommand({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-1',
      command: '/voice stop\r',
      openWebSocket: (url) => {
        const ws = new FakeTerminalSocket(url);
        sockets.push(ws);
        return ws;
      },
      timeoutMs: 250,
    });

    vi.advanceTimersByTime(250);
    expect(await promise).toBe(false);
    expect(sockets[0].sent).toEqual([]);
    expect(sockets[0].closed).toBe(true);
  });
});

describe('AgentVoiceBridge mute/unmute and harness commands', () => {
  let sockets: FakeAudioSocket[];
  let engines: FakeAudioEngine[];
  let terminalSent: string[];
  let bridge: AgentVoiceBridge;

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    engines = [];
    terminalSent = [];
    bridge = new AgentVoiceBridge(
      (url) => {
        const ws = new FakeAudioSocket(url);
        sockets.push(ws);
        return ws;
      },
      () => {
        const engine = new FakeAudioEngine();
        engines.push(engine);
        return engine;
      },
    );
  });

  afterEach(() => {
    bridge.stop();
    vi.useRealTimers();
  });

  it('gates outgoing mic PCM and toggles engine.setMuted while keeping speaker playback active', async () => {
    const startPromise = bridge.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-1',
      harness: 'AGY',
      sendTerminalInput: (data) => terminalSent.push(data),
    });
    expect(engines[0].unlocked).toBe(true);
    await startPromise;

    const ws = sockets[0];
    const engine = engines[0];
    ws.open();
    expect(bridge.live()).toBe(true);
    expect(bridge.muted()).toBe(false);
    expect(terminalSent).toEqual(['/voice live\r']);

    // Open stream 1 (mic) and stream 2 (speaker).
    ws.deliver(encodeOuterFrame(AUDIO_FRAME_OPEN, 1));
    ws.deliver(encodeOuterFrame(AUDIO_FRAME_OPEN, 2));
    ws.deliver(
      encodeOuterFrame(AUDIO_FRAME_DATA, 2, enc.encode('JETSKI-AUDIO/1 speaker rate=24000\n')),
    );
    expect(dec.decode(decodeOuterFrame(ws.sent[0])!.payload)).toBe('JETSKI-AUDIO/1 OK\n');
    vi.advanceTimersByTime(MIC_CLASSIFICATION_DELAY_MS);

    // Unmuted mic chunk transmits.
    const chunk = new Uint8Array(1280).fill(0x11);
    engine.onChunk?.(chunk);
    expect(ws.sent).toHaveLength(2);

    // Mute: toggles engine track and drops mic frames, while speaker audio still plays.
    bridge.setMuted(true);
    expect(bridge.muted()).toBe(true);
    expect(engine.muteCalls).toEqual([true]);
    engine.onChunk?.(chunk);
    expect(ws.sent).toHaveLength(2);

    const pcm = new Uint8Array(4);
    new DataView(pcm.buffer).setInt16(0, 16384, true);
    new DataView(pcm.buffer).setInt16(2, -16384, true);
    ws.deliver(encodeOuterFrame(AUDIO_FRAME_DATA, 2, encodeMicwireFrame(MICWIRE_FRAME_AUDIO, pcm)));
    expect(engine.played).toHaveLength(1);
    ws.deliver(encodeOuterFrame(AUDIO_FRAME_DATA, 2, encodeMicwireFrame(MICWIRE_FRAME_CLEAR)));
    expect(engine.clearCount).toBe(1);

    // Unmute: mic transmission resumes.
    bridge.setMuted(false);
    expect(bridge.muted()).toBe(false);
    expect(engine.muteCalls).toEqual([true, false]);
    engine.onChunk?.(chunk);
    expect(ws.sent).toHaveLength(3);

    // Stop resets mute state and sends /voice stop\r.
    bridge.setMuted(true);
    bridge.stop({ sendStopCommand: true });
    expect(bridge.muted()).toBe(false);
    expect(bridge.state()).toBe('idle');
    expect(terminalSent).toEqual(['/voice live\r', '/voice stop\r']);
    expect(engine.disposed).toBe(true);
  });

  it('uses CLAUDE commands and hints and surfaces superseded errors', async () => {
    expect(isVoiceLiveHarness('AGY')).toBe(true);
    expect(isVoiceLiveHarness('CLAUDE')).toBe(true);
    expect(isVoiceLiveHarness('CODEX')).toBe(false);
    expect(voiceLiveCommands('AGY').noOpenHint).toBe(NO_OPEN_HINT);
    expect(voiceLiveCommands('CLAUDE')).toEqual({
      start: '/voice call\r',
      stop: '/voice hangup\r',
      noOpenHint: CLAUDE_NO_OPEN_HINT,
    });

    await bridge.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'claude-1',
      harness: 'CLAUDE',
      sendTerminalInput: (data) => terminalSent.push(data),
    });
    sockets[0].open();
    expect(terminalSent).toEqual(['/voice call\r']);

    vi.advanceTimersByTime(NO_OPEN_HINT_DELAY_MS);
    expect(bridge.hint()).toBe(CLAUDE_NO_OPEN_HINT);

    sockets[0].serverClose(1000, 'superseded');
    expect(bridge.state()).toBe('error');
    expect(bridge.error()).toBe(SUPERSEDED_ERROR);
  });
});

describe('BrowserAgentAudioEngine.setMuted', () => {
  it('toggles MediaStreamTrack.enabled without disposing the audio engine', () => {
    const engine = new BrowserAgentAudioEngine();
    const track = { enabled: true, stop: vi.fn() };
    (engine as unknown as { stream: MediaStream }).stream = {
      getAudioTracks: () => [track],
      getTracks: () => [track],
    } as unknown as MediaStream;

    engine.setMuted(true);
    expect(track.enabled).toBe(false);
    expect(track.stop).not.toHaveBeenCalled();

    engine.setMuted(false);
    expect(track.enabled).toBe(true);
    expect(track.stop).not.toHaveBeenCalled();

    engine.dispose();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });
});

describe('createDefaultAudioSocketFactory on private sibling subdomains', () => {
  const opened: { url: string; protocols?: string[]; binaryType: BinaryType }[] = [];

  beforeEach(() => {
    opened.length = 0;
    vi.stubGlobal(
      'WebSocket',
      class {
        binaryType: BinaryType = 'blob';
        constructor(url: string, protocols?: string[]) {
          const entry = { url, protocols, binaryType: 'blob' as BinaryType };
          opened.push(entry);
          Object.defineProperty(this, 'binaryType', {
            get: () => entry.binaryType,
            set: (value: BinaryType) => {
              entry.binaryType = value;
            },
          });
        }
      },
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: 'browser' },
        {
          provide: DOCUMENT,
          useValue: {
            location: {
              hostname: 'app.myproj.example.org',
              href: 'https://app.myproj.example.org/dashboard',
            },
          },
        },
        provideQitsBearerSignIn({
          clientId: 'qits-spa',
          idpOrigin: 'https://idp.qits.example.org',
          callbackRoute: false,
        }),
        { provide: QitsTokens, useValue: { accessToken: async () => 'tok-sub' } },
      ],
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    TestBed.resetTestingModule();
  });

  it('keeps voice override tokens factory-less and opens BearerBinaryWebSocket via createDefaultAudioSocketFactory', async () => {
    expect(TestBed.inject(QITS_AUDIO_WEB_SOCKET, null)).toBeNull();
    expect(TestBed.inject(QITS_AGENT_AUDIO_ENGINE_FACTORY, null)).toBeNull();

    const open = createDefaultAudioSocketFactory(TestBed.inject(Injector));
    const trusted = open('wss://workspaces.qits.example.org/workspaces/agent/a1/audio');
    expect(trusted).toBeInstanceOf(BearerBinaryWebSocket);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]).toEqual({
      url: 'wss://workspaces.qits.example.org/workspaces/agent/a1/audio',
      protocols: [BEARER_PROTOCOL, 'tok-sub'],
      binaryType: 'arraybuffer',
    });

    const rejected = open('wss://public.qits.example.org/workspaces/agent/a1/audio');
    const closed = vi.fn();
    rejected.onclose = closed;
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    expect(opened).toHaveLength(1);
  });
});

describe('QitsAgentVoiceService', () => {
  let audioSockets: FakeAudioSocket[];
  let terminalSockets: FakeTerminalSocket[];
  let engines: FakeAudioEngine[];
  let service: QitsAgentVoiceService;

  beforeEach(() => {
    vi.useFakeTimers();
    audioSockets = [];
    terminalSockets = [];
    engines = [];
    TestBed.configureTestingModule({
      providers: [
        {
          provide: QITS_AUDIO_WEB_SOCKET,
          useValue: (url: string) => {
            const ws = new FakeAudioSocket(url);
            audioSockets.push(ws);
            return ws;
          },
        },
        {
          provide: QITS_WEB_SOCKET,
          useValue: (url: string) => {
            const ws = new FakeTerminalSocket(url);
            terminalSockets.push(ws);
            return ws;
          },
        },
        {
          provide: QITS_AGENT_AUDIO_ENGINE_FACTORY,
          useValue: () => {
            const engine = new FakeAudioEngine();
            engines.push(engine);
            return engine;
          },
        },
      ],
    });
    service = TestBed.inject(QitsAgentVoiceService);
  });

  afterEach(() => {
    service.stop({ sendStopCommand: false });
    resetVoiceRuntimeLoaderForTesting();
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('never loads the runtime chunk on injection, signal reads, mute no-ops, idle stop, or destroy', () => {
    const loader = vi.fn(() => import('./voice-runtime'));
    setVoiceRuntimeLoaderForTesting(loader);

    expect(service.isLoaded()).toBe(false);
    expect(service.state()).toBe('idle');
    expect(service.active()).toBe(false);
    expect(service.live()).toBe(false);
    expect(service.muted()).toBe(false);
    expect(service.error()).toBeNull();
    expect(service.hint()).toBeNull();
    expect(service.activeAgentId()).toBeNull();
    expect(service.activeAgentLabel()).toBeNull();
    expect(service.activeHarness()).toBeNull();
    expect(service.sessionOrigin()).toBeNull();
    expect(service.lastAgentId()).toBeNull();

    service.setMuted(true);
    service.toggleMute();
    service.stop({ sendStopCommand: true });
    TestBed.resetTestingModule();

    expect(loader).not.toHaveBeenCalled();
  });

  it('deduplicates ensureLoaded, unlocks synchronously on warm start, switches agents cleanly, and falls back on detached terminal stop', async () => {
    const loader = vi.fn(() => import('./voice-runtime'));
    setVoiceRuntimeLoaderForTesting(loader);

    await Promise.all([service.ensureLoaded(), service.ensureLoaded()]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(service.isLoaded()).toBe(true);

    const startA = service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-a',
      agentLabel: 'Alpha',
      harness: 'AGY',
      sessionOrigin: 'dock',
    });
    expect(engines[0].unlocked).toBe(true);
    expect(service.activeAgentId()).toBe('agent-a');
    expect(service.activeAgentLabel()).toBe('Alpha');
    expect(service.activeHarness()).toBe('AGY');
    expect(service.sessionOrigin()).toBe('dock');
    await startA;

    audioSockets[0].open();
    expect(service.live()).toBe(true);
    expect(terminalSockets).toHaveLength(1);
    expect(terminalSockets[0].url).toBe(
      'wss://workspaces.qits.example.org/workspaces/agent/agent-a/terminal',
    );
    terminalSockets[0].open();
    expect(terminalSockets[0].sent).toEqual([
      JSON.stringify({ type: 'data', data: '/voice live\r' }),
    ]);

    // Duplicate start on same active agent is a no-op.
    await service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-a',
      harness: 'AGY',
      sessionOrigin: 'terminal',
    });
    expect(audioSockets).toHaveLength(1);

    // Mute/unmute.
    service.toggleMute();
    expect(service.muted()).toBe(true);
    expect(engines[0].muted).toBe(true);
    service.toggleMute();
    expect(service.muted()).toBe(false);

    // Switching to agent B stops agent A (sending /voice stop\r) and starts agent B with terminal sender.
    let attached = true;
    const terminalInputs: string[] = [];
    const startB = service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-b',
      agentLabel: 'Beta',
      harness: 'CLAUDE',
      sessionOrigin: 'terminal',
      sendTerminalInput: (data) => terminalInputs.push(data),
      isTerminalInputAttached: () => attached,
    });
    // Agent A stop command socket opened synchronously before agent B unlocked.
    expect(terminalSockets).toHaveLength(2);
    terminalSockets[1].open();
    expect(terminalSockets[1].sent).toEqual([
      JSON.stringify({ type: 'data', data: '/voice stop\r' }),
    ]);
    expect(engines[0].disposed).toBe(true);
    expect(engines[1].unlocked).toBe(true);
    await startB;

    audioSockets[1].open();
    expect(service.activeAgentId()).toBe('agent-b');
    expect(service.sessionOrigin()).toBe('terminal');
    expect(terminalInputs).toEqual(['/voice call\r']);

    // If terminal sender is later detached, stop falls back to no-resize terminal command socket.
    attached = false;
    service.stop({ sendStopCommand: true });
    expect(service.active()).toBe(false);
    expect(service.activeAgentId()).toBeNull();
    expect(terminalInputs).toEqual(['/voice call\r']);
    expect(terminalSockets).toHaveLength(3);
    expect(terminalSockets[2].url).toBe(
      'wss://workspaces.qits.example.org/workspaces/agent/agent-b/terminal',
    );
    terminalSockets[2].open();
    expect(terminalSockets[2].sent).toEqual([
      JSON.stringify({ type: 'data', data: '/voice hangup\r' }),
    ]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('supports cold lazy start, cancels cleanly if stop runs during chunk load, and retries after chunk failure', async () => {
    let resolveLoad!: (mod: typeof import('./voice-runtime')) => void;
    let rejectLoad!: (err: Error) => void;
    const loader = vi
      .fn<() => Promise<typeof import('./voice-runtime')>>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectLoad = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLoad = resolve;
          }),
      );
    setVoiceRuntimeLoaderForTesting(loader);

    // 1. Cold start fails when runtime chunk rejects -> surfaces on state() / error() / lastAgentId().
    const failedStart = service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-fail',
      harness: 'AGY',
      sessionOrigin: 'terminal',
    });
    rejectLoad(new Error('offline chunk'));
    await failedStart;
    expect(service.state()).toBe('error');
    expect(service.error()).toBe('offline chunk');
    expect(service.lastAgentId()).toBe('agent-fail');
    expect(service.isLoaded()).toBe(false);

    // 2. Retry cold start, then cancel via stop() while chunk is still in flight.
    const cancelledStart = service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-cancelled',
      harness: 'AGY',
      sessionOrigin: 'terminal',
    });
    service.stop({ sendStopCommand: true });
    resolveLoad(await import('./voice-runtime'));
    await cancelledStart;
    expect(service.isLoaded()).toBe(true);
    expect(service.state()).toBe('idle');
    expect(service.active()).toBe(false);
    expect(engines).toHaveLength(0);
    expect(audioSockets).toHaveLength(0);

    // 3. Subsequent start runs synchronously on the now-loaded runtime.
    const okStart = service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-ok',
      harness: 'CLAUDE',
      sessionOrigin: 'terminal',
    });
    expect(engines).toHaveLength(1);
    expect(engines[0].unlocked).toBe(true);
    await okStart;
    expect(audioSockets).toHaveLength(1);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});

describe('filterVoiceLiveAgents', () => {
  it('filters to running AGY/CLAUDE agents and builds title/detail metadata', () => {
    const filtered = filterVoiceLiveAgents([
      {
        agentId: 'a1',
        workspaceRowId: 10,
        runState: 'RUNNING',
        harness: 'AGY',
        sessionName: 'Voice Polish',
        entityId: 'qits-6140',
        projectSlug: 'qits',
        activity: 'WAITING_FOR_INPUT',
      },
      {
        agentId: 'a2',
        workspaceRowId: 11,
        runState: 'RUNNING',
        harness: 'CLAUDE',
        displayName: 'Coral Ferret',
        repositoryProjectSlug: 'landing',
        activity: 'WORKING',
      },
      {
        agentId: 'asleep',
        workspaceRowId: 12,
        runState: 'RUNNING',
        harness: 'AGY',
        adhoc: true,
        phase: 'QUEUED',
      },
      {
        agentId: 'codex-1',
        workspaceRowId: 13,
        runState: 'RUNNING',
        harness: 'CODEX',
      },
      {
        agentId: 'stopped-1',
        workspaceRowId: 14,
        runState: 'STOPPED',
        harness: 'AGY',
      },
      {
        agentId: 'unplaced',
        workspaceRowId: null,
        runState: 'RUNNING',
        harness: 'AGY',
      },
    ]);

    expect(filtered).toEqual([
      {
        agentId: 'a1',
        harness: 'AGY',
        title: 'Voice Polish',
        detail: 'AGY · qits · Waiting for input',
      },
      {
        agentId: 'a2',
        harness: 'CLAUDE',
        title: 'Coral Ferret',
        detail: 'CLAUDE · landing · Working',
      },
    ]);
  });
});
