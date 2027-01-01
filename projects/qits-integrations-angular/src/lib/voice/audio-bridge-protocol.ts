/**
 * Wire protocol codecs for the browser <-> agent voice bridge (qits-6044, qits-6046, qits-6140):
 *
 * 1. Outer multiplexed WebSocket tunnel (`qits-workspace-godaemon` `audio_bridge.go`):
 *    `[kind: 1 byte][streamID: 4 bytes BIG-ENDIAN uint32][payload: 0..32768 bytes]`
 *
 * 2. Inner Antigravity `micwire` protocol (`/usr/local/bin/agy` `cli/audio/micwire`):
 *    - Speaker handshake: `JETSKI-AUDIO/1 speaker rate=<N>\n` -> `JETSKI-AUDIO/1 OK\n` or
 *      `JETSKI-AUDIO/1 ERR <single-line reason>\n` (reason <= 235 UTF-8 bytes)
 *    - Speaker frames: `[type: 1 byte][length: 4 bytes LITTLE-ENDIAN uint32][payload: length bytes]`
 *      where `0x41` ('A') is mono s16le PCM at `<N>` Hz and `0x43` ('C') is empty barge-in clear.
 *    - Microphone stream: raw headerless 16 kHz mono s16le PCM (no handshake bytes from `agy`).
 */

export const AUDIO_FRAME_OPEN = 0x01;
export const AUDIO_FRAME_DATA = 0x02;
export const AUDIO_FRAME_CLOSE = 0x03;
export const AUDIO_FRAME_RESET = 0x04;

export type OuterAudioFrameKind =
  | typeof AUDIO_FRAME_OPEN
  | typeof AUDIO_FRAME_DATA
  | typeof AUDIO_FRAME_CLOSE
  | typeof AUDIO_FRAME_RESET;

export const AUDIO_OUTER_HEADER_BYTES = 5;
export const AUDIO_MAX_DATA_PAYLOAD = 32_768;
export const AUDIO_MAX_RESET_REASON_BYTES = 256;
export const AUDIO_MAX_CONCURRENT_STREAMS = 16;

export const MICWIRE_PROTOCOL = 'JETSKI-AUDIO/1';
export const MICWIRE_PREFIX = 'JETSKI-AUDIO/1 ';
export const MICWIRE_MIN_RATE = 1;
export const MICWIRE_MAX_RATE = 384_000;
export const MICWIRE_MAX_FRAME_PAYLOAD = 1_048_576; // 1 MiB (0x100000)
export const MICWIRE_MAX_ERR_REASON_BYTES = 235;
export const MICWIRE_MAX_HELLO_LINE_BYTES = 1024;

export const MICWIRE_FRAME_AUDIO = 0x41; // 'A'
export const MICWIRE_FRAME_CLEAR = 0x43; // 'C'
export const MICWIRE_HEADER_BYTES = 5;

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const MICWIRE_PREFIX_BYTES = TEXT_ENCODER.encode(MICWIRE_PREFIX);

/** Decoded outer multiplexed WebSocket frame. */
export interface OuterAudioFrame {
  readonly kind: OuterAudioFrameKind;
  readonly streamId: number;
  readonly payload: Uint8Array;
}

/** Encodes one outer binary frame (`streamId` is BIG-ENDIAN uint32). */
export function encodeOuterFrame(
  kind: OuterAudioFrameKind,
  streamId: number,
  payload?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const bytes = payload ?? new Uint8Array(0);
  if (kind === AUDIO_FRAME_DATA && bytes.byteLength > AUDIO_MAX_DATA_PAYLOAD) {
    throw new RangeError(
      `Outer DATA frame payload ${bytes.byteLength} exceeds ${AUDIO_MAX_DATA_PAYLOAD} bytes.`,
    );
  }
  if (kind === AUDIO_FRAME_RESET && bytes.byteLength > AUDIO_MAX_RESET_REASON_BYTES) {
    throw new RangeError(
      `Outer RESET frame reason ${bytes.byteLength} exceeds ${AUDIO_MAX_RESET_REASON_BYTES} bytes.`,
    );
  }
  if ((kind === AUDIO_FRAME_OPEN || kind === AUDIO_FRAME_CLOSE) && bytes.byteLength > 0) {
    throw new RangeError(`Outer frame kind 0x0${kind} must have an empty payload.`);
  }
  const frame = new Uint8Array(AUDIO_OUTER_HEADER_BYTES + bytes.byteLength);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  frame[0] = kind;
  view.setUint32(1, streamId >>> 0, false); // BIG-ENDIAN
  if (bytes.byteLength > 0) frame.set(bytes, AUDIO_OUTER_HEADER_BYTES);
  return frame;
}

