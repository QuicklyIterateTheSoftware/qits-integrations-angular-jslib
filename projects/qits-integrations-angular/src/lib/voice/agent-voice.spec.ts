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
  AGENT_REMOVED_ERROR,
  AgentVoiceBridge,
  CLAUDE_NO_OPEN_HINT,
  classifyAudioSocketClose,
  isVoiceLiveHarness,
  MIC_CLASSIFICATION_DELAY_MS,
  MIC_DISCONNECTED_ERROR,
  NO_OPEN_HINT,
  NO_OPEN_HINT_DELAY_MS,
  SUPERSEDED_ERROR,
  VOICE_RECONNECT_BACKOFF_MS,
  voiceLiveCommands,
} from './agent-voice-bridge';
import {
  QitsAgentVoiceService,
  resetVoiceRuntimeLoaderForTesting,
  setVoiceRuntimeLoaderForTesting,
} from './agent-voice.service';
import {
  getNativeVoiceBridgePort,
  NATIVE_VOICE_BRIDGE_WINDOW_KEY,
  parseNativeVoiceStateMessage,
  type QitsNativeVoiceBridgePort,
} from './native-voice-bridge';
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
  disconnectCueCount = 0;
  readonly lifecycleCalls: string[] = [];
  readonly played: { readonly samples: Float32Array; readonly sampleRate: number }[] = [];
  onChunk: ((pcm: Uint8Array) => void) | null = null;
  onEnded: (() => void) | null = null;
  unlockError: Error | null = null;
  captureError: Error | null = null;
  disconnectCueError: Error | null = null;

  unlock(): void {
    if (this.unlockError) throw this.unlockError;
    this.unlocked = true;
  }

  async startCapture(
    onChunk: (pcm16kS16Le: Uint8Array) => void,
    onEnded?: () => void,
  ): Promise<void> {
    if (this.captureError) throw this.captureError;
    this.onChunk = onChunk;
    this.onEnded = onEnded ?? null;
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

  playDisconnectCue(): void {
    this.disconnectCueCount++;
    this.lifecycleCalls.push('playDisconnectCue');
    if (this.disconnectCueError) throw this.disconnectCueError;
  }

  dispose(): void {
    this.disposed = true;
    this.lifecycleCalls.push('dispose');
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
    expect(engines[0].disconnectCueCount).toBe(1);
    expect(engines[0].lifecycleCalls).toEqual(['playDisconnectCue', 'dispose']);
  });
});

describe('AgentVoiceBridge disconnect audio cue matrix', () => {
  let sockets: FakeAudioSocket[];
  let engines: FakeAudioEngine[];
  let nextEngine: FakeAudioEngine | null;
  let openSocketError: Error | null;
  let bridge: AgentVoiceBridge;

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    engines = [];
    nextEngine = null;
    openSocketError = null;
    bridge = new AgentVoiceBridge(
      (url) => {
        if (openSocketError) throw openSocketError;
        const ws = new FakeAudioSocket(url);
        sockets.push(ws);
        return ws;
      },
      () => {
        const engine = nextEngine ?? new FakeAudioEngine();
        nextEngine = null;
        engines.push(engine);
        return engine;
      },
    );
  });

  afterEach(() => {
    bridge.stop();
    vi.useRealTimers();
  });

  const startOptions = () => ({
    workspacesOrigin: 'https://workspaces.qits.example.org',
    agentId: 'agent-1',
    harness: 'AGY' as const,
    sendTerminalInput: vi.fn(),
  });

  const exhaustRetries = (code = 1006, reason = '', withError = false): void => {
    for (const delayMs of VOICE_RECONNECT_BACKOFF_MS) {
      vi.advanceTimersByTime(delayMs);
      sockets[sockets.length - 1].serverClose(code, reason, withError);
    }
  };

  it('plays the disconnect cue once before dispose only after bounded reconnect retries exhaust on abnormal live WebSocket drop', async () => {
    await bridge.start(startOptions());
    sockets[0].open();
    expect(bridge.live()).toBe(true);

    sockets[0].serverClose(1006, '');
    expect(bridge.state()).toBe('reconnecting');
    expect(bridge.active()).toBe(true);
    expect(engines[0].disconnectCueCount).toBe(0);
    expect(engines[0].disposed).toBe(false);

    exhaustRetries(1006, '');
    expect(bridge.state()).toBe('error');
    expect(bridge.error()).toBe('Voice audio connection closed unexpectedly.');
    expect(engines[0].disconnectCueCount).toBe(1);
    expect(engines[0].lifecycleCalls).toEqual(['playDisconnectCue', 'dispose']);
  });

  it('deduplicates WebSocket onerror followed by onclose and ignores repeated close callbacks', async () => {
    await bridge.start(startOptions());
    sockets[0].open();
    const capturedClose = sockets[0].onclose;

    sockets[0].serverClose(4403, 'forbidden', true);
    capturedClose?.(new CloseEvent('close', { code: 4403, reason: 'forbidden', wasClean: false }));

    expect(bridge.state()).toBe('error');
    expect(sockets).toHaveLength(1);
    expect(engines[0].disconnectCueCount).toBe(1);
  });

  it('plays the disconnect cue once on remote clean close (1000 without error) while live', async () => {
    await bridge.start(startOptions());
    sockets[0].open();

    sockets[0].serverClose(1000, '', false);
    expect(bridge.state()).toBe('idle');
    expect(bridge.error()).toBeNull();
    expect(engines[0].disconnectCueCount).toBe(1);
    expect(engines[0].lifecycleCalls).toEqual(['playDisconnectCue', 'dispose']);
  });

  it('plays the disconnect cue once on unexpected close while connecting', async () => {
    await bridge.start(startOptions());
    expect(bridge.state()).toBe('connecting');

    sockets[0].serverClose(4001, 'unauthorized', true);
    expect(bridge.state()).toBe('error');
    expect(bridge.error()).toBe('Could not connect voice audio for this agent.');
    expect(engines[0].disconnectCueCount).toBe(1);
    expect(engines[0].lifecycleCalls).toEqual(['playDisconnectCue', 'dispose']);
  });

  it('plays the disconnect cue once when openAudioSocket throws synchronously', async () => {
    openSocketError = new Error('socket constructor failed');
    await bridge.start(startOptions());

    expect(bridge.state()).toBe('error');
    expect(bridge.error()).toBe('socket constructor failed');
    expect(engines[0].disconnectCueCount).toBe(1);
    expect(engines[0].lifecycleCalls).toEqual(['playDisconnectCue', 'dispose']);
  });

  it('ends active session in error and plays the disconnect cue once when microphone track ends unexpectedly', async () => {
    await bridge.start(startOptions());
    sockets[0].open();
    vi.advanceTimersByTime(NO_OPEN_HINT_DELAY_MS);
    expect(bridge.hint()).toBe(NO_OPEN_HINT);

    // Even if closing the socket tries to fire onclose synchronously, onclose is detached first.
    const originalClose = sockets[0].close.bind(sockets[0]);
    sockets[0].close = () => {
      originalClose();
      sockets[0].onclose?.(new CloseEvent('close', { code: 1000, wasClean: true }));
    };

    engines[0].onEnded?.();
    engines[0].onEnded?.();

    expect(bridge.state()).toBe('error');
    expect(bridge.error()).toBe(MIC_DISCONNECTED_ERROR);
    expect(bridge.hint()).toBeNull();
    expect(sockets[0].closed).toBe(true);
    expect(engines[0].disconnectCueCount).toBe(1);
    expect(engines[0].lifecycleCalls).toEqual(['playDisconnectCue', 'dispose']);
  });

  it('never plays the disconnect cue on deliberate stop, pre-connection failures, or single-stream speaker errors', async () => {
    // 1. Deliberate stop while live.
    await bridge.start(startOptions());
    sockets[0].open();
    bridge.stop({ sendStopCommand: true });
    expect(engines[0].disconnectCueCount).toBe(0);
    expect(engines[0].disposed).toBe(true);

    // 2. Pre-connection unlock failure.
    const unlockFailEngine = new FakeAudioEngine();
    unlockFailEngine.unlockError = new Error('Web Audio unsupported');
    nextEngine = unlockFailEngine;
    await bridge.start(startOptions());
    expect(bridge.state()).toBe('error');
    expect(unlockFailEngine.disconnectCueCount).toBe(0);
    expect(unlockFailEngine.disposed).toBe(true);

    // 3. Pre-connection startCapture (mic-denied) failure.
    const captureFailEngine = new FakeAudioEngine();
    captureFailEngine.captureError = new Error('Microphone access was denied.');
    nextEngine = captureFailEngine;
    await bridge.start(startOptions());
    expect(bridge.state()).toBe('error');
    expect(captureFailEngine.disconnectCueCount).toBe(0);
    expect(captureFailEngine.disposed).toBe(true);

    // 4. Single-stream speaker protocol error leaves session live without cue.
    await bridge.start(startOptions());
    const liveSocket = sockets[sockets.length - 1];
    const liveEngine = engines[engines.length - 1];
    liveSocket.open();
    liveSocket.deliver(encodeOuterFrame(AUDIO_FRAME_OPEN, 7));
    liveSocket.deliver(encodeOuterFrame(AUDIO_FRAME_DATA, 7, enc.encode('NOT-MICWIRE\n')));
    expect(bridge.live()).toBe(true);
    expect(liveEngine.disconnectCueCount).toBe(0);
  });

  it('tolerates engines without playDisconnectCue and engines whose playDisconnectCue throws', async () => {
    // 1. Optional playDisconnectCue omitted.
    let minimalDisposed = false;
    const minimalBridge = new AgentVoiceBridge(
      (url) => {
        const ws = new FakeAudioSocket(url);
        sockets.push(ws);
        return ws;
      },
      () => ({
        unlock: () => undefined,
        startCapture: async () => undefined,
        playPcm: () => undefined,
        clearPlayback: () => undefined,
        dispose: () => {
          minimalDisposed = true;
        },
      }),
    );
    await minimalBridge.start(startOptions());
    sockets[sockets.length - 1].open();
    sockets[sockets.length - 1].serverClose(1006, '');
    exhaustRetries(1006, '');
    expect(minimalBridge.state()).toBe('error');
    expect(minimalDisposed).toBe(true);

    // 2. Throwing playDisconnectCue does not interrupt dispose or error transition.
    const throwingEngine = new FakeAudioEngine();
    throwingEngine.disconnectCueError = new Error('audio context fault');
    nextEngine = throwingEngine;
    await bridge.start(startOptions());
    sockets[sockets.length - 1].open();
    sockets[sockets.length - 1].serverClose(1006, '');
    exhaustRetries(1006, '');
    expect(bridge.state()).toBe('error');
    expect(throwingEngine.disconnectCueCount).toBe(1);
    expect(throwingEngine.disposed).toBe(true);
  });
});

