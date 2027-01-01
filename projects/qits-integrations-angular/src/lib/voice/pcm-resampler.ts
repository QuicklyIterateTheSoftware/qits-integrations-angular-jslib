/**
 * Microphone audio resampler and inline `AudioWorkletProcessor` source for Antigravity `/voice live`
 * and Claude `/voice call` (qits-6046, qits-6089, qits-6140): resamples native browser audio
 * (typically 48 kHz or 44.1 kHz, preserving hardware AEC) to raw headerless **16,000 Hz mono
 * signed 16-bit little-endian (`s16le`)** PCM, emitting **640-sample (40 ms, 1,280-byte)** chunks.
 */

export const MIC_TARGET_SAMPLE_RATE = 16_000;
export const MIC_CHUNK_SAMPLES = 640; // 40 ms @ 16 kHz
export const MIC_CHUNK_BYTES = MIC_CHUNK_SAMPLES * 2; // 1,280 bytes s16le
export const MIC_WORKLET_NAME = 'qits-mic-pcm16k-processor';

/** Converts a normalized float sample in `[-1, 1]` to clamped signed 16-bit integer. */
export function floatToInt16(sample: number): number {
  const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
  const scaled = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  return scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
}

/**
 * Second-order Butterworth low-pass biquad coefficients for anti-aliasing prior to downsampling
 * (`inputRate > targetRate`). Cutoff at `0.45 * targetRate` (7.2 kHz for 16 kHz output) keeps
 * speech frequencies (< 4 kHz) flat to < 0.05% while attenuating energy above the 8 kHz Nyquist.
 */
interface BiquadCoefficients {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
}