/** Encodes arbitrary TCP bytes into one or more `<= 32768`-byte outer `DATA` frames. */
export function encodeOuterDataChunks(
  streamId: number,
  payload: Uint8Array,
): Uint8Array<ArrayBuffer>[] {
  if (payload.byteLength === 0) return [];
  const frames: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = 0; offset < payload.byteLength; offset += AUDIO_MAX_DATA_PAYLOAD) {
    const end = Math.min(offset + AUDIO_MAX_DATA_PAYLOAD, payload.byteLength);
    frames.push(encodeOuterFrame(AUDIO_FRAME_DATA, streamId, payload.subarray(offset, end)));
  }
  return frames;
}

/** Encodes an outer `RESET` frame with an optional UTF-8 reason truncated to `<= 256` bytes. */
export function encodeOuterReset(streamId: number, reason?: string): Uint8Array<ArrayBuffer> {
  if (!reason) return encodeOuterFrame(AUDIO_FRAME_RESET, streamId);
  const clean = sanitizeSingleLine(reason);
  const encoded = truncateUtf8(clean, AUDIO_MAX_RESET_REASON_BYTES);
  return encodeOuterFrame(AUDIO_FRAME_RESET, streamId, encoded);
}

/** Decodes an outer multiplexed WebSocket binary frame; returns null if malformed. */
export function decodeOuterFrame(raw: ArrayBufferLike | Uint8Array): OuterAudioFrame | null {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.byteLength < AUDIO_OUTER_HEADER_BYTES) return null;
  const kind = bytes[0];
  if (
    kind !== AUDIO_FRAME_OPEN &&
    kind !== AUDIO_FRAME_DATA &&
    kind !== AUDIO_FRAME_CLOSE &&
    kind !== AUDIO_FRAME_RESET
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const streamId = view.getUint32(1, false); // BIG-ENDIAN
  return {
    kind,
    streamId,
    payload: bytes.subarray(AUDIO_OUTER_HEADER_BYTES),
  };
}

export type SpeakerHelloResult =
  { readonly ok: true; readonly rate: number } | { readonly ok: false; readonly reason: string };

/**
 * Parses `JETSKI-AUDIO/1 speaker rate=<N>\n` matching `agy`'s `micwire.ParseSpeakerHello`:
 * exactly 3 whitespace-separated tokens, rate in `[1, 384000]`.
 */
export function parseSpeakerHello(line: string): SpeakerHelloResult {
  const trimmed = line.replace(/\r?\n$/, '').trim();
  const tokens = trimmed ? trimmed.split(/\s+/) : [];
  if (tokens.length !== 3 || tokens[0] !== MICWIRE_PROTOCOL || tokens[1] !== 'speaker') {
    return { ok: false, reason: 'invalid speaker hello' };
  }
  const match = /^rate=(\d+)$/.exec(tokens[2]);
  if (!match) return { ok: false, reason: 'invalid speaker rate' };
  const rate = Number(match[1]);
  if (!Number.isSafeInteger(rate) || rate < MICWIRE_MIN_RATE || rate > MICWIRE_MAX_RATE) {
    return { ok: false, reason: `unsupported speaker rate ${tokens[2]}` };
  }
  return { ok: true, rate };
}

/** Encodes `JETSKI-AUDIO/1 OK\n`. */
export function encodeMicwireOk(): Uint8Array {
  return TEXT_ENCODER.encode(`${MICWIRE_PROTOCOL} OK\n`);
}

