import type { MicDecoderStats } from "../micDecoder.js";
import type { MicDecoderFactory, MicDecoderLike } from "../../micSource.js";

type FactoryOptions = Parameters<MicDecoderFactory>[0];

/**
 * A decoder that needs no ffmpeg: every chunk written is raw f32le mono samples, delivered synchronously. `end()`
 * closes at once (expected); `crash()` closes unexpectedly; `hold()` keeps chunks until `release()` (a slow decoder).
 */
export class FakeMicDecoder implements MicDecoderLike {
  readonly stats: MicDecoderStats = { chunksIn: 0, bytesIn: 0, droppedChunks: 0, samplesOut: 0, maxPendingBytes: 0, stalls: 0, stderrLines: 0 };
  ended = false;
  aborted = false;
  closed = false;
  private held: Buffer[] | null = null;

  constructor(readonly options: FactoryOptions) {}

  write(chunk: Buffer): boolean {
    if (this.ended || this.closed) {
      this.stats.droppedChunks += 1;
      return false;
    }
    this.stats.chunksIn += 1;
    this.stats.bytesIn += chunk.length;
    if (this.held) this.held.push(chunk);
    else this.deliver(chunk);
    return true;
  }

  /** Emits `samples` as decoder output directly (as if decoded from an earlier chunk). */
  emit(samples: Float32Array): void {
    if (!this.closed && !this.aborted) this.options.onPcm(samples);
  }

  hold(): void {
    this.held = [];
  }

  release(): void {
    const held = this.held ?? [];
    this.held = null;
    for (const chunk of held) this.deliver(chunk);
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    if (!this.held) this.close(true);
  }

  /** Finishes a held decoder after `end()`: delivers what it held, then closes. */
  finish(): void {
    this.release();
    if (this.ended) this.close(true);
  }

  abort(): void {
    this.aborted = true;
    this.close(true);
  }

  crash(): void {
    this.close(false);
  }

  private deliver(chunk: Buffer): void {
    if (this.aborted) return;
    const samples = new Float32Array(chunk.length / 4);
    new Uint8Array(samples.buffer).set(chunk);
    this.stats.samplesOut += samples.length;
    this.options.onPcm(samples);
  }

  private close(expected: boolean): void {
    if (this.closed) return;
    this.closed = true;
    this.options.onClosed(expected);
  }
}

/** A MicDecoderFactory that records every decoder it creates. */
export function fakeDecoderFactory(created: FakeMicDecoder[] = []): { factory: MicDecoderFactory; created: FakeMicDecoder[] } {
  return {
    factory: (options) => {
      const d = new FakeMicDecoder(options);
      created.push(d);
      return d;
    },
    created,
  };
}

/** Encodes mono float samples as one fake chunk (raw f32le). */
export function f32Chunk(samples: ArrayLike<number>): Buffer {
  const f = Float32Array.from(samples);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength);
}

/** `ms` of a 1 kHz sine at `amplitude`, mono 48 kHz, continuing the phase from sample index `offset`. */
export function toneSamples(ms: number, amplitude: number, offset = 0): Float32Array {
  const n = Math.round(ms * 48);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 1000 * (offset + i)) / 48_000);
  return out;
}
