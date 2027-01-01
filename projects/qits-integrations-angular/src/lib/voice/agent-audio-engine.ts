import { MIC_WORKLET_NAME, MIC_WORKLET_PROCESSOR_SOURCE } from './pcm-resampler';
import type {
  AgentAudioEngine,
  AgentAudioErrorDetails,
  AgentAudioErrorKind,
  ClassifyMediaErrorOptions,
} from './voice-tokens';

export {
  AGENT_AUDIO_ENGINE_FACTORY,
  QITS_AGENT_AUDIO_ENGINE_FACTORY,
  type AgentAudioEngine,
  type AgentAudioEngineFactory,
  type AgentAudioErrorDetails,
  type AgentAudioErrorKind,
  type ClassifyMediaErrorOptions,
} from './voice-tokens';

export class AgentAudioError extends Error {
  readonly errorName?: string;
  readonly fallbackAttempted?: boolean;
  readonly stage?: string;

  constructor(
    readonly kind: AgentAudioErrorKind,
    message: string,
    details?: AgentAudioErrorDetails,
  ) {
    super(message, details?.cause !== undefined ? { cause: details.cause } : undefined);
    this.name = 'AgentAudioError';
    this.errorName = details?.errorName;
    this.fallbackAttempted = details?.fallbackAttempted;
    this.stage = details?.stage;
  }
}

/** Preferred `getUserMedia` constraints: mono with hardware AEC/NS/AGC at native sample rate. */
export const PREFERRED_AUDIO_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
};

/** Plain fallback constraints used once if an OEM audio HAL / WebView rejects processing options. */
export const FALLBACK_AUDIO_CONSTRAINTS: MediaStreamConstraints = {
  audio: true,
};

const FALLBACK_RETRYABLE_ERROR_NAMES = new Set([
  'NotReadableError',
  'AbortError',
  'OverconstrainedError',
]);

const MAX_ERROR_NAME_LENGTH = 60;
const MAX_ERROR_MESSAGE_LENGTH = 120;

const JITTER_MIN_HEADROOM_S = 0.01;
const JITTER_PRIME_CUSHION_S = 0.05;
const MAX_QUEUED_LOOKAHEAD_S = 2.0;

/**
 * Descending two-tone sine chime played when Voice Live drops unexpectedly (qits-6167):
 * 440 Hz for 130 ms, 20 ms gap, 330 Hz for 170 ms (320 ms total) with click-free gain envelopes.
 */
const DISCONNECT_CUE_TONES: readonly {
  readonly frequencyHz: number;
  readonly startOffsetS: number;
  readonly durationS: number;
}[] = [
  { frequencyHz: 440, startOffsetS: 0, durationS: 0.13 },
  { frequencyHz: 330, startOffsetS: 0.15, durationS: 0.17 },
];
const DISCONNECT_CUE_PEAK_GAIN = 0.18;
const DISCONNECT_CUE_ATTACK_S = 0.012;
const DISCONNECT_CUE_RELEASE_S = 0.04;
const DISCONNECT_CUE_FALLBACK_CLOSE_MS = 440;

type AudioContextConstructor = typeof AudioContext;

function resolveAudioContextCtor(): AudioContextConstructor | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as typeof globalThis & {
    webkitAudioContext?: AudioContextConstructor;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

function replaceControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? ' ' : raw[i];
  }
  return out;
}

function normalizeDiagnosticText(raw: string): string {
  return replaceControlChars(raw).replace(/\s+/g, ' ').trim().replace(/\.+$/, '').trim();
}

function sanitizeDiagnosticPart(raw: string, maxLength: number): string {
  const clean = normalizeDiagnosticText(raw);
  if (clean.length <= maxLength) return clean;
  return `${clean
    .slice(0, maxLength - 1)
    .trimEnd()
    .replace(/\.+$/, '')}…`;
}

