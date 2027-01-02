import { InjectionToken } from '@angular/core';

/** Lifecycle state of a browser Voice Live session. */
export type VoiceBridgeState =
  'idle' | 'requesting-mic' | 'connecting' | 'reconnecting' | 'live' | 'error';

/** Supported Voice Live agent harnesses. */
export type VoiceLiveHarness = 'AGY' | 'CLAUDE';

/** Categorized audio setup/runtime error surfaced by {@link AgentAudioEngine}. */
export type AgentAudioErrorKind =
  'unsupported' | 'mic-denied' | 'mic-not-found' | 'mic-failed' | 'playback-failed';

export interface AgentAudioErrorDetails {
  /** Sanitized browser/DOMException error name (e.g. `NotReadableError`). */
  readonly errorName?: string;
  /** Whether `startCapture` retried with plain `{ audio: true }` constraints. */
  readonly fallbackAttempted?: boolean;
  /** Voice Live audio stage where the failure occurred. */
  readonly stage?: string;
  /** Underlying caught error, if any. */
  readonly cause?: unknown;
}

export interface ClassifyMediaErrorOptions {
  readonly fallbackAttempted?: boolean;
}

/** Browser microphone capture + speaker PCM playback engine for one Voice Live session. */
export interface AgentAudioEngine {
  /**
   * Creates and resumes the shared `AudioContext` synchronously inside the button click gesture
   * so autoplay policies allow immediate speaker playback.
   */
  unlock(): void;
  /**
   * Acquires the browser microphone and starts streaming 16 kHz mono s16le PCM chunks.
   * When provided, `onEnded` is invoked at most once if a captured microphone track ends
   * unexpectedly while capture is active (never on deliberate `dispose()`).
   */
  startCapture(onChunk: (pcm16kS16Le: Uint8Array) => void, onEnded?: () => void): Promise<void>;
  /** Toggles microphone capture mute without tearing down `AudioContext` or speaker playback. */
  setMuted?(muted: boolean): void;
  /** Schedules mono Float32 PCM samples at `sampleRate` Hz for gapless Web Audio playback. */
  playPcm(samples: Float32Array, sampleRate: number): void;
  /** Immediately stops and disconnects all queued/playing speaker audio (barge-in clear). */
  clearPlayback(): void;
  /**
   * Immediately stops speaker playback and microphone capture, then plays a short synthesized
   * disconnect audio cue on the unlocked `AudioContext` before closing it.
   */
  playDisconnectCue?(): void;
  /** Releases microphone tracks, disconnects audio graph nodes, and closes the `AudioContext`. */
  dispose(): void;
}

export type AgentAudioEngineFactory = () => AgentAudioEngine;

/**
 * Binary WebSocket seam for the agent voice audio bridge (qits-6046, qits-6140). `WebSocketLike` /
 * `BearerWebSocket` only forwards string frames and does not set `binaryType` on its
 * asynchronously constructed browser `WebSocket`, so the audio bridge uses this binary-aware
 * socket factory instead.
 */
export interface AudioWebSocketLike {
  readonly url: string;
  binaryType: BinaryType;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  readonly readyState: number;
  send(data: BufferSource): void;
  close(code?: number, reason?: string): void;
}

/** Opens a binary WebSocket at an absolute `ws://` or `wss://` URL. */
export type AudioWebSocketFactory = (url: string, protocols?: string[]) => AudioWebSocketLike;

/**
 * Optional override token for {@link AgentAudioEngine}, overridden in jsdom/browser specs.
 *
 * Intentionally factory-less so importing it from `@qits/angular` never pulls
 * `BrowserAgentAudioEngine` or the AudioWorklet/PCM resampler into the eager main bundle
 * (qits-6144). When not provided, the lazy voice runtime constructs `BrowserAgentAudioEngine`.
 */
export const QITS_AGENT_AUDIO_ENGINE_FACTORY = new InjectionToken<AgentAudioEngineFactory>(
  'QITS_AGENT_AUDIO_ENGINE_FACTORY',
);

/** Alias of {@link QITS_AGENT_AUDIO_ENGINE_FACTORY} for consumers migrating from app-local tokens. */
export const AGENT_AUDIO_ENGINE_FACTORY = QITS_AGENT_AUDIO_ENGINE_FACTORY;

/**
 * Optional override token for binary agent audio bridge WebSockets (qits-6046, qits-6140,
 * qits-6144).
 *
 * Intentionally factory-less so importing it from `@qits/angular` never pulls
 * `BearerBinaryWebSocket` into the eager main bundle. When not provided, the lazy voice runtime
 * constructs the default bearer-authenticated binary socket factory when `provideQitsBearerSignIn`
 * is active, or falls back to native `WebSocket`.
 */
export const QITS_AUDIO_WEB_SOCKET = new InjectionToken<AudioWebSocketFactory>(
  'QITS_AUDIO_WEB_SOCKET',
);

/**
 * Optional override token for the Agents popover start/create status poll interval in milliseconds
 * (qits-6151). Defaults to `2000` inside the lazy popover when not provided.
 *
 * Intentionally factory-less so importing it from `@qits/angular` never pulls popover code into
 * the eager main bundle.
 */
export const QITS_AGENTS_POLL_INTERVAL_MS = new InjectionToken<number>(
  'QITS_AGENTS_POLL_INTERVAL_MS',
);
