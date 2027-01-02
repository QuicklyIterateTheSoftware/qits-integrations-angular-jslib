import type { VoiceLiveHarness } from './voice-tokens';

/**
 * Window property exposed strictly to the trusted `https://qits.<domain>` landing origin by
 * Android's `WebViewCompat.addWebMessageListener` (`WebVoiceBridge.JS_OBJECT_NAME`, qits-6182).
 */
export const NATIVE_VOICE_BRIDGE_WINDOW_KEY = '__qitsNativeVoice';

/** Minimal shape of the Android WebView `WebMessageListener` object injected on `window`. */
export interface QitsNativeVoiceBridgePort {
  postMessage(message: string): void;
  addEventListener?(type: 'message', listener: (event: { readonly data?: unknown }) => void): void;
  removeEventListener?(
    type: 'message',
    listener: (event: { readonly data?: unknown }) => void,
  ): void;
  onmessage?: ((event: { readonly data?: unknown }) => void) | null;
}

/** Outbound Web -> Native Voice Live commands encoded as JSON strings. */
export type QitsNativeVoiceCommand =
  | { readonly type: 'sync' }
  | {
      readonly type: 'start';
      readonly agentId: string;
      readonly agentLabel?: string;
      readonly harness: VoiceLiveHarness;
    }
  | { readonly type: 'stop'; readonly sendStopCommand: boolean }
  | { readonly type: 'toggleMute' }
  | { readonly type: 'setMuted'; readonly muted: boolean };

/** Validated Native -> Web Voice Live state snapshot. */
export interface QitsNativeVoiceStateSnapshot {
  readonly state: 'idle' | 'connecting' | 'reconnecting' | 'live' | 'error';
  readonly agentId: string | null;
  readonly agentLabel: string | null;
  readonly harness: VoiceLiveHarness | null;
  readonly muted: boolean;
  readonly error: string | null;
  readonly hint: string | null;
}

type NativeVoiceBridgeWindow = Window & {
  readonly [NATIVE_VOICE_BRIDGE_WINDOW_KEY]?: unknown;
};

const VALID_STATES: ReadonlySet<QitsNativeVoiceStateSnapshot['state']> = new Set([
  'idle',
  'connecting',
  'reconnecting',
  'live',
  'error',
]);

/** Returns the injected Android WebView Voice Live bridge object when present; otherwise `null`. */
export function getNativeVoiceBridgePort(
  win: Window | null | undefined,
): QitsNativeVoiceBridgePort | null {
  if (!win) return null;
  let candidate: unknown;
  try {
    candidate = (win as NativeVoiceBridgeWindow)[NATIVE_VOICE_BRIDGE_WINDOW_KEY];
  } catch {
    return null;
  }
  if (!candidate || typeof candidate !== 'object') return null;
  if (typeof (candidate as { postMessage?: unknown }).postMessage !== 'function') return null;
  return candidate as QitsNativeVoiceBridgePort;
}

/** Encodes a Web -> Native command as a compact JSON string. */
export function encodeNativeVoiceCommand(command: QitsNativeVoiceCommand): string {
  return JSON.stringify(command);
}

/** Parses and validates a Native -> Web `{ type: 'state', ... }` message; returns `null` if malformed. */
export function parseNativeVoiceStateMessage(raw: unknown): QitsNativeVoiceStateSnapshot | null {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (obj['type'] !== 'state') return null;

  const state = obj['state'];
  if (
    typeof state !== 'string' ||
    !VALID_STATES.has(state as QitsNativeVoiceStateSnapshot['state'])
  ) {
    return null;
  }
  const typedState = state as QitsNativeVoiceStateSnapshot['state'];
  const agentId = nonEmptyString(obj['agentId']);
  if (
    (typedState === 'connecting' || typedState === 'reconnecting' || typedState === 'live') &&
    agentId === null
  ) {
    return null;
  }
  const agentLabel = nonEmptyString(obj['agentLabel']);
  const harness = parseHarness(obj['harness']);
  const keepLiveMeta = typedState === 'live' || typedState === 'reconnecting';
  const muted = keepLiveMeta && obj['muted'] === true;
  const error = typedState === 'error' ? nonEmptyString(obj['error']) : null;
  const hint = keepLiveMeta ? nonEmptyString(obj['hint']) : null;

  return {
    state: typedState,
    agentId,
    agentLabel,
    harness,
    muted,
    error,
    hint,
  };
}

/**
 * Subscribes to Native -> Web state updates on [port] and returns an idempotent unsubscribe handle.
 * Uses `addEventListener`/`removeEventListener` when available (standard AndroidX WebKit) with a
 * graceful fallback to `onmessage`.
 */
export function subscribeNativeVoiceBridge(
  port: QitsNativeVoiceBridgePort,
  onState: (snapshot: QitsNativeVoiceStateSnapshot) => void,
): () => void {
  const listener = (event: { readonly data?: unknown }): void => {
    const snapshot = parseNativeVoiceStateMessage(event?.data);
    if (snapshot) {
      onState(snapshot);
    }
  };

  if (typeof port.addEventListener === 'function') {
    port.addEventListener('message', listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      port.removeEventListener?.('message', listener);
    };
  }

  const previous = port.onmessage ?? null;
  port.onmessage = listener;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (port.onmessage === listener) {
      port.onmessage = previous;
    }
  };
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseHarness(value: unknown): VoiceLiveHarness | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  return upper === 'AGY' || upper === 'CLAUDE' ? upper : null;
}