/** Encodes `JETSKI-AUDIO/1 ERR <single-line reason>\n`, capped at 235 UTF-8 bytes after `ERR `. */
export function encodeMicwireErr(reason: string): Uint8Array {
  const clean = sanitizeSingleLine(reason) || 'playback error';
  const truncated = truncateUtf8(clean, MICWIRE_MAX_ERR_REASON_BYTES);
  const prefix = TEXT_ENCODER.encode(`${MICWIRE_PROTOCOL} ERR `);
  const out = new Uint8Array(prefix.byteLength + truncated.byteLength + 1);
  out.set(prefix, 0);
  out.set(truncated, prefix.byteLength);
  out[out.byteLength - 1] = 0x0a; // '\n'
  return out;
}

/** Encodes one inner `micwire` binary frame (`length` is LITTLE-ENDIAN uint32). */
export function encodeMicwireFrame(type: number, payload?: Uint8Array): Uint8Array {
  const bytes = payload ?? new Uint8Array(0);
  const frame = new Uint8Array(MICWIRE_HEADER_BYTES + bytes.byteLength);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  frame[0] = type & 0xff;
  view.setUint32(1, bytes.byteLength >>> 0, true); // LITTLE-ENDIAN
  if (bytes.byteLength > 0) frame.set(bytes, MICWIRE_HEADER_BYTES);
  return frame;
}

/**
 * Checks whether `bytes` could be the start of (or already starts with) `JETSKI-AUDIO/1 `.
 * Used during stream classification so split hello lines are recognized before `\n` arrives.
 */
export function matchesMicwirePrefix(bytes: Uint8Array): 'match' | 'partial' | 'mismatch' {
  const len = Math.min(bytes.byteLength, MICWIRE_PREFIX_BYTES.byteLength);
  for (let i = 0; i < len; i++) {
    if (bytes[i] !== MICWIRE_PREFIX_BYTES[i]) return 'mismatch';
  }
  return bytes.byteLength >= MICWIRE_PREFIX_BYTES.byteLength ? 'match' : 'partial';
}

/**
 * Decodes mono signed 16-bit little-endian (`s16le`) PCM into normalized Web Audio `Float32Array`
 * samples in `[-1, 1]`, carrying any odd trailing byte across chunk boundaries.
 */