describe('AgentVoiceBridge auto-reconnect on unexpected drops (qits-6189)', () => {
  let sockets: FakeAudioSocket[];
  let engines: FakeAudioEngine[];
  let terminalSent: string[];
  let openSocketThrowsCount: number;
  let bridge: AgentVoiceBridge;

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    engines = [];
    terminalSent = [];
    openSocketThrowsCount = 0;
    bridge = new AgentVoiceBridge(
      (url) => {
        if (openSocketThrowsCount > 0) {
          openSocketThrowsCount--;
          throw new Error('temporary network outage');
        }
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

  const startLive = async (harness: 'AGY' | 'CLAUDE' = 'AGY') => {
    await bridge.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-1',
      harness,
      sendTerminalInput: (data) => terminalSent.push(data),
    });
    sockets[0].open();
    expect(bridge.live()).toBe(true);
  };

  it('classifies server close codes and reasons accurately against daemon/proxy semantics', () => {
    expect(classifyAudioSocketClose({ code: 1000, reason: 'superseded' }, false)).toBe(
      'superseded',
    );
    expect(classifyAudioSocketClose({ code: 1000, reason: 'superseded' }, true)).toBe('superseded');
    expect(classifyAudioSocketClose({ code: 1001, reason: 'agent removed' }, false)).toBe(
      'agent-removed',
    );
    for (const code of [401, 403, 404, 1008, 4001, 4003, 4004, 4401, 4403, 4404]) {
      expect(classifyAudioSocketClose({ code, reason: '' }, false)).toBe('permanent-error');
    }
    expect(classifyAudioSocketClose({ code: 1000, reason: '' }, false)).toBe('clean');
    expect(classifyAudioSocketClose({ code: 1000, reason: '' }, true)).toBe('retryable');
    expect(classifyAudioSocketClose({ code: 1006, reason: '' }, false)).toBe('retryable');
    expect(classifyAudioSocketClose({ code: 1006, reason: '' }, true)).toBe('retryable');
    expect(classifyAudioSocketClose({ code: 1001, reason: 'server shutting down' }, false)).toBe(
      'retryable',
    );
    expect(classifyAudioSocketClose({ code: 1001, reason: 'request ended' }, false)).toBe(
      'retryable',
    );
    expect(classifyAudioSocketClose({ code: 1001, reason: 'ping timeout' }, false)).toBe(
      'retryable',
    );
    expect(classifyAudioSocketClose({ code: 1001, reason: 'write failed' }, false)).toBe(
      'retryable',
    );
    expect(classifyAudioSocketClose({ code: 1012, reason: 'Service Restart' }, false)).toBe(
      'retryable',
    );
    expect(classifyAudioSocketClose({ code: 1013, reason: 'Try Again Later' }, false)).toBe(
      'retryable',
    );
  });

  it('reconnects immediately (0 ms) on transient drop while keeping mic capture alive, preserving mute, and playing zero disconnect cue', async () => {
    await startLive('AGY');
    const engine = engines[0];
    expect(terminalSent).toEqual(['/voice live\r']);

    // Establish mic stream 1 and speaker stream 2 before drop.
    sockets[0].deliver(encodeOuterFrame(AUDIO_FRAME_OPEN, 1));
    vi.advanceTimersByTime(MIC_CLASSIFICATION_DELAY_MS);
    bridge.setMuted(true);

    // Unexpected rolling-deploy / network drop (1006).
    sockets[0].serverClose(1006, '', true);
    expect(bridge.state()).toBe('reconnecting');
    expect(bridge.active()).toBe(true);
    expect(bridge.live()).toBe(false);
    expect(bridge.muted()).toBe(true);
    expect(bridge.error()).toBeNull();
    expect(engine.disposed).toBe(false);
    expect(engine.disconnectCueCount).toBe(0);
    expect(engine.clearCount).toBe(1);
    expect(sockets).toHaveLength(1);

    // Mic chunks emitted while reconnecting are dropped safely without throwing.
    engine.onChunk?.(new Uint8Array(1280).fill(0x22));

    // Immediate 0 ms retry opens socket #2.
    vi.advanceTimersByTime(0);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toBe('wss://workspaces.qits.example.org/workspaces/agent/agent-1/audio');

    sockets[1].open();
    expect(bridge.state()).toBe('live');
    expect(bridge.live()).toBe(true);
    expect(bridge.muted()).toBe(true);
    expect(engines).toHaveLength(1);
    expect(engine.disposed).toBe(false);
    expect(engine.disconnectCueCount).toBe(0);
    // Start slash command is NOT resent on reconnect.
    expect(terminalSent).toEqual(['/voice live\r']);

    // Unmute and confirm audio resumes seamlessly on the new socket with reused mic capture.
    bridge.setMuted(false);
    sockets[1].deliver(encodeOuterFrame(AUDIO_FRAME_OPEN, 1));
    vi.advanceTimersByTime(MIC_CLASSIFICATION_DELAY_MS);
    engine.onChunk?.(new Uint8Array(1280).fill(0x33));
    expect(sockets[1].sent).toHaveLength(1);
    expect(engine.disconnectCueCount).toBe(0);
  });

  it('uses bounded exponential backoff across failed retries, recovers cleanly without cue, and resets backoff for a later drop', async () => {
    await startLive('CLAUDE');
    const engine = engines[0];

    // Rolling deploy sends 1001 "server shutting down".
    sockets[0].serverClose(1001, 'server shutting down');
    expect(bridge.state()).toBe('reconnecting');
    expect(engine.disconnectCueCount).toBe(0);

    // Attempt 1 at 0 ms fails.
    vi.advanceTimersByTime(0);
    expect(sockets).toHaveLength(2);
    sockets[1].serverClose(1006, '');
    expect(bridge.state()).toBe('reconnecting');

    // Attempt 2 waits 500 ms (not opened at 499 ms).
    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
    sockets[2].serverClose(1012, 'Service Restart');

    // Attempt 3 waits 1000 ms and succeeds.
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(4);
    sockets[3].open();

    expect(bridge.state()).toBe('live');
    expect(engines).toHaveLength(1);
    expect(engine.disposed).toBe(false);
    expect(engine.disconnectCueCount).toBe(0);
    expect(terminalSent).toEqual(['/voice call\r']);

    // A later drop resets backoff back to immediate 0 ms.
    sockets[3].serverClose(1001, 'ping timeout');
    expect(bridge.state()).toBe('reconnecting');
    vi.advanceTimersByTime(0);
    expect(sockets).toHaveLength(5);
    sockets[4].open();
    expect(bridge.state()).toBe('live');
    expect(engine.disconnectCueCount).toBe(0);
  });

  it('exhausts bounded backoff schedule (0, 500, 1000, 2000, 4000, 4000 ms), then plays disconnect cue once and tears down to error', async () => {
    expect(VOICE_RECONNECT_BACKOFF_MS).toEqual([0, 500, 1_000, 2_000, 4_000, 4_000]);
    const totalBackoffMs = VOICE_RECONNECT_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0);
    expect(totalBackoffMs).toBe(11_500);

    await startLive();
    const engine = engines[0];

    sockets[0].serverClose(1006, '');
    expect(bridge.state()).toBe('reconnecting');

    for (let i = 0; i < VOICE_RECONNECT_BACKOFF_MS.length; i++) {
      const delayMs = VOICE_RECONNECT_BACKOFF_MS[i];
      if (delayMs > 0) {
        vi.advanceTimersByTime(delayMs - 1);
        expect(sockets).toHaveLength(i + 1);
        vi.advanceTimersByTime(1);
      } else {
        vi.advanceTimersByTime(0);
      }
      expect(sockets).toHaveLength(i + 2);
      expect(engine.disconnectCueCount).toBe(0);
      expect(engine.disposed).toBe(false);
      sockets[sockets.length - 1].serverClose(1006, '');
    }

    // All retries exhausted -> disconnect cue plays once before dispose, state is error, no dangling timers.
    expect(bridge.state()).toBe('error');
    expect(bridge.active()).toBe(false);
    expect(bridge.error()).toBe('Voice audio connection closed unexpectedly.');
    expect(engine.disconnectCueCount).toBe(1);
    expect(engine.lifecycleCalls).toEqual(['playDisconnectCue', 'dispose']);
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(VOICE_RECONNECT_BACKOFF_MS.length + 1);
  });

  it('does not reconnect on superseded, agent removed, or permanent 401/403/404/1008 closes and plays disconnect cue once', async () => {
    const cases: readonly {
      readonly code: number;
      readonly reason: string;
      readonly expectedError: string;
    }[] = [
      { code: 1000, reason: 'superseded', expectedError: SUPERSEDED_ERROR },
      { code: 1001, reason: 'agent removed', expectedError: AGENT_REMOVED_ERROR },
      {
        code: 401,
        reason: 'Unauthorized',
        expectedError: 'Voice audio connection closed unexpectedly.',
      },
      {
        code: 403,
        reason: 'Forbidden',
        expectedError: 'Voice audio connection closed unexpectedly.',
      },
      {
        code: 404,
        reason: 'Not Found',
        expectedError: 'Voice audio connection closed unexpectedly.',
      },
      {
        code: 1008,
        reason: 'Authentication expired',
        expectedError: 'Voice audio connection closed unexpectedly.',
      },
      {
        code: 4001,
        reason: 'unauthorized',
        expectedError: 'Voice audio connection closed unexpectedly.',
      },
      {
        code: 4003,
        reason: 'forbidden',
        expectedError: 'Voice audio connection closed unexpectedly.',
      },
      {
        code: 4004,
        reason: 'not found',
        expectedError: 'Voice audio connection closed unexpectedly.',
      },
      {
        code: 4401,
        reason: 'unauthorized',
        expectedError: 'Voice audio connection closed unexpectedly.',
      },
      {
        code: 4403,
        reason: 'forbidden',
        expectedError: 'Voice audio connection closed unexpectedly.',
      },
      {
        code: 4404,
        reason: 'not found',
        expectedError: 'Voice audio connection closed unexpectedly.',
      },
    ];

    for (const c of cases) {
      const beforeSockets = sockets.length;
      const beforeEngines = engines.length;
      await bridge.start({
        workspacesOrigin: 'https://workspaces.qits.example.org',
        agentId: 'agent-1',
        harness: 'AGY',
        sendTerminalInput: (data) => terminalSent.push(data),
      });
      sockets[beforeSockets].open();

      sockets[beforeSockets].serverClose(c.code, c.reason);
      expect(bridge.state()).toBe('error');
      expect(bridge.error()).toBe(c.expectedError);
      expect(engines[beforeEngines].disconnectCueCount).toBe(1);
      expect(engines[beforeEngines].disposed).toBe(true);

      vi.advanceTimersByTime(30_000);
      expect(sockets).toHaveLength(beforeSockets + 1);
    }
  });

  it('aborts reconnect immediately if a retry attempt receives a non-retryable close', async () => {
    await startLive();
    const engine = engines[0];

    sockets[0].serverClose(1006, '');
    expect(bridge.state()).toBe('reconnecting');

    vi.advanceTimersByTime(0);
    expect(sockets).toHaveLength(2);
    sockets[1].serverClose(4404, 'agent not found');

    expect(bridge.state()).toBe('error');
    expect(engine.disconnectCueCount).toBe(1);
    expect(engine.disposed).toBe(true);

    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(2);
  });

  it('cancels reconnect cleanly without disconnect cue on deliberate stop() while waiting or connecting', async () => {
    // 1. Stop while waiting on backoff timer.
    await startLive('AGY');
    sockets[0].serverClose(1006, '');
    expect(bridge.state()).toBe('reconnecting');
    vi.advanceTimersByTime(0);
    sockets[1].serverClose(1006, ''); // Now waiting on 500 ms backoff timer.

    bridge.stop({ sendStopCommand: true });
    expect(bridge.state()).toBe('idle');
    expect(bridge.active()).toBe(false);
    expect(engines[0].disconnectCueCount).toBe(0);
    expect(engines[0].disposed).toBe(true);
    expect(terminalSent).toEqual(['/voice live\r', '/voice stop\r']);

    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(2);

    // 2. Stop while a reconnect socket is mid-connect.
    terminalSent = [];
    await bridge.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-2',
      harness: 'CLAUDE',
      sendTerminalInput: (data) => terminalSent.push(data),
    });
    sockets[2].open();
    sockets[2].serverClose(1006, '');
    vi.advanceTimersByTime(0);
    expect(sockets).toHaveLength(4);

    bridge.stop({ sendStopCommand: true });
    expect(sockets[3].closed).toBe(true);
    expect(engines[1].disconnectCueCount).toBe(0);
    expect(engines[1].disposed).toBe(true);
    expect(terminalSent).toEqual(['/voice call\r', '/voice hangup\r']);

    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(4);
  });

  it('cancels reconnect and plays disconnect cue once if microphone disconnects while reconnecting', async () => {
    await startLive();
    sockets[0].serverClose(1006, '');
    expect(bridge.state()).toBe('reconnecting');

    engines[0].onEnded?.();
    expect(bridge.state()).toBe('error');
    expect(bridge.error()).toBe(MIC_DISCONNECTED_ERROR);
    expect(engines[0].disconnectCueCount).toBe(1);
    expect(engines[0].disposed).toBe(true);

    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(1);
  });

  it('recovers if a reconnect openAudioSocket call throws synchronously and continues backoff', async () => {
    await startLive();
    openSocketThrowsCount = 1;

    sockets[0].serverClose(1006, '');
    // Attempt 1 (0 ms) throws synchronously -> falls back to 500 ms retry.
    vi.advanceTimersByTime(0);
    expect(bridge.state()).toBe('reconnecting');
    expect(sockets).toHaveLength(1);
    expect(engines[0].disconnectCueCount).toBe(0);

    // Attempt 2 (500 ms) opens and succeeds.
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    expect(bridge.state()).toBe('live');
    expect(engines[0].disconnectCueCount).toBe(0);
  });

  it('recovers from transient initial connect failure and sends harness start command once on open', async () => {
    await bridge.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-init',
      harness: 'AGY',
      sendTerminalInput: (data) => terminalSent.push(data),
    });
    expect(bridge.state()).toBe('connecting');

    sockets[0].serverClose(1006, '');
    expect(bridge.state()).toBe('reconnecting');
    expect(terminalSent).toEqual([]);
    expect(engines[0].disconnectCueCount).toBe(0);

    vi.advanceTimersByTime(0);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    expect(bridge.state()).toBe('live');
    expect(terminalSent).toEqual(['/voice live\r']);
    expect(engines[0].disconnectCueCount).toBe(0);
  });

  it('does not reconnect when BearerBinaryWebSocket closes with 4401 due to missing bearer token', async () => {
    let bearer: string | null = 'tok-live';
    const rawSockets: FakeAudioSocket[] = [];
    const bearerEngines: FakeAudioEngine[] = [];
    const bearerBridge = new AgentVoiceBridge(
      (url, protocols) =>
        new BearerBinaryWebSocket(
          url,
          async () => bearer,
          (innerUrl) => {
            const ws = new FakeAudioSocket(innerUrl);
            rawSockets.push(ws);
            return ws;
          },
          protocols,
        ),
      () => {
        const engine = new FakeAudioEngine();
        bearerEngines.push(engine);
        return engine;
      },
    );

    try {
      await bearerBridge.start({
        workspacesOrigin: 'https://workspaces.qits.example.org',
        agentId: 'agent-bearer',
        harness: 'AGY',
        sendTerminalInput: () => undefined,
      });
      await Promise.resolve();
      expect(rawSockets).toHaveLength(1);
      rawSockets[0].open();
      expect(bearerBridge.live()).toBe(true);

      // Token refresh is now permanently revoked; live socket drops -> first retry gets 4401 and stops.
      bearer = null;
      rawSockets[0].serverClose(1006, '');
      expect(bearerBridge.state()).toBe('reconnecting');

      vi.advanceTimersByTime(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(bearerBridge.state()).toBe('error');
      expect(bearerEngines[0].disconnectCueCount).toBe(1);
      expect(bearerEngines[0].disposed).toBe(true);
      expect(rawSockets).toHaveLength(1);

      vi.advanceTimersByTime(30_000);
      expect(rawSockets).toHaveLength(1);
    } finally {
      bearerBridge.stop();
    }
  });
});

