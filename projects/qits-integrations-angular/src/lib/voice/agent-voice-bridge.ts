import { computed, signal, type Signal } from '@angular/core';
import { SpanStatusCode, trace, type Attributes } from '@opentelemetry/api';
import { WEB_SOCKET_OPEN } from '../sign-in/bearer-web-socket';
import {
  AgentAudioError,
  type AgentAudioEngine,
  type AgentAudioEngineFactory,
} from './agent-audio-engine';
import {
  AUDIO_FRAME_CLOSE,
  AUDIO_FRAME_DATA,
  AUDIO_FRAME_OPEN,
  AUDIO_FRAME_RESET,
  AUDIO_MAX_CONCURRENT_STREAMS,
  decodeOuterFrame,
  encodeMicwireErr,
  encodeMicwireOk,
  encodeOuterDataChunks,
  encodeOuterReset,
  matchesMicwirePrefix,
  MicwireSpeakerParser,
} from './audio-bridge-protocol';
import type {
  AudioWebSocketFactory,
  AudioWebSocketLike,
  VoiceBridgeState,
  VoiceLiveHarness,
} from './voice-tokens';

export type { VoiceBridgeState, VoiceLiveHarness } from './voice-tokens';

export function isVoiceLiveHarness(
  harness: string | null | undefined,
): harness is VoiceLiveHarness {
  return harness === 'AGY' || harness === 'CLAUDE';
}

export interface VoiceLiveCommands {
  readonly start: string;
  readonly stop: string;
  readonly noOpenHint: string;
}

/** Delay after `OPEN(streamID)` before classifying a silent stream as microphone capture. */
export const MIC_CLASSIFICATION_DELAY_MS = 150;

/** Wait after entering `live` before hinting that the voice slash command may not have reached the prompt. */
export const NO_OPEN_HINT_DELAY_MS = 5_000;

/**
 * Bounded reconnect backoff schedule for unexpected Voice Live audio WebSocket drops (qits-6189):
 * immediate (`0 ms`), then `500 ms -> 1 s -> 2 s -> 4 s -> 4 s` (`11.5 s` cumulative backoff).
 */
export const VOICE_RECONNECT_BACKOFF_MS: readonly number[] = [0, 500, 1_000, 2_000, 4_000, 4_000];

export const SUPERSEDED_ERROR = 'Voice audio was taken over by another session.';
export const AGENT_REMOVED_ERROR = 'Voice audio ended because the agent is no longer available.';
export const MIC_DISCONNECTED_ERROR = 'Microphone disconnected unexpectedly.';
export const NO_OPEN_HINT =
  'Waiting for Antigravity audio… If a menu or compose box is open, close it or run /voice live.';
export const CLAUDE_NO_OPEN_HINT =
  'Waiting for Claude audio… If a menu or compose box is open, close it or run /voice call.';

/** Close classification for `/workspaces/agent/{agentId}/audio` WebSocket disconnects (qits-6189). */
export type AudioCloseClassification =
  'superseded' | 'agent-removed' | 'clean' | 'permanent-error' | 'retryable';

/**
 * Non-retryable WebSocket close codes representing permanent auth/missing-agent/policy failures
 * (`401`/`403`/`404`, RFC 6455 `1008` policy violation, and `40xx`/`44xx` application mappings).
 */
const PERMANENT_CLOSE_CODES: ReadonlySet<number> = new Set([
  401, 403, 404, 1008, 4001, 4003, 4004, 4401, 4403, 4404,
]);

/**
 * Classifies a WebSocket `CloseEvent` from `/workspaces/agent/{agentId}/audio` against the server
 * and daemon close semantics (`qits-workspace-godaemon` `audio_bridge.go` & `qits-workspaces-goservice`):
 * - `1000 "superseded"` -> non-retryable (`'superseded'`)
 * - `1001 "agent removed"` -> non-retryable (`'agent-removed'`)
 * - `401`/`403`/`404`/`1008`/`4001`/`4003`/`4004`/`4401`/`4403`/`4404` -> non-retryable (`'permanent-error'`)
 * - `1000` without error -> non-retryable (`'clean'`)
 * - Everything else (`1006`, `1001` rolling-deploy/proxy/ping closes, `1011`..`1014`, etc.) -> `'retryable'`
 */