function readErrorStringField(error: unknown, field: 'name' | 'message'): string {
  if (typeof error !== 'object' || error === null) return '';
  try {
    const value = (error as Record<string, unknown>)[field];
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

function formatMediaDiagnostic(rawName: string, rawMessage: string): string {
  const cleanName = sanitizeDiagnosticPart(rawName, MAX_ERROR_NAME_LENGTH);
  let normalizedMessage = normalizeDiagnosticText(rawMessage);
  if (cleanName && normalizedMessage) {
    if (normalizedMessage === cleanName) {
      normalizedMessage = '';
    } else if (normalizedMessage.startsWith(`${cleanName}:`)) {
      normalizedMessage = normalizedMessage.slice(cleanName.length + 1).trim();
    }
  }
  const cleanMessage = sanitizeDiagnosticPart(normalizedMessage, MAX_ERROR_MESSAGE_LENGTH);
  if (cleanName && cleanMessage) return `${cleanName}: ${cleanMessage}`;
  return cleanName || cleanMessage;
}

function isFallbackRetryableError(error: unknown): boolean {
  const name = normalizeDiagnosticText(readErrorStringField(error, 'name'));
  return FALLBACK_RETRYABLE_ERROR_NAMES.has(name);
}

/**
 * Classifies a `getUserMedia` error into an {@link AgentAudioError}, preserving friendly messages
 * for permission denials and missing microphones while attaching sanitized `name`/`message`
 * diagnostics for device open and generic capture failures.
 */
export function classifyMediaError(
  error: unknown,
  options?: ClassifyMediaErrorOptions,
): AgentAudioError {
  if (error instanceof AgentAudioError) return error;

  const rawName = readErrorStringField(error, 'name');
  const rawMessage = readErrorStringField(error, 'message');
  const cleanName = sanitizeDiagnosticPart(rawName, MAX_ERROR_NAME_LENGTH);
  const details: AgentAudioErrorDetails = {
    errorName: cleanName || undefined,
    fallbackAttempted: options?.fallbackAttempted,
    stage: 'capture',
    cause: error,
  };

  if (
    cleanName === 'NotAllowedError' ||
    cleanName === 'PermissionDeniedError' ||
    cleanName === 'SecurityError'
  ) {
    return new AgentAudioError(
      'mic-denied',
      'Microphone access was denied. Allow microphone access in your browser and try again.',
      details,
    );
  }
  if (cleanName === 'NotFoundError' || cleanName === 'DevicesNotFoundError') {
    return new AgentAudioError('mic-not-found', 'No microphone was found on this device.', details);
  }

  const diagnostic = formatMediaDiagnostic(rawName, rawMessage);
  if (FALLBACK_RETRYABLE_ERROR_NAMES.has(cleanName)) {
    const message = diagnostic
      ? `Could not open the microphone (${diagnostic}).`
      : 'Could not open the microphone.';
    return new AgentAudioError('mic-failed', message, details);
  }
  const message = diagnostic
    ? `Could not start microphone capture (${diagnostic}).`
    : 'Could not start microphone capture.';
  return new AgentAudioError('mic-failed', message, details);
}

/**
 * Web Audio API implementation of {@link AgentAudioEngine}:
 * - One unlocked `AudioContext` per session.
 * - `getUserMedia` with hardware AEC/NS/AGC at the device's native sample rate (never forcing
 *   `sampleRate: 16000` in constraints).
 * - Inline-Blob `AudioWorkletNode` resampling to 16 kHz mono s16le 640-sample chunks, routed
 *   through a zero-gain `GainNode` to `destination` so Chromium/WebKit pull audio with zero
 *   local sidetone.
 * - Mute toggles `MediaStreamTrack.enabled = !muted` without tearing down `AudioContext` or
 *   speaker playback.
 * - Jitter-buffered `AudioBufferSourceNode` scheduler for speaker playback with instant barge-in
 *   flush on `'C'` clear frames.
 */
export class BrowserAgentAudioEngine implements AgentAudioEngine {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentGain: GainNode | null = null;
  private readonly activeSources = new Set<AudioBufferSourceNode>();
  private readonly trackEndCleanups: (() => void)[] = [];
  private nextPlayTime = 0;
  private muted = false;
  private disposed = false;

  unlock(): void {
    if (this.disposed) return;
    if (!this.context) {
      const Ctor = resolveAudioContextCtor();
      if (!Ctor) {
        throw new AgentAudioError(
          'unsupported',
          'Voice Live is not supported in this browser (Web Audio API unavailable).',
          { stage: 'unlock' },
        );
      }
      this.context = new Ctor();
    }
    if (this.context.state === 'suspended') {
      void this.context.resume().catch(() => undefined);
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.stream) return;
    for (const track of this.stream.getAudioTracks()) {
      track.enabled = !muted;
    }
  }

  async startCapture(
    onChunk: (pcm16kS16Le: Uint8Array) => void,
    onEnded?: () => void,
  ): Promise<void> {
    if (this.disposed) return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      throw new AgentAudioError(
        'unsupported',
        'Microphone capture is unavailable in this browser or non-secure context.',
        { stage: 'capture' },
      );
    }
    this.unlock();
    const ctx = this.context;
    if (!ctx || !ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      throw new AgentAudioError(
        'unsupported',
        'Voice Live requires AudioWorklet support in a secure context.',
        { stage: 'capture' },
      );
    }

    let stream: MediaStream;
    let fallbackAttempted = false;
    try {
      stream = await navigator.mediaDevices.getUserMedia(PREFERRED_AUDIO_CONSTRAINTS);
    } catch (error) {
      if (this.disposed) return;
      if (!isFallbackRetryableError(error)) {
        throw classifyMediaError(error, { fallbackAttempted: false });
      }
      fallbackAttempted = true;
      try {
        stream = await navigator.mediaDevices.getUserMedia(FALLBACK_AUDIO_CONSTRAINTS);
      } catch (fallbackError) {
        if (this.disposed) return;
        throw classifyMediaError(fallbackError, { fallbackAttempted: true });
      }
    }

    if (this.disposed) {
      stopMediaStream(stream);
      return;
    }
    this.stream = stream;
    if (this.muted) {
      for (const track of stream.getAudioTracks()) {
        track.enabled = false;
      }
    }

    const blob = new Blob([MIC_WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' });
    const moduleUrl = URL.createObjectURL(blob);
    try {
      await ctx.audioWorklet.addModule(moduleUrl);
    } catch (error) {
      throw new AgentAudioError('mic-failed', 'Could not initialize browser audio capture.', {
        errorName:
          sanitizeDiagnosticPart(readErrorStringField(error, 'name'), MAX_ERROR_NAME_LENGTH) ||
          undefined,
        fallbackAttempted,
        stage: 'worklet-init',
        cause: error,
      });
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }

    if (this.disposed) return;

    try {
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }
      const source = ctx.createMediaStreamSource(stream);
      const worklet = new AudioWorkletNode(ctx, MIC_WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
      });
      const silent = ctx.createGain();
      silent.gain.value = 0;

      worklet.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (this.disposed) return;
        if (event.data instanceof ArrayBuffer) {
          onChunk(new Uint8Array(event.data));
        }
      };

      source.connect(worklet);
      worklet.connect(silent);
      silent.connect(ctx.destination);

      this.sourceNode = source;
      this.workletNode = worklet;
      this.silentGain = silent;
    } catch (error) {
      throw new AgentAudioError('mic-failed', 'Could not wire microphone audio graph.', {
        errorName:
          sanitizeDiagnosticPart(readErrorStringField(error, 'name'), MAX_ERROR_NAME_LENGTH) ||
          undefined,
        fallbackAttempted,
        stage: 'audio-graph',
        cause: error,
      });
    }

    if (onEnded) {
      let captureActive = true;
      const handleTrackEnded = (): void => {
        if (!captureActive || this.disposed) return;
        captureActive = false;
        onEnded();
      };
      this.trackEndCleanups.push(() => {
        captureActive = false;
      });
      for (const track of stream.getAudioTracks()) {
        if (typeof track.addEventListener === 'function') {
          track.addEventListener('ended', handleTrackEnded);
          this.trackEndCleanups.push(() => {
            if (typeof track.removeEventListener === 'function') {
              try {
                track.removeEventListener('ended', handleTrackEnded);
              } catch {
                // Ignore listener cleanup errors.
              }
            }
          });
        }
      }
    }
  }

  playPcm(samples: Float32Array, sampleRate: number): void {
    const ctx = this.context;
    if (this.disposed || !ctx || ctx.state === 'closed' || samples.length === 0) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    let buffer: AudioBuffer;
    try {
      buffer = ctx.createBuffer(1, samples.length, sampleRate);
      buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'invalid audio buffer';
      throw new AgentAudioError('playback-failed', `Speaker buffer error: ${detail}`, {
        errorName:
          sanitizeDiagnosticPart(readErrorStringField(error, 'name'), MAX_ERROR_NAME_LENGTH) ||
          undefined,
        stage: 'playback',
        cause: error,
      });
    }

    const now = ctx.currentTime;
    if (this.nextPlayTime > now + MAX_QUEUED_LOOKAHEAD_S) {
      this.clearPlayback();
    }
    if (this.nextPlayTime < now + JITTER_MIN_HEADROOM_S) {
      this.nextPlayTime = now + JITTER_PRIME_CUSHION_S;
    }

    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(ctx.destination);
    this.activeSources.add(node);
    node.onended = () => {
      this.activeSources.delete(node);
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    };
    node.start(this.nextPlayTime);
    this.nextPlayTime += buffer.duration;
  }

  clearPlayback(): void {
    for (const node of this.activeSources) {
      node.onended = null;
      try {
        node.stop();
      } catch {
        // Node may have already ended.
      }
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.activeSources.clear();
    this.nextPlayTime = 0;
  }

  playDisconnectCue(): void {
    if (this.disposed) return;

    this.clearPlayback();
    this.releaseCapture();

    const ctx = this.context;
    if (!ctx || ctx.state === 'closed') return;
    this.context = null;

    if (ctx.state === 'suspended') {
      try {
        void Promise.resolve(ctx.resume()).catch(() => undefined);
      } catch {
        // Best-effort resume.
      }
    }

    const cueNodes: AudioNode[] = [];
    const oscillators: OscillatorNode[] = [];
    let closed = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let finalOscillator: OscillatorNode | null = null;

    const finalize = (): void => {
      if (closed) return;
      closed = true;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (finalOscillator) {
        finalOscillator.onended = null;
      }
      for (const node of cueNodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect errors during cue teardown.
        }
      }
      cueNodes.length = 0;
      oscillators.length = 0;
      if (ctx.state !== 'closed') {
        try {
          void Promise.resolve(ctx.close()).catch(() => undefined);
        } catch {
          // Ignore close errors during cue teardown.
        }
      }
    };

    try {
      const baseTime = ctx.currentTime;
      for (const tone of DISCONNECT_CUE_TONES) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillators.push(osc);
        cueNodes.push(osc, gain);

        const start = baseTime + tone.startOffsetS;
        const end = start + tone.durationS;
        const releaseStart = Math.max(
          start + DISCONNECT_CUE_ATTACK_S,
          end - DISCONNECT_CUE_RELEASE_S,
        );

        osc.type = 'sine';
        osc.frequency.setValueAtTime(tone.frequencyHz, start);

        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(
          DISCONNECT_CUE_PEAK_GAIN,
          start + DISCONNECT_CUE_ATTACK_S,
        );
        gain.gain.setValueAtTime(DISCONNECT_CUE_PEAK_GAIN, releaseStart);
        gain.gain.linearRampToValueAtTime(0, end);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(end);
        finalOscillator = osc;
      }

      if (finalOscillator) {
        finalOscillator.onended = finalize;
      }
      if (!closed) {
        fallbackTimer = setTimeout(finalize, DISCONNECT_CUE_FALLBACK_CLOSE_MS);
      }
    } catch {
      for (const osc of oscillators) {
        try {
          osc.stop();
        } catch {
          // Oscillator may not have started.
        }
      }
      finalize();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearPlayback();
    this.releaseCapture();
    if (this.context) {
      const ctx = this.context;
      this.context = null;
      if (ctx.state !== 'closed') {
        try {
          void Promise.resolve(ctx.close()).catch(() => undefined);
        } catch {
          // Ignore close errors during teardown.
        }
      }
    }
  }

  private releaseCapture(): void {
    for (const cleanup of this.trackEndCleanups) {
      cleanup();
    }
    this.trackEndCleanups.length = 0;

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {
        // Ignore disconnect errors during teardown.
      }
      this.workletNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore disconnect errors during teardown.
      }
      this.sourceNode = null;
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        // Ignore disconnect errors during teardown.
      }
      this.silentGain = null;
    }
    if (this.stream) {
      stopMediaStream(this.stream);
      this.stream = null;
    }
  }
}

function stopMediaStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore track stop errors.
    }
  }
}