interface MockOscillatorRecord {
  type: OscillatorType;
  readonly frequencyCalls: readonly { value: number; time: number }[];
  readonly connectedTo: unknown[];
  readonly startTimes: number[];
  readonly stopTimes: number[];
  disconnected: boolean;
  onended: (() => void) | null;
}

interface MockGainRecord {
  readonly setValueCalls: readonly { value: number; time: number }[];
  readonly linearRampCalls: readonly { value: number; time: number }[];
  readonly connectedTo: unknown[];
  disconnected: boolean;
}

interface MockBufferSourceRecord {
  stopped: boolean;
  disconnected: boolean;
  onended: (() => void) | null;
}

interface MockAudioContextRecord {
  readonly context: AudioContext;
  state: AudioContextState;
  currentTime: number;
  readonly oscillators: MockOscillatorRecord[];
  readonly gains: MockGainRecord[];
  readonly bufferSources: MockBufferSourceRecord[];
  readonly resume: ReturnType<typeof vi.fn>;
  readonly close: ReturnType<typeof vi.fn>;
  readonly addModule: ReturnType<typeof vi.fn>;
  createOscillatorHook?: (index: number) => void;
}

function createMockAudioContext(options?: {
  state?: AudioContextState;
  currentTime?: number;
  resumeResult?: Promise<void>;
  createOscillatorHook?: (index: number) => void;
}): MockAudioContextRecord {
  const destination = { kind: 'destination' };
  const oscillators: MockOscillatorRecord[] = [];
  const gains: MockGainRecord[] = [];
  const bufferSources: MockBufferSourceRecord[] = [];

  let state: AudioContextState = options?.state ?? 'running';
  let currentTime = options?.currentTime ?? 1.25;
  let createOscillatorHook = options?.createOscillatorHook;

  const resume = vi.fn(() => {
    if (options?.resumeResult) return options.resumeResult;
    if (state === 'suspended') state = 'running';
    return Promise.resolve();
  });
  const close = vi.fn(() => {
    state = 'closed';
    return Promise.resolve();
  });
  const addModule = vi.fn(() => Promise.resolve());

  const context = {
    get state() {
      return state;
    },
    get currentTime() {
      return currentTime;
    },
    destination,
    audioWorklet: { addModule },
    resume,
    close,
    createMediaStreamSource: vi.fn(() => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBuffer: vi.fn((_channels: number, length: number, sampleRate: number) => ({
      duration: length / sampleRate,
      copyToChannel: vi.fn(),
    })),
    createBufferSource: vi.fn(() => {
      const srcRecord: MockBufferSourceRecord = {
        stopped: false,
        disconnected: false,
        onended: null,
      };
      bufferSources.push(srcRecord);
      return {
        buffer: null,
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(() => {
          srcRecord.stopped = true;
        }),
        disconnect: vi.fn(() => {
          srcRecord.disconnected = true;
        }),
        get onended() {
          return srcRecord.onended;
        },
        set onended(fn: (() => void) | null) {
          srcRecord.onended = fn;
        },
      };
    }),
    createOscillator: vi.fn(() => {
      const index = oscillators.length;
      createOscillatorHook?.(index);
      const frequencyCalls: { value: number; time: number }[] = [];
      const oscRecord: MockOscillatorRecord = {
        type: 'sine',
        frequencyCalls,
        connectedTo: [],
        startTimes: [],
        stopTimes: [],
        disconnected: false,
        onended: null,
      };
      oscillators.push(oscRecord);
      return {
        get type() {
          return oscRecord.type;
        },
        set type(value: OscillatorType) {
          oscRecord.type = value;
        },
        frequency: {
          setValueAtTime: vi.fn((value: number, time: number) => {
            frequencyCalls.push({ value, time });
          }),
        },
        connect: vi.fn((target: unknown) => {
          oscRecord.connectedTo.push(target);
        }),
        disconnect: vi.fn(() => {
          oscRecord.disconnected = true;
        }),
        start: vi.fn((time = 0) => {
          oscRecord.startTimes.push(time);
        }),
        stop: vi.fn((time = 0) => {
          oscRecord.stopTimes.push(time);
        }),
        get onended() {
          return oscRecord.onended;
        },
        set onended(fn: (() => void) | null) {
          oscRecord.onended = fn;
        },
      };
    }),
    createGain: vi.fn(() => {
      const setValueCalls: { value: number; time: number }[] = [];
      const linearRampCalls: { value: number; time: number }[] = [];
      const gainRecord: MockGainRecord = {
        setValueCalls,
        linearRampCalls,
        connectedTo: [],
        disconnected: false,
      };
      gains.push(gainRecord);
      return {
        gain: {
          value: 1,
          setValueAtTime: vi.fn((value: number, time: number) => {
            setValueCalls.push({ value, time });
          }),
          linearRampToValueAtTime: vi.fn((value: number, time: number) => {
            linearRampCalls.push({ value, time });
          }),
        },
        connect: vi.fn((target: unknown) => {
          gainRecord.connectedTo.push(target);
        }),
        disconnect: vi.fn(() => {
          gainRecord.disconnected = true;
        }),
      };
    }),
  } as unknown as AudioContext;

  return {
    context,
    get state() {
      return state;
    },
    set state(value: AudioContextState) {
      state = value;
    },
    get currentTime() {
      return currentTime;
    },
    set currentTime(value: number) {
      currentTime = value;
    },
    oscillators,
    gains,
    bufferSources,
    resume,
    close,
    addModule,
    get createOscillatorHook() {
      return createOscillatorHook;
    },
    set createOscillatorHook(value: ((index: number) => void) | undefined) {
      createOscillatorHook = value;
    },
  };
}

describe('BrowserAgentAudioEngine disconnect cue and track lifecycle', () => {
  let contexts: MockAudioContextRecord[];

  beforeEach(() => {
    vi.useFakeTimers();
    contexts = [];
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          const rec = createMockAudioContext();
          contexts.push(rec);
          return rec.context;
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('synthesizes a descending two-tone sine chime with click-free envelopes, releases mic & speaker immediately, and closes detached AudioContext on onended', () => {
    const engine = new BrowserAgentAudioEngine();
    engine.unlock();
    const ctx = contexts[0];

    // Queue speaker playback and attach a mock mic track.
    engine.playPcm(new Float32Array([0.1, -0.1, 0.2, -0.2]), 24_000);
    expect(ctx.bufferSources).toHaveLength(1);
    const track = { enabled: true, stop: vi.fn() };
    (engine as unknown as { stream: MediaStream }).stream = {
      getAudioTracks: () => [track],
      getTracks: () => [track],
    } as unknown as MediaStream;

    engine.playDisconnectCue();

    // Mic and speaker playback are released immediately.
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(ctx.bufferSources[0].stopped).toBe(true);
    expect(ctx.bufferSources[0].disconnected).toBe(true);

    // Two descending sine tones: 440 Hz -> 330 Hz with smooth fade-in / fade-out envelopes.
    expect(ctx.oscillators).toHaveLength(2);
    expect(ctx.gains).toHaveLength(2);
    const [osc1, osc2] = ctx.oscillators;
    const [gain1, gain2] = ctx.gains;

    expect(osc1.type).toBe('sine');
    expect(osc2.type).toBe('sine');
    expect(osc1.frequencyCalls[0].value).toBe(440);
    expect(osc2.frequencyCalls[0].value).toBe(330);
    expect(osc2.frequencyCalls[0].value).toBeLessThan(osc1.frequencyCalls[0].value);
    expect(osc1.startTimes[0]).toBeCloseTo(1.25, 5);
    expect(osc1.stopTimes[0]).toBeCloseTo(1.38, 5);
    expect(osc2.startTimes[0]).toBeCloseTo(1.4, 5);
    expect(osc2.stopTimes[0]).toBeCloseTo(1.57, 5);

    for (const g of [gain1, gain2]) {
      expect(g.setValueCalls[0].value).toBe(0);
      expect(g.linearRampCalls[0].value).toBeCloseTo(0.18, 5);
      expect(g.linearRampCalls[1].value).toBe(0);
      expect(g.connectedTo).toEqual([ctx.context.destination]);
    }

    // AudioContext is detached so synchronous dispose() and repeat cues do not cut off playback.
    expect(ctx.close).not.toHaveBeenCalled();
    engine.playDisconnectCue();
    expect(ctx.oscillators).toHaveLength(2);
    engine.dispose();
    expect(ctx.close).not.toHaveBeenCalled();

    // Final oscillator onended disconnects cue nodes, closes context once, and clears fallback timer.
    expect(osc2.onended).not.toBeNull();
    osc2.onended?.();
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(osc1.disconnected).toBe(true);
    expect(osc2.disconnected).toBe(true);
    expect(gain1.disconnected).toBe(true);
    expect(gain2.disconnected).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(1_000);
    expect(ctx.close).toHaveBeenCalledTimes(1);
  });

  it('closes the detached AudioContext via fallback timer when onended never fires', () => {
    const engine = new BrowserAgentAudioEngine();
    engine.unlock();
    const ctx = contexts[0];

    engine.playDisconnectCue();
    engine.dispose();

    vi.advanceTimersByTime(400);
    expect(ctx.close).not.toHaveBeenCalled();

    vi.advanceTimersByTime(50);
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(ctx.oscillators[1].disconnected).toBe(true);

    // Late onended does not double-close.
    ctx.oscillators[1].onended?.();
    expect(ctx.close).toHaveBeenCalledTimes(1);
  });

  it('closes AudioContext immediately with zero oscillators and zero timers on deliberate dispose', () => {
    const engine = new BrowserAgentAudioEngine();
    engine.unlock();
    const ctx = contexts[0];

    engine.dispose();
    expect(ctx.oscillators).toHaveLength(0);
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fails silently and cleans up for null, closed, suspended, or throwing AudioContexts', () => {
    // 1. Null context (never unlocked).
    const uninitialized = new BrowserAgentAudioEngine();
    expect(() => uninitialized.playDisconnectCue()).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
    uninitialized.dispose();

    // 2. Already closed context.
    const closedEngine = new BrowserAgentAudioEngine();
    closedEngine.unlock();
    const closedCtx = contexts[contexts.length - 1];
    closedCtx.state = 'closed';
    expect(() => closedEngine.playDisconnectCue()).not.toThrow();
    expect(closedCtx.oscillators).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    closedEngine.dispose();

    // 3. Suspended context: best-effort resume, still synthesizes and closes cleanly.
    const suspendedEngine = new BrowserAgentAudioEngine();
    suspendedEngine.unlock();
    const suspendedCtx = contexts[contexts.length - 1];
    suspendedCtx.state = 'suspended';
    suspendedCtx.resume.mockImplementationOnce(() => Promise.reject(new Error('autoplay blocked')));
    expect(() => suspendedEngine.playDisconnectCue()).not.toThrow();
    expect(suspendedCtx.resume).toHaveBeenCalledTimes(1);
    expect(suspendedCtx.oscillators).toHaveLength(2);
    vi.advanceTimersByTime(500);
    expect(suspendedCtx.close).toHaveBeenCalledTimes(1);
    suspendedEngine.dispose();

    // 4. Throwing oscillator creation on second tone: stops partial nodes, closes quietly, leaks zero timers.
    const throwingEngine = new BrowserAgentAudioEngine();
    throwingEngine.unlock();
    const throwingCtx = contexts[contexts.length - 1];
    throwingCtx.createOscillatorHook = (index) => {
      if (index === 1) throw new Error('AudioContext node limit');
    };
    expect(() => throwingEngine.playDisconnectCue()).not.toThrow();
    expect(throwingCtx.oscillators).toHaveLength(1);
    expect(throwingCtx.oscillators[0].disconnected).toBe(true);
    expect(throwingCtx.gains[0].disconnected).toBe(true);
    expect(throwingCtx.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    throwingEngine.dispose();
  });

  it('invokes startCapture onEnded once on external track end, never on deliberate dispose, and allows immediate restart on a fresh AudioContext', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-worklet');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const originalMediaDevices = navigator.mediaDevices;

    class MockWorkletNode {
      readonly port = { onmessage: null as ((event: MessageEvent<ArrayBuffer>) => void) | null };
      connect = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('AudioWorkletNode', MockWorkletNode);

    const makeTrack = () => {
      const listeners = new Set<() => void>();
      return {
        enabled: true,
        addEventListener: vi.fn((type: string, fn: () => void) => {
          if (type === 'ended') listeners.add(fn);
        }),
        removeEventListener: vi.fn((type: string, fn: () => void) => {
          if (type === 'ended') listeners.delete(fn);
        }),
        dispatchEnded: () => {
          for (const fn of [...listeners]) fn();
        },
        stop: vi.fn(() => {
          // Simulate a track that dispatches ended when stopped if listeners weren't detached.
          for (const fn of [...listeners]) fn();
        }),
      };
    };

    const tracks = [makeTrack(), makeTrack()];
    let streamIdx = 0;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => {
          const track = tracks[streamIdx++];
          return {
            getAudioTracks: () => [track],
            getTracks: () => [track],
          } as unknown as MediaStream;
        }),
      },
    });

    try {
      // 1. External track 'ended' fires onEnded once, then playDisconnectCue + dispose detaches ctx1.
      const onEnded1 = vi.fn();
      const engine1 = new BrowserAgentAudioEngine();
      engine1.unlock();
      await engine1.startCapture(() => undefined, onEnded1);
      const ctx1 = contexts[0];

      tracks[0].dispatchEnded();
      tracks[0].dispatchEnded();
      expect(onEnded1).toHaveBeenCalledTimes(1);

      engine1.playDisconnectCue();
      engine1.dispose();
      expect(ctx1.close).not.toHaveBeenCalled();

      // 2. Immediate restart creates a fresh AudioContext cleanly while ctx1 is still finishing its cue.
      const onEnded2 = vi.fn();
      const engine2 = new BrowserAgentAudioEngine();
      engine2.unlock();
      await engine2.startCapture(() => undefined, onEnded2);
      const ctx2 = contexts[1];
      expect(ctx2.context).not.toBe(ctx1.context);
      expect(ctx2.state).toBe('running');

      // When ctx1 finishes its cue, only ctx1 closes; ctx2 stays running.
      ctx1.oscillators[1].onended?.();
      expect(ctx1.close).toHaveBeenCalledTimes(1);
      expect(ctx2.close).not.toHaveBeenCalled();
      expect(ctx2.state).toBe('running');

      // 3. Deliberate dispose removes 'ended' listener before stopping track, so onEnded2 never fires.
      engine2.dispose();
      expect(tracks[1].removeEventListener).toHaveBeenCalledWith('ended', expect.any(Function));
      expect(tracks[1].stop).toHaveBeenCalledTimes(1);
      expect(onEnded2).not.toHaveBeenCalled();
      expect(ctx2.close).toHaveBeenCalledTimes(1);
    } finally {
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: originalMediaDevices,
      });
    }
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
    expect((closed.mock.calls[0][0] as CloseEvent).code).toBe(4401);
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
    expect(engines[0].disconnectCueCount).toBe(0);
    expect(engines[1].unlocked).toBe(true);
    await startB;

    audioSockets[1].open();
    expect(service.activeAgentId()).toBe('agent-b');
    expect(service.sessionOrigin()).toBe('terminal');
    expect(terminalInputs).toEqual(['/voice call\r']);

    // If terminal sender is later detached, stop falls back to no-resize terminal command socket.
    attached = false;
    service.stop({ sendStopCommand: true });
    expect(engines[1].disconnectCueCount).toBe(0);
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

  it('never plays the disconnect cue when QitsAgentVoiceService is destroyed while live', async () => {
    await service.ensureLoaded();
    const startPromise = service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-destroy',
      harness: 'AGY',
      sessionOrigin: 'dock',
    });
    await startPromise;
    audioSockets[0].open();
    expect(service.live()).toBe(true);

    TestBed.resetTestingModule();
    expect(engines[0].disposed).toBe(true);
    expect(engines[0].disconnectCueCount).toBe(0);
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

class FakeNativeVoicePort implements QitsNativeVoiceBridgePort {
  readonly sent: string[] = [];
  readonly listeners = new Set<(event: { readonly data?: unknown }) => void>();
  throwOnPost = false;

  postMessage(message: string): void {
    if (this.throwOnPost) {
      throw new Error('bridge disconnected');
    }
    this.sent.push(message);
  }

  addEventListener(_type: 'message', listener: (event: { readonly data?: unknown }) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(
    _type: 'message',
    listener: (event: { readonly data?: unknown }) => void,
  ): void {
    this.listeners.delete(listener);
  }

  emit(payload: unknown): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const listener of [...this.listeners]) {
      listener({ data });
    }
  }

  parsedSent(): Record<string, unknown>[] {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }
}

describe('native-voice-bridge helpers', () => {
  it('detects a valid bridge port and ignores missing or non-callable properties', () => {
    expect(getNativeVoiceBridgePort(null)).toBeNull();
    expect(getNativeVoiceBridgePort(undefined)).toBeNull();
    expect(getNativeVoiceBridgePort({} as Window)).toBeNull();
    expect(
      getNativeVoiceBridgePort({
        [NATIVE_VOICE_BRIDGE_WINDOW_KEY]: 'not-an-object',
      } as unknown as Window),
    ).toBeNull();
    expect(
      getNativeVoiceBridgePort({ [NATIVE_VOICE_BRIDGE_WINDOW_KEY]: {} } as unknown as Window),
    ).toBeNull();

    const port = new FakeNativeVoicePort();
    expect(
      getNativeVoiceBridgePort({ [NATIVE_VOICE_BRIDGE_WINDOW_KEY]: port } as unknown as Window),
    ).toBe(port);
  });

  it('parses valid native state snapshots and rejects malformed messages', () => {
    expect(
      parseNativeVoiceStateMessage(
        JSON.stringify({
          type: 'state',
          state: 'live',
          agentId: ' agent-1 ',
          agentLabel: ' Refiner ',
          harness: 'claude',
          muted: true,
          error: null,
          hint: ' Waiting… ',
        }),
      ),
    ).toEqual({
      state: 'live',
      agentId: 'agent-1',
      agentLabel: 'Refiner',
      harness: 'CLAUDE',
      muted: true,
      error: null,
      hint: 'Waiting…',
    });

    expect(
      parseNativeVoiceStateMessage({
        type: 'state',
        state: 'idle',
        agentId: null,
        agentLabel: null,
        harness: null,
        muted: true,
        error: 'stale',
        hint: 'stale',
      }),
    ).toEqual({
      state: 'idle',
      agentId: null,
      agentLabel: null,
      harness: null,
      muted: false,
      error: null,
      hint: null,
    });

    for (const bad of [
      null,
      undefined,
      '',
      'not-json',
      '[]',
      '{}',
      JSON.stringify({ type: 'other', state: 'idle' }),
      JSON.stringify({ type: 'state', state: 'unknown' }),
      JSON.stringify({ type: 'state', state: 'live', agentId: null }),
      JSON.stringify({ type: 'state', state: 'connecting', agentId: '   ' }),
    ]) {
      expect(parseNativeVoiceStateMessage(bad)).toBeNull();
    }
  });
});

describe('QitsAgentVoiceService (native Kotlin WebView bridge)', () => {
  let port: FakeNativeVoicePort;
  let audioSockets: FakeAudioSocket[];
  let engines: FakeAudioEngine[];

  beforeEach(() => {
    port = new FakeNativeVoicePort();
    audioSockets = [];
    engines = [];
  });

  afterEach(() => {
    resetVoiceRuntimeLoaderForTesting();
    TestBed.resetTestingModule();
  });

  function createServiceWithBridge(
    customPort: QitsNativeVoiceBridgePort = port,
  ): QitsAgentVoiceService {
    const fakeDoc = {
      defaultView: {
        [NATIVE_VOICE_BRIDGE_WINDOW_KEY]: customPort,
      },
    } as unknown as Document;

    TestBed.configureTestingModule({
      providers: [
        { provide: DOCUMENT, useValue: fakeDoc },
        {
          provide: QITS_AUDIO_WEB_SOCKET,
          useValue: (url: string) => {
            const ws = new FakeAudioSocket(url);
            audioSockets.push(ws);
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
    return TestBed.inject(QitsAgentVoiceService);
  }

  it('delegates start, mute, agent switch, and stop to native VoiceLiveService without loading browser runtime', async () => {
    const loader = vi.fn(() => import('./voice-runtime'));
    setVoiceRuntimeLoaderForTesting(loader);

    const service = createServiceWithBridge();

    expect(service.nativeBridge).toBe(true);
    expect(service.isLoaded()).toBe(true);
    await service.ensureLoaded();
    expect(loader).not.toHaveBeenCalled();

    // Initial sync sent on construction.
    expect(port.parsedSent()).toEqual([{ type: 'sync' }]);

    // Mute while idle is a no-op.
    service.toggleMute();
    service.setMuted(true);
    expect(port.parsedSent()).toHaveLength(1);

    // Start delegates to native bridge instead of opening browser mic or WebSocket.
    await service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-1',
      agentLabel: 'Refiner',
      harness: 'CLAUDE',
      sessionOrigin: 'dock',
    });

    expect(loader).not.toHaveBeenCalled();
    expect(engines).toHaveLength(0);
    expect(audioSockets).toHaveLength(0);
    expect(service.state()).toBe('connecting');
    expect(service.active()).toBe(true);
    expect(service.activeAgentId()).toBe('agent-1');
    expect(service.activeAgentLabel()).toBe('Refiner');
    expect(service.activeHarness()).toBe('CLAUDE');
    expect(service.sessionOrigin()).toBe('dock');
    expect(port.parsedSent()[1]).toEqual({
      type: 'start',
      agentId: 'agent-1',
      agentLabel: 'Refiner',
      harness: 'CLAUDE',
    });

    // Duplicate start on same active agent is a no-op.
    await service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-1',
      agentLabel: 'Refiner',
      harness: 'CLAUDE',
      sessionOrigin: 'terminal',
    });
    expect(port.parsedSent()).toHaveLength(2);

    // Native pushes live state and hint.
    port.emit({
      type: 'state',
      state: 'live',
      agentId: 'agent-1',
      agentLabel: 'Refiner',
      harness: 'CLAUDE',
      muted: false,
      error: null,
      hint: 'Waiting for Claude audio…',
    });
    expect(service.state()).toBe('live');
    expect(service.live()).toBe(true);
    expect(service.muted()).toBe(false);
    expect(service.hint()).toBe('Waiting for Claude audio…');
    expect(service.sessionOrigin()).toBe('dock');

    // Toggle mute & explicit setMuted forward to native and reflect pushed state.
    service.toggleMute();
    expect(port.parsedSent()[2]).toEqual({ type: 'toggleMute' });
    port.emit({
      type: 'state',
      state: 'live',
      agentId: 'agent-1',
      agentLabel: 'Refiner',
      harness: 'CLAUDE',
      muted: true,
      error: null,
      hint: null,
    });
    expect(service.muted()).toBe(true);
    expect(service.hint()).toBeNull();

    service.setMuted(false);
    expect(port.parsedSent()[3]).toEqual({ type: 'setMuted', muted: false });
    port.emit({
      type: 'state',
      state: 'live',
      agentId: 'agent-1',
      agentLabel: 'Refiner',
      harness: 'CLAUDE',
      muted: false,
      error: null,
      hint: null,
    });
    expect(service.muted()).toBe(false);

    // Native transitions to reconnecting while keeping session active and mute preserved.
    port.emit({
      type: 'state',
      state: 'reconnecting',
      agentId: 'agent-1',
      agentLabel: 'Refiner',
      harness: 'CLAUDE',
      muted: true,
      error: null,
      hint: null,
    });
    expect(service.state()).toBe('reconnecting');
    expect(service.active()).toBe(true);
    expect(service.live()).toBe(false);
    expect(service.muted()).toBe(true);
    expect(service.activeAgentId()).toBe('agent-1');

    // Switching agents delegates start for the new agent.
    await service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'agent-2',
      agentLabel: 'Ad Hoc',
      harness: 'AGY',
      sessionOrigin: 'terminal',
    });
    expect(port.parsedSent()[4]).toEqual({
      type: 'start',
      agentId: 'agent-2',
      agentLabel: 'Ad Hoc',
      harness: 'AGY',
    });
    expect(service.activeAgentId()).toBe('agent-2');
    expect(service.sessionOrigin()).toBe('terminal');

    // Stop delegates to native with sendStopCommand and resets signals.
    service.stop({ sendStopCommand: true });
    expect(port.parsedSent()[5]).toEqual({ type: 'stop', sendStopCommand: true });
    expect(service.state()).toBe('idle');
    expect(service.active()).toBe(false);
    expect(service.activeAgentId()).toBeNull();
    expect(service.lastAgentId()).toBeNull();
  });

  it('syncs native-initiated calls, errors, ignores malformed payloads, and detaches cleanly on destroy without stopping native service', () => {
    const service = createServiceWithBridge();

    // Native already running a call started from the Agents tab.
    port.emit({
      type: 'state',
      state: 'live',
      agentId: 'native-agent',
      agentLabel: 'Native Worker',
      harness: 'AGY',
      muted: false,
      error: null,
      hint: null,
    });
    expect(service.live()).toBe(true);
    expect(service.activeAgentId()).toBe('native-agent');
    expect(service.activeAgentLabel()).toBe('Native Worker');
    expect(service.activeHarness()).toBe('AGY');
    expect(service.sessionOrigin()).toBeNull();

    // Malformed payloads are ignored safely without disturbing live state.
    port.emit('not-json');
    port.emit({ type: 'unknown', state: 'idle' });
    port.emit({ type: 'state', state: 'live', agentId: null });
    expect(service.live()).toBe(true);
    expect(service.activeAgentId()).toBe('native-agent');

    // Native error propagates and preserves lastAgentId.
    port.emit({
      type: 'state',
      state: 'error',
      agentId: 'native-agent',
      agentLabel: 'Native Worker',
      harness: 'AGY',
      muted: false,
      error: 'Microphone permission is required.',
      hint: null,
    });
    expect(service.state()).toBe('error');
    expect(service.active()).toBe(false);
    expect(service.error()).toBe('Microphone permission is required.');
    expect(service.lastAgentId()).toBe('native-agent');

    // Native resumes live before Angular destroys the service.
    port.emit({
      type: 'state',
      state: 'live',
      agentId: 'native-agent',
      agentLabel: 'Native Worker',
      harness: 'AGY',
      muted: false,
      error: null,
      hint: null,
    });
    expect(port.listeners.size).toBe(1);
    const sentCountBeforeDestroy = port.sent.length;

    // Destroy unsubscribes listener without posting stop to kill the foreground service.
    TestBed.resetTestingModule();
    expect(port.listeners.size).toBe(0);
    expect(port.sent.length).toBe(sentCountBeforeDestroy);
  });

  it('supports onmessage-only bridge ports and surfaces an error if postMessage throws', async () => {
    const sent: string[] = [];
    let throwOnPost = false;
    const onMessagePort: QitsNativeVoiceBridgePort = {
      postMessage(message: string) {
        if (throwOnPost) throw new Error('gone');
        sent.push(message);
      },
      onmessage: null,
    };

    const service = createServiceWithBridge(onMessagePort);
    expect(sent).toEqual([JSON.stringify({ type: 'sync' })]);

    onMessagePort.onmessage?.({
      data: JSON.stringify({
        type: 'state',
        state: 'live',
        agentId: 'om-1',
        agentLabel: 'OnMessage Agent',
        harness: 'AGY',
        muted: false,
        error: null,
        hint: null,
      }),
    });
    expect(service.live()).toBe(true);
    expect(service.activeAgentId()).toBe('om-1');

    throwOnPost = true;
    await service.start({
      workspacesOrigin: 'https://workspaces.qits.example.org',
      agentId: 'om-2',
      agentLabel: 'Broken',
      harness: 'AGY',
      sessionOrigin: 'dock',
    });
    expect(service.state()).toBe('error');
    expect(service.error()).toBe('Could not reach native Voice Live service.');
    expect(service.lastAgentId()).toBe('om-2');

    TestBed.resetTestingModule();
    expect(onMessagePort.onmessage).toBeNull();
  });

  it('does not touch window bridge on SSR and keeps regular browser mode when bridge is absent', () => {
    const fakeDoc = {
      defaultView: {
        [NATIVE_VOICE_BRIDGE_WINDOW_KEY]: port,
      },
    } as unknown as Document;

    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: 'server' },
        { provide: DOCUMENT, useValue: fakeDoc },
      ],
    });
    const ssrService = TestBed.inject(QitsAgentVoiceService);
    expect(ssrService.nativeBridge).toBe(false);
    expect(ssrService.isLoaded()).toBe(false);
    expect(port.sent).toHaveLength(0);
    expect(port.listeners.size).toBe(0);
  });
});