export function classifyAudioSocketClose(
  event: Pick<CloseEvent, 'code' | 'reason'>,
  hadError: boolean,
): AudioCloseClassification {
  const code = event.code;
  const reason = (event.reason ?? '').trim();

  if (code === 1000 && reason === 'superseded') {
    return 'superseded';
  }
  if (code === 1001 && reason === 'agent removed') {
    return 'agent-removed';
  }
  if (PERMANENT_CLOSE_CODES.has(code)) {
    return 'permanent-error';
  }
  if (code === 1000 && !hadError) {
    return 'clean';
  }
  return 'retryable';
}

export function voiceLiveCommands(harness: VoiceLiveHarness = 'AGY'): VoiceLiveCommands {
  if (harness === 'CLAUDE') {
    return {
      start: '/voice call\r',
      stop: '/voice hangup\r',
      noOpenHint: CLAUDE_NO_OPEN_HINT,
    };
  }
  return {
    start: '/voice live\r',
    stop: '/voice stop\r',
    noOpenHint: NO_OPEN_HINT,
  };
}

/**
 * The agent's multiplexed binary audio bridge socket (qits-6044, qits-6046, qits-6140):
 * `wss://workspaces.qits.<domain>/workspaces/agent/<agent id>/audio`.
 */
export function agentAudioSocketUrl(workspacesOrigin: string, agentId: string): string {
  const normalized = workspacesOrigin.replace(/\/+$/, '');
  const wsOrigin = normalized.replace(/^http(s?):/i, 'ws$1:');
  return `${wsOrigin}/workspaces/agent/${encodeURIComponent(agentId)}/audio`;
}

/** OpenTelemetry tracer name used for caught Voice Live audio / WebSocket error spans. */
export const VOICE_LIVE_TRACER_NAME = 'voice-live';

interface StreamEntry {
  mode: 'pending' | 'mic' | 'speaker';
  timer: ReturnType<typeof setTimeout> | null;
  probeBuffer: Uint8Array;
  parser: MicwireSpeakerParser | null;
  sampleRate: number;
}

export interface VoiceBridgeStartOptions {
  readonly workspacesOrigin: string;
  readonly agentId: string;
  readonly sendTerminalInput: (data: string) => void;
  readonly harness?: VoiceLiveHarness;
}

export interface VoiceBridgeStopOptions {
  readonly sendStopCommand?: boolean;
  readonly sendTerminalInput?: (data: string) => void;
}

/**
 * Browser-side multiplexed audio bridge and Voice Live session state machine (qits-6046, qits-6089,
 * qits-6140).
 *
 * Bridges {@link AgentAudioEngine} (browser mic + Web Audio speaker) to
 * `WS /workspaces/agent/{agentId}/audio` (`qits-6044`) using the outer 5-byte big-endian
 * multiplexed framing and inner `micwire` (`JETSKI-AUDIO/1`) speaker/mic protocols for
 * Antigravity (`AGY`: `/voice live\r` / `/voice stop\r`) and Claude (`CLAUDE`: `/voice call\r` /
 * `/voice hangup\r`), with microphone mute/unmute gating both `MediaStreamTrack.enabled` and
 * outgoing mic frames.
 */
export class AgentVoiceBridge {
  private readonly _state = signal<VoiceBridgeState>('idle');
  private readonly _error = signal<string | null>(null);
  private readonly _hint = signal<string | null>(null);
  private readonly _muted = signal(false);

  readonly state: Signal<VoiceBridgeState> = this._state.asReadonly();
  readonly error: Signal<string | null> = this._error.asReadonly();
  readonly hint: Signal<string | null> = this._hint.asReadonly();
  readonly muted: Signal<boolean> = this._muted.asReadonly();
  readonly active = computed(
    () =>
      this._state() === 'requesting-mic' ||
      this._state() === 'connecting' ||
      this._state() === 'reconnecting' ||
      this._state() === 'live',
  );
  readonly live = computed(() => this._state() === 'live');