function butterworthLowPass(sampleRate: number, cutoffHz: number): BiquadCoefficients {
  const omega = (2 * Math.PI * cutoffHz) / sampleRate;
  const cos = Math.cos(omega);
  const sin = Math.sin(omega);
  const alpha = sin / Math.SQRT2;
  const a0 = 1 + alpha;
  return {
    b0: (1 - cos) / 2 / a0,
    b1: (1 - cos) / a0,
    b2: (1 - cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

/**
 * Streaming resampler from `inputRate` Hz mono `Float32Array` quanta to 640-sample (1,280-byte)
 * 16 kHz mono `s16le` PCM chunks. Mirrors the exact DSP inside {@link MIC_WORKLET_PROCESSOR_SOURCE}.
 */
export class Pcm16kResampler {
  private readonly ratio: number;
  private readonly lpf: BiquadCoefficients | null;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  private hasPrev = false;
  private prevSample = 0;
  private phase = 0;
  private chunk = new Uint8Array(MIC_CHUNK_BYTES);
  private chunkView = new DataView(this.chunk.buffer);
  private chunkSamples = 0;

  constructor(
    readonly inputRate: number,
    readonly targetRate = MIC_TARGET_SAMPLE_RATE,
    readonly chunkSamplesTarget = MIC_CHUNK_SAMPLES,
  ) {
    if (!(inputRate > 0) || !(targetRate > 0)) {
      throw new RangeError(`Invalid sample rates: input=${inputRate}, target=${targetRate}`);
    }
    this.ratio = inputRate / targetRate;
    this.lpf =
      inputRate > targetRate
        ? butterworthLowPass(inputRate, Math.min(targetRate * 0.45, inputRate * 0.45))
        : null;
    if (chunkSamplesTarget !== MIC_CHUNK_SAMPLES) {
      this.chunk = new Uint8Array(chunkSamplesTarget * 2);
      this.chunkView = new DataView(this.chunk.buffer);
    }
  }

  /** Pushes one mono float quantum and returns any completed `s16le` PCM chunks. */
  push(input: Float32Array): Uint8Array[] {
    if (input.length === 0) return [];
    const emitted: Uint8Array[] = [];

    if (this.inputRate === this.targetRate) {
      for (const sample of input) {
        this.writeSample(sample, emitted);
      }
      return emitted;
    }

    const filtered = this.lpf ? this.applyLpf(input, this.lpf) : input;

    if (!this.hasPrev) {
      this.prevSample = filtered[0];
      this.hasPrev = true;
    }

    // `phase` is measured relative to `prevSample` (index -1) and `filtered[0..n-1]`:
    // phase in [0, 1) interpolates between prevSample and filtered[0];
    // phase in [i, i+1) for i >= 1 interpolates between filtered[i-1] and filtered[i].
    let p = this.phase;
    const limit = filtered.length;
    while (p < limit) {
      const idx = Math.floor(p);
      const frac = p - idx;
      const s0 = idx === 0 ? this.prevSample : filtered[idx - 1];
      const s1 = filtered[idx];
      this.writeSample(s0 + (s1 - s0) * frac, emitted);
      p += this.ratio;
    }
    this.phase = p - limit;
    this.prevSample = filtered[limit - 1];
    return emitted;
  }

  private applyLpf(input: Float32Array, c: BiquadCoefficients): Float32Array {
    const out = new Float32Array(input.length);
    let x1 = this.x1;
    let x2 = this.x2;
    let y1 = this.y1;
    let y2 = this.y2;
    for (let i = 0; i < input.length; i++) {
      const x0 = input[i];
      const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      out[i] = y0;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
    }
    this.x1 = x1;
    this.x2 = x2;
    this.y1 = y1;
    this.y2 = y2;
    return out;
  }

  private writeSample(sample: number, emitted: Uint8Array[]): void {
    this.chunkView.setInt16(this.chunkSamples * 2, floatToInt16(sample), true);
    this.chunkSamples++;
    if (this.chunkSamples >= this.chunkSamplesTarget) {
      emitted.push(this.chunk);
      this.chunk = new Uint8Array(this.chunkSamplesTarget * 2);
      this.chunkView = new DataView(this.chunk.buffer);
      this.chunkSamples = 0;
    }
  }
}

/**
 * Self-contained `AudioWorkletProcessor` JavaScript loaded via an inline `Blob` URL so it works
 * identically under `/`, `/landing`, Angular's service worker, and Vitest Chromium tests without
 * static asset path assumptions.
 */
export const MIC_WORKLET_PROCESSOR_SOURCE = `
class QitsMicPcm16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = ${MIC_TARGET_SAMPLE_RATE};
    this.chunkSamplesTarget = ${MIC_CHUNK_SAMPLES};
    this.ratio = sampleRate / this.targetRate;
    this.lpf = null;
    if (sampleRate > this.targetRate) {
      const cutoff = Math.min(this.targetRate * 0.45, sampleRate * 0.45);
      const omega = (2 * Math.PI * cutoff) / sampleRate;
      const cos = Math.cos(omega);
      const sin = Math.sin(omega);
      const alpha = sin / Math.SQRT2;
      const a0 = 1 + alpha;
      this.lpf = {
        b0: ((1 - cos) / 2) / a0,
        b1: (1 - cos) / a0,
        b2: ((1 - cos) / 2) / a0,
        a1: (-2 * cos) / a0,
        a2: (1 - alpha) / a0,
      };
    }
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
    this.hasPrev = false;
    this.prevSample = 0;
    this.phase = 0;
    this.buffer = new ArrayBuffer(this.chunkSamplesTarget * 2);
    this.view = new DataView(this.buffer);
    this.chunkSamples = 0;
  }

  writeSample(sample) {
    const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
    const scaled = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    const int16 = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
    this.view.setInt16(this.chunkSamples * 2, int16, true);
    this.chunkSamples++;
    if (this.chunkSamples >= this.chunkSamplesTarget) {
      const done = this.buffer;
      this.port.postMessage(done, [done]);
      this.buffer = new ArrayBuffer(this.chunkSamplesTarget * 2);
      this.view = new DataView(this.buffer);
      this.chunkSamples = 0;
    }
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel || channel.length === 0) return true;

    if (sampleRate === this.targetRate) {
      for (let i = 0; i < channel.length; i++) {
        this.writeSample(channel[i]);
      }
      return true;
    }

    let samples = channel;
    if (this.lpf) {
      const c = this.lpf;
      const filtered = new Float32Array(channel.length);
      let x1 = this.x1;
      let x2 = this.x2;
      let y1 = this.y1;
      let y2 = this.y2;
      for (let i = 0; i < channel.length; i++) {
        const x0 = channel[i];
        const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        filtered[i] = y0;
        x2 = x1;
        x1 = x0;
        y2 = y1;
        y1 = y0;
      }
      this.x1 = x1;
      this.x2 = x2;
      this.y1 = y1;
      this.y2 = y2;
      samples = filtered;
    }

    if (!this.hasPrev) {
      this.prevSample = samples[0];
      this.hasPrev = true;
    }

    let p = this.phase;
    const limit = samples.length;
    while (p < limit) {
      const idx = Math.floor(p);
      const frac = p - idx;
      const s0 = idx === 0 ? this.prevSample : samples[idx - 1];
      const s1 = samples[idx];
      this.writeSample(s0 + (s1 - s0) * frac);
      p += this.ratio;
    }
    this.phase = p - limit;
    this.prevSample = samples[limit - 1];
    return true;
  }
}
registerProcessor('${MIC_WORKLET_NAME}', QitsMicPcm16kProcessor);
`;