export function decodeS16LeToFloat32(
  bytes: Uint8Array,
  carryByte: number | null,
): { readonly samples: Float32Array; readonly carryByte: number | null } {
  const totalBytes = bytes.byteLength + (carryByte === null ? 0 : 1);
  if (totalBytes < 2) {
    const nextCarry = totalBytes === 1 ? (carryByte ?? bytes[0]) : null;
    return { samples: new Float32Array(0), carryByte: nextCarry };
  }
  const sampleCount = Math.floor(totalBytes / 2);
  const samples = new Float32Array(sampleCount);
  let src = 0;
  let out = 0;
  if (carryByte !== null) {
    const lo = carryByte;
    const hi = bytes[0];
    const signed = (((hi << 8) | lo) << 16) >> 16;
    samples[out++] = signed / 32768;
    src = 1;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (; out < sampleCount; out++, src += 2) {
    samples[out] = view.getInt16(src, true) / 32768;
  }
  const nextCarry = src < bytes.byteLength ? bytes[src] : null;
  return { samples, carryByte: nextCarry };
}

export type MicwireSpeakerEvent =
  | { readonly type: 'hello'; readonly rate: number }
  | { readonly type: 'audio'; readonly samples: Float32Array }
  | { readonly type: 'clear' }
  | { readonly type: 'error'; readonly reason: string };

/**
 * Stateful per-stream parser for an Antigravity `micwire` speaker connection:
 * reassembles the ASCII hello line (`JETSKI-AUDIO/1 speaker rate=<N>\n`) and then reassembles
 * 5-byte little-endian binary frames (`'A'` PCM audio, `'C'` barge-in clear) across arbitrary
 * outer WebSocket `DATA` chunk boundaries.
 */
export class MicwireSpeakerParser {
  private phase: 'hello' | 'frames' | 'failed' = 'hello';
  private buffer = new Uint8Array(0);
  private oddPcmByte: number | null = null;

  push(chunk: Uint8Array): MicwireSpeakerEvent[] {
    if (this.phase === 'failed' || chunk.byteLength === 0) return [];
    this.append(chunk);
    const events: MicwireSpeakerEvent[] = [];

    if (this.phase === 'hello') {
      const nl = this.buffer.indexOf(0x0a); // '\n'
      if (nl < 0) {
        if (this.buffer.byteLength > MICWIRE_MAX_HELLO_LINE_BYTES) {
          this.phase = 'failed';
          this.buffer = new Uint8Array(0);
          events.push({ type: 'error', reason: 'speaker hello line too long' });
        }
        return events;
      }
      const line = TEXT_DECODER.decode(this.buffer.subarray(0, nl + 1));
      this.consume(nl + 1);
      const parsed = parseSpeakerHello(line);
      if (!parsed.ok) {
        this.phase = 'failed';
        this.buffer = new Uint8Array(0);
        events.push({ type: 'error', reason: parsed.reason });
        return events;
      }
      this.phase = 'frames';
      events.push({ type: 'hello', rate: parsed.rate });
    }

    while (this.phase === 'frames' && this.buffer.byteLength >= MICWIRE_HEADER_BYTES) {
      const view = new DataView(this.buffer.buffer, this.buffer.byteOffset, this.buffer.byteLength);
      const frameType = this.buffer[0];
      const payloadLength = view.getUint32(1, true); // LITTLE-ENDIAN

      if (frameType !== MICWIRE_FRAME_AUDIO && frameType !== MICWIRE_FRAME_CLEAR) {
        this.phase = 'failed';
        this.buffer = new Uint8Array(0);
        events.push({
          type: 'error',
          reason: `unknown micwire frame type 0x${frameType.toString(16)}`,
        });
        return events;
      }
      if (payloadLength > MICWIRE_MAX_FRAME_PAYLOAD) {
        this.phase = 'failed';
        this.buffer = new Uint8Array(0);
        events.push({ type: 'error', reason: `frame payload too large (${payloadLength})` });
        return events;
      }
      if (frameType === MICWIRE_FRAME_CLEAR && payloadLength !== 0) {
        this.phase = 'failed';
        this.buffer = new Uint8Array(0);
        events.push({ type: 'error', reason: 'clear frame must have empty payload' });
        return events;
      }

      const frameTotal = MICWIRE_HEADER_BYTES + payloadLength;
      if (this.buffer.byteLength < frameTotal) break;

      const payload = this.buffer.subarray(MICWIRE_HEADER_BYTES, frameTotal);
      if (frameType === MICWIRE_FRAME_CLEAR) {
        this.oddPcmByte = null;
        events.push({ type: 'clear' });
      } else {
        const decoded = decodeS16LeToFloat32(payload, this.oddPcmByte);
        this.oddPcmByte = decoded.carryByte;
        if (decoded.samples.length > 0) {
          events.push({ type: 'audio', samples: decoded.samples });
        }
      }
      this.consume(frameTotal);
    }

    return events;
  }

  private append(chunk: Uint8Array): void {
    if (this.buffer.byteLength === 0) {
      this.buffer = chunk.slice();
      return;
    }
    const merged = new Uint8Array(this.buffer.byteLength + chunk.byteLength);
    merged.set(this.buffer, 0);
    merged.set(chunk, this.buffer.byteLength);
    this.buffer = merged;
  }

  private consume(count: number): void {
    if (count >= this.buffer.byteLength) {
      this.buffer = new Uint8Array(0);
    } else {
      this.buffer = this.buffer.slice(count);
    }
  }
}

function sanitizeSingleLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').trim();
}

/** Truncates UTF-8 string to `<= maxBytes` without splitting multi-byte code points. */
export function truncateUtf8(text: string, maxBytes: number): Uint8Array {
  const full = TEXT_ENCODER.encode(text);
  if (full.byteLength <= maxBytes) return full;
  let end = maxBytes;
  // Walk back past UTF-8 continuation bytes (10xxxxxx) and any incomplete lead byte.
  while (end > 0 && (full[end] & 0xc0) === 0x80) end--;
  return full.subarray(0, end);
}