  private sessionGen = 0;
  private engine: AgentAudioEngine | null = null;
  private ws: AudioWebSocketLike | null = null;
  private audioUrl: string | null = null;
  private sendTerminalInput: ((data: string) => void) | null = null;
  private activeCommands: VoiceLiveCommands = voiceLiveCommands('AGY');
  private readonly streams = new Map<number, StreamEntry>();
  private noOpenTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private hasBeenLive = false;
  private sawOpen = false;
  private sawSocketError = false;
  private messageQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly openAudioSocket: AudioWebSocketFactory,
    private readonly createAudioEngine: AgentAudioEngineFactory,
  ) {}

  /**
   * Starts Voice Live: synchronously unlocks `AudioContext` inside the user click gesture,
   * requests microphone capture, opens `/workspaces/agent/{agentId}/audio`, and sends
   * the harness voice start command (`/voice live\r` for `AGY`, `/voice call\r` for `CLAUDE`)
   * once connected.
   */
  async start(options: VoiceBridgeStartOptions): Promise<void> {
    if (this.active()) return;

    const gen = ++this.sessionGen;
    const commands = voiceLiveCommands(options.harness);
    this._error.set(null);
    this._hint.set(null);
    this._muted.set(false);
    this.hasBeenLive = false;
    this.sawOpen = false;
    this.sawSocketError = false;
    this.reconnectAttempt = 0;
    this.clearReconnectTimer();
    this.sendTerminalInput = options.sendTerminalInput;
    this.activeCommands = commands;
    this.audioUrl = agentAudioSocketUrl(options.workspacesOrigin, options.agentId);

    const engine = this.createAudioEngine();
    this.engine = engine;
    try {
      // Unlock/resume AudioContext synchronously within the click gesture.
      engine.unlock();
    } catch (error) {
      const message = errorMessage(error, 'Voice Live is not supported in this browser.');
      recordVoiceError({ stage: 'unlock', message, error });
      this.cleanupResources();
      this.fail(gen, message);
      return;
    }

    this._state.set('requesting-mic');
    try {
      await engine.startCapture(
        (pcmChunk) => this.handleMicChunk(gen, pcmChunk),
        () => this.handleMicEnded(gen),
      );
    } catch (error) {
      if (gen !== this.sessionGen) {
        engine.dispose();
        return;
      }
      const message = errorMessage(error, 'Could not start microphone capture.');
      recordVoiceError({ stage: 'capture', message, error });
      this.cleanupResources();
      this.fail(gen, message);
      return;
    }

    if (gen !== this.sessionGen) {
      engine.dispose();
      return;
    }

    this._state.set('connecting');
    this.openSocket(gen, false);
  }

  /**
   * Toggles microphone mute without interrupting speaker playback or closing sockets: gates both
   * `engine.setMuted(muted)` and outgoing mic PCM frames so zero mic audio is transmitted while
   * muted.
   */
  setMuted(muted: boolean): void {
    if (!this.active()) return;
    if (this._muted() === muted) return;
    this._muted.set(muted);
    this.engine?.setMuted?.(muted);
  }

  /**
   * Stops Voice Live, releasing microphone tracks, speaker playback, AudioContext, and closing
   * the audio bridge WebSocket. When `sendStopCommand` is true and the bridge has reached `live`
   * (including while `reconnecting`), emits the harness voice stop command (`/voice stop\r` for
   * `AGY`, `/voice hangup\r` for `CLAUDE`) before closing.
   */
  stop(options?: VoiceBridgeStopOptions): void {
    const send = options?.sendTerminalInput ?? this.sendTerminalInput;
    const shouldSendStop = Boolean(options?.sendStopCommand) && this.hasBeenLive && send !== null;
    const stopCommand = this.activeCommands.stop;

    this.sessionGen++;
    if (shouldSendStop && send) {
      invokeBestEffort(send, stopCommand);
    }
    this.cleanupResources();
    this._error.set(null);
    this._hint.set(null);
    this._state.set('idle');
  }

  private openSocket(gen: number, isReconnect: boolean): void {
    if (gen !== this.sessionGen || !this.audioUrl) return;
    this.sawSocketError = false;
    this.detachSocket(false);

    let socket: AudioWebSocketLike;
    try {
      socket = this.openAudioSocket(this.audioUrl);
      socket.binaryType = 'arraybuffer';
    } catch (error) {
      if (isReconnect) {
        this.scheduleReconnectOrFail(gen, {
          stage: this.hasBeenLive ? 'ws-close' : 'ws-connect',
          message: this.hasBeenLive
            ? 'Voice audio connection closed unexpectedly.'
            : 'Could not connect voice audio for this agent.',
          error,
        });
        return;
      }
      const message = errorMessage(error, 'Could not open voice audio connection.');
      recordVoiceError({ stage: 'ws-open', errorKind: 'ws-failed', message, error });
      this.cleanupResources(true);
      this.fail(gen, message);
      return;
    }

    this.ws = socket;
    socket.onopen = () => {
      if (gen !== this.sessionGen || this.ws !== socket) {
        try {
          socket.close(1000, 'stale');
        } catch {
          // Ignore stale close error.
        }
        return;
      }
      this.clearReconnectTimer();
      this.reconnectAttempt = 0;
      this.sawSocketError = false;
      const firstOpen = !this.hasBeenLive;
      this.hasBeenLive = true;
      this._state.set('live');

      if (firstOpen) {
        const commands = this.activeCommands;
        invokeBestEffort(this.sendTerminalInput, commands.start);
        this.noOpenTimer = setTimeout(() => {
          this.noOpenTimer = null;
          if (gen === this.sessionGen && this._state() === 'live' && !this.sawOpen) {
            this._hint.set(commands.noOpenHint);
          }
        }, NO_OPEN_HINT_DELAY_MS);
      }
    };

    socket.onmessage = (event) => {
      if (gen !== this.sessionGen || this.ws !== socket) return;
      const data = event.data;
      if (data instanceof ArrayBuffer) {
        this.handleBinaryFrame(gen, new Uint8Array(data));
      } else if (data instanceof Uint8Array) {
        this.handleBinaryFrame(gen, data);
      } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
        this.messageQueue = this.messageQueue.then(async () => {
          if (gen !== this.sessionGen || this.ws !== socket) return;
          const buf = await data.arrayBuffer();
          if (gen !== this.sessionGen || this.ws !== socket) return;
          this.handleBinaryFrame(gen, new Uint8Array(buf));
        });
      }
    };

    socket.onerror = () => {
      if (gen !== this.sessionGen || this.ws !== socket) return;
      this.sawSocketError = true;
    };

    socket.onclose = (event) => {
      if (gen !== this.sessionGen || this.ws !== socket) return;
      const hadError = this.sawSocketError;
      this.detachSocket(false);
      this.handleSocketClose(gen, event, hadError);
    };
  }

  private handleSocketClose(gen: number, event: CloseEvent, hadError: boolean): void {
    const classification = classifyAudioSocketClose(event, hadError);

    if (classification === 'superseded') {
      this.sessionGen++;
      this.cleanupResources(true);
      this._error.set(SUPERSEDED_ERROR);
      this._hint.set(null);
      this._state.set('error');
      return;
    }

    if (classification === 'agent-removed') {
      const wasLive = this.hasBeenLive;
      this.sessionGen++;
      recordVoiceError({
        stage: wasLive ? 'ws-close' : 'ws-connect',
        errorKind: 'ws-failed',
        wsCloseCode: event.code,
        message: AGENT_REMOVED_ERROR,
      });
      this.cleanupResources(true);
      this._error.set(AGENT_REMOVED_ERROR);
      this._hint.set(null);
      this._state.set('error');
      return;
    }

    if (classification === 'permanent-error') {
      const wasLive = this.hasBeenLive;
      const message = wasLive
        ? 'Voice audio connection closed unexpectedly.'
        : 'Could not connect voice audio for this agent.';
      this.sessionGen++;
      recordVoiceError({
        stage: wasLive ? 'ws-close' : 'ws-connect',
        errorKind: 'ws-failed',
        wsCloseCode: event.code,
        message,
      });
      this.cleanupResources(true);
      this._error.set(message);
      this._hint.set(null);
      this._state.set('error');
      return;
    }

    if (classification === 'clean') {
      const wasLive = this.hasBeenLive;
      this.sessionGen++;
      if (!wasLive) {
        const message = 'Could not connect voice audio for this agent.';
        recordVoiceError({
          stage: 'ws-connect',
          errorKind: 'ws-failed',
          wsCloseCode: event.code,
          message,
        });
        this.cleanupResources(true);
        this._error.set(message);
        this._hint.set(null);
        this._state.set('error');
        return;
      }
      this.cleanupResources(true);
      this._error.set(null);
      this._hint.set(null);
      this._state.set('idle');
      return;
    }

    this.scheduleReconnectOrFail(gen, {
      stage: this.hasBeenLive ? 'ws-close' : 'ws-connect',
      wsCloseCode: event.code,
      message: this.hasBeenLive
        ? 'Voice audio connection closed unexpectedly.'
        : 'Could not connect voice audio for this agent.',
    });
  }

  private scheduleReconnectOrFail(
    gen: number,
    failure: {
      readonly stage: string;
      readonly message: string;
      readonly wsCloseCode?: number;
      readonly error?: unknown;
    },
  ): void {
    if (gen !== this.sessionGen) return;

    // Reset per-connection multiplexed streams and stale speaker buffers while keeping mic open.
    this.clearStreamsAndTimersForReconnect();

    const delayMs = VOICE_RECONNECT_BACKOFF_MS[this.reconnectAttempt];
    if (delayMs === undefined) {
      this.sessionGen++;
      recordVoiceError({
        stage: failure.stage,
        errorKind: 'ws-failed',
        wsCloseCode: failure.wsCloseCode,
        message: failure.message,
        error: failure.error,
      });
      this.cleanupResources(true);
      this._error.set(failure.message);
      this._hint.set(null);
      this._state.set('error');
      return;
    }

    this.reconnectAttempt++;
    this._hint.set(null);
    this._state.set('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (gen !== this.sessionGen) return;
      this.openSocket(gen, true);
    }, delayMs);
  }

  private handleMicEnded(gen: number): void {
    if (gen !== this.sessionGen) return;
    const state = this._state();
    if (state !== 'connecting' && state !== 'reconnecting' && state !== 'live') return;
    this.sessionGen++;
    recordVoiceError({
      stage: 'capture',
      errorKind: 'mic-failed',
      message: MIC_DISCONNECTED_ERROR,
    });
    this.cleanupResources(true);
    this._error.set(MIC_DISCONNECTED_ERROR);
    this._hint.set(null);
    this._state.set('error');
  }

  private handleMicChunk(gen: number, pcmChunk: Uint8Array): void {
    if (this._muted()) return;
    if (gen !== this.sessionGen || !this.ws || this.ws.readyState !== WEB_SOCKET_OPEN) return;
    if (pcmChunk.byteLength === 0) return;
    for (const [streamId, stream] of this.streams) {
      if (stream.mode !== 'mic') continue;
      for (const frame of encodeOuterDataChunks(streamId, pcmChunk)) {
        this.sendSocketFrame(frame);
      }
    }
  }

  private handleBinaryFrame(gen: number, raw: Uint8Array): void {
    if (gen !== this.sessionGen) return;
    const frame = decodeOuterFrame(raw);
    if (!frame) return;

    switch (frame.kind) {
      case AUDIO_FRAME_OPEN:
        this.onStreamOpen(gen, frame.streamId);
        break;
      case AUDIO_FRAME_DATA:
        this.onStreamData(frame.streamId, frame.payload);
        break;
      case AUDIO_FRAME_CLOSE:
        this.removeStream(frame.streamId, false);
        break;
      case AUDIO_FRAME_RESET:
        this.removeStream(frame.streamId, true);
        break;
    }
  }

  private onStreamOpen(gen: number, streamId: number): void {
    this.sawOpen = true;
    this.clearNoOpenTimer();
    this._hint.set(null);

    if (this.streams.has(streamId)) {
      this.removeStream(streamId, false);
    }
    if (this.streams.size >= AUDIO_MAX_CONCURRENT_STREAMS) {
      this.sendSocketFrame(encodeOuterReset(streamId, 'too many concurrent audio streams'));
      return;
    }

    const entry: StreamEntry = {
      mode: 'pending',
      timer: null,
      probeBuffer: new Uint8Array(0),
      parser: null,
      sampleRate: 24_000,
    };
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (gen !== this.sessionGen) return;
      if (this.streams.get(streamId) === entry && entry.mode === 'pending') {
        entry.mode = 'mic';
      }
    }, MIC_CLASSIFICATION_DELAY_MS);
    this.streams.set(streamId, entry);
  }

  private onStreamData(streamId: number, payload: Uint8Array): void {
    const entry = this.streams.get(streamId);
    if (!entry || payload.byteLength === 0) return;

    if (entry.mode === 'speaker') {
      this.feedSpeaker(streamId, entry, payload);
      return;
    }

    // Both `pending` and `mic` (jitter safety!) watch incoming bytes from `agy` for the
    // `JETSKI-AUDIO/1 ` speaker hello line; `agy` never writes bytes on a microphone stream.
    entry.probeBuffer = concatBytes(entry.probeBuffer, payload);
    const match = matchesMicwirePrefix(entry.probeBuffer);
    if (match === 'partial') {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      return;
    }
    if (match === 'match') {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      entry.mode = 'speaker';
      entry.parser = new MicwireSpeakerParser();
      const buffered = entry.probeBuffer;
      entry.probeBuffer = new Uint8Array(0);
      this.feedSpeaker(streamId, entry, buffered);
      return;
    }

    // Unexpected non-micwire bytes from `agy`: abort this stream cleanly.
    recordVoiceError({
      stage: 'speaker-protocol',
      errorKind: 'playback-failed',
      message: 'invalid speaker hello',
    });
    this.replyErrAndReset(streamId, 'invalid speaker hello');
  }

  private feedSpeaker(streamId: number, entry: StreamEntry, bytes: Uint8Array): void {
    const parser = entry.parser;
    if (!parser) return;
    const events = parser.push(bytes);
    for (const event of events) {
      if (!this.streams.has(streamId)) return;
      switch (event.type) {
        case 'hello':
          entry.sampleRate = event.rate;
          this.sendStreamData(streamId, encodeMicwireOk());
          break;
        case 'audio':
          try {
            this.engine?.playPcm(event.samples, entry.sampleRate);
          } catch (error) {
            const message = errorMessage(error, 'playback error');
            recordVoiceError({
              stage: 'playback',
              errorKind: 'playback-failed',
              message,
              error,
            });
            this.replyErrAndReset(streamId, message);
            return;
          }
          break;
        case 'clear':
          this.engine?.clearPlayback();
          break;
        case 'error':
          recordVoiceError({
            stage: 'speaker-protocol',
            errorKind: 'playback-failed',
            message: event.reason,
          });
          this.replyErrAndReset(streamId, event.reason);
          return;
      }
    }
  }

  private replyErrAndReset(streamId: number, reason: string): void {
    this.sendStreamData(streamId, encodeMicwireErr(reason));
    this.sendSocketFrame(encodeOuterReset(streamId, reason));
    this.removeStream(streamId, true);
  }

  private sendStreamData(streamId: number, bytes: Uint8Array): void {
    for (const frame of encodeOuterDataChunks(streamId, bytes)) {
      this.sendSocketFrame(frame);
    }
  }

  private sendSocketFrame(frame: Uint8Array<ArrayBuffer>): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WEB_SOCKET_OPEN) return;
    try {
      ws.send(frame);
    } catch {
      // Socket closed concurrently; onclose handles cleanup.
    }
  }

  private removeStream(streamId: number, clearAudio: boolean): void {
    const entry = this.streams.get(streamId);
    if (!entry) return;
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.streams.delete(streamId);
    if (clearAudio && entry.mode === 'speaker') {
      this.engine?.clearPlayback();
    }
  }

  private clearNoOpenTimer(): void {
    if (this.noOpenTimer !== null) {
      clearTimeout(this.noOpenTimer);
      this.noOpenTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearStreamsAndTimersForReconnect(): void {
    this.clearNoOpenTimer();
    this.clearReconnectTimer();
    for (const entry of this.streams.values()) {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
    }
    this.streams.clear();
    this.engine?.clearPlayback();
  }

  private detachSocket(closeSocket: boolean): void {
    if (!this.ws) return;
    const socket = this.ws;
    this.ws = null;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    if (closeSocket) {
      try {
        socket.close(1000, 'stopped');
      } catch {
        // Ignore close errors during teardown.
      }
    }
  }

  private fail(gen: number, message: string): void {
    if (gen !== this.sessionGen) return;
    this._error.set(message);
    this._hint.set(null);
    this._state.set('error');
  }

  private cleanupResources(playDisconnectCue = false): void {
    this.clearNoOpenTimer();
    this.clearReconnectTimer();
    for (const entry of this.streams.values()) {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
    }
    this.streams.clear();
    this.audioUrl = null;
    this.sendTerminalInput = null;
    this.activeCommands = voiceLiveCommands('AGY');
    this.reconnectAttempt = 0;
    this.hasBeenLive = false;
    this._muted.set(false);

    this.detachSocket(true);

    if (this.engine) {
      const engine = this.engine;
      this.engine = null;
      if (playDisconnectCue) {
        try {
          engine.playDisconnectCue?.();
        } catch {
          // Disconnect cue must never interfere with teardown.
        }
      }
      engine.dispose();
    }
  }
}

function invokeBestEffort(send: ((data: string) => void) | null, command: string): void {
  if (!send) return;
  try {
    send(command);
  } catch {
    // Best-effort terminal input.
  }
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.byteLength === 0) return b.slice();
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof AgentAudioError && error.message) return error.message;
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

interface VoiceErrorTelemetry {
  readonly stage: string;
  readonly message: string;
  readonly error?: unknown;
  readonly errorKind?: string;
  readonly wsCloseCode?: number;
}

function redactTelemetrySecrets(text: string): string {
  return text
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bqits-bearer\.[A-Za-z0-9._-]+/gi, 'qits-bearer.[REDACTED]')
    .replace(
      /((?:[?&]|\b)(?:access_token|token|auth|authorization|bearer|secret)=)[^&\s]+/gi,
      '$1[REDACTED]',
    );
}

function extractTelemetryErrorName(error: unknown): string | undefined {
  if (error instanceof AgentAudioError && error.errorName) return error.errorName;
  if (error instanceof Error && error.name) return error.name.slice(0, 60);
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const raw = (error as { name: unknown }).name;
    if (typeof raw === 'string' && raw.trim()) return raw.trim().slice(0, 60);
  }
  return undefined;
}

function recordVoiceError(options: VoiceErrorTelemetry): void {
  try {
    const audioErr = options.error instanceof AgentAudioError ? options.error : null;
    const stage = audioErr?.stage ?? options.stage;
    const errorKind = audioErr?.kind ?? options.errorKind;
    const errorName = extractTelemetryErrorName(options.error);
    const safeMessage = redactTelemetrySecrets(options.message);

    const attributes: Attributes = {
      'voice.stage': stage,
    };
    if (errorKind) attributes['voice.error_kind'] = errorKind;
    if (errorName) attributes['voice.error_name'] = errorName;
    if (audioErr?.fallbackAttempted !== undefined) {
      attributes['voice.fallback_attempted'] = audioErr.fallbackAttempted;
    }
    if (options.wsCloseCode !== undefined) {
      attributes['voice.ws_close_code'] = options.wsCloseCode;
    }

    const span = trace.getTracer(VOICE_LIVE_TRACER_NAME).startSpan(`voice-live.${stage}`, {
      attributes,
    });
    try {
      const exception: { name: string; message: string; stack?: string } = {
        name: errorName ?? 'VoiceLiveError',
        message: safeMessage,
      };
      if (options.error instanceof Error && typeof options.error.stack === 'string') {
        exception.stack = redactTelemetrySecrets(options.error.stack);
      }
      span.recordException(exception);
      span.setStatus({ code: SpanStatusCode.ERROR, message: safeMessage });
    } finally {
      span.end();
    }
  } catch {
    // Telemetry must never interfere with Voice Live error handling.
  }
}
