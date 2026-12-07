import type { LiveMicFormat } from "@spectado/shared-types";
import type { Source } from "../core/types.js";
import { SAMPLES_PER_CHANNEL_PER_FRAME, FRAME_SAMPLES } from "../core/types.js";
import type { Logger } from "../util/logger.js";
import { MicDecoder, type MicDecoderOptions, type MicDecoderStats } from "./mic/micDecoder.js";
import { MicPlayoutBuffer, type PlayoutBufferConfig } from "./mic/playoutBuffer.js";
import { PeakMeter } from "./mic/levelMeter.js";

/** What MicSource needs from a decoder (MicDecoder; tests inject a fake that needs no ffmpeg). */
export interface MicDecoderLike {
  write(chunk: Buffer): boolean;
  end(): void;
  abort(): void;
  readonly stats: MicDecoderStats;
}

export type MicDecoderFactory = (
  options: Pick<MicDecoderOptions, "format" | "sessionId" | "line" | "logger" | "onPcm" | "onClosed">,
) => MicDecoderLike;

export interface MicSourceOptions {
  sessionId: string;
  logger: Logger;
  /** Wall clock (ms) for the playout hold and latency bound. Injected by tests. */
  now?: () => number;
  /** Overrides for the playout buffer tuning (tests). */
  playoutConfig?: Partial<PlayoutBufferConfig>;
  /** Creates one connection's decoder; defaults to a real ffmpeg MicDecoder. */
  createDecoder?: MicDecoderFactory;
}

export interface MicSourceStats {
  bufferMs: number;
  targetMs: number;
  underruns: number;
}

const defaultCreateDecoder: MicDecoderFactory = (options) => new MicDecoder(options);

/**
 * Cap of the "still in flight" part of `playoutLagMs`: a few chunk intervals (LIVE_MIC_TIMESLICE_MS, 250 ms) plus
 * transport. Longer without decoded audio means the link is stalled, and nothing better than this can be known.
 */
const MAX_IN_FLIGHT_MS = 1_000;

/**
 * The live-mic overlay source. Each websocket connection of the session gets its own disposable decoder
 * (sources/mic/micDecoder.ts: MediaRecorder Opus chunks in, mono f32 48 kHz out); all of them feed one playout
 * buffer (sources/mic/playoutBuffer.ts) that the mixer reads, duplicated to stereo at unity gain. The mic level is
 * set in the browser; nothing here scales it.
 *
 * `getFrame()` returns null whenever no mic audio is being delivered (before the first playback, during a hold or
 * an underrun, after the end) -- the mixer keys its music duck on non-null frames. The returned array is owned by
 * this source and reused: it is valid until the next `getFrame()` call.
 *
 * Lines: `beginStream(format)` starts a new decoder for a newly attached socket; the previous one (if any) has its
 * input closed and its remaining output is still played until the new decoder delivers its first samples, which
 * are spliced in (old tail faded out, new audio faded in). `endStream()` closes the current decoder's input when its
 * socket dropped, so the audio already received still plays out.
 *
 * An unexpected exit of the current decoder calls `onDecoderFailed` (the controller closes the socket with 4500 and
 * the client reconnects with a fresh recorder).
 */
export class MicSource implements Source {
  readonly sessionId: string;
  /** Set by the owner: the current connection's decoder died on its own (crash, corrupt stream, spawn failure). */
  onDecoderFailed: (() => void) | null = null;
  /**
   * Set by the owner: the current line (the attached socket's decoder, input still open) delivered its first decoded
   * samples. This -- not a received chunk -- is the proof that the connection carries audio the encoder can play.
   */
  onLineAudio: (() => void) | null = null;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly createDecoder: MicDecoderFactory;
  private readonly buffer: MicPlayoutBuffer;
  /** The current line's decoder; null before the first socket and after its input was closed. */
  private decoder: MicDecoderLike | null = null;
  /** The most recently started decoder, whether or not its input is still open. */
  private newest: MicDecoderLike | null = null;
  /** Whether `newest` delivered samples yet (until then, older decoders' output is still played). */
  private newestDelivered = false;
  /** Earlier lines' decoders whose input is closed but whose output may still arrive. */
  private readonly retiring = new Set<MicDecoderLike>();
  /** Decoders whose output is still accepted into the playout buffer. */
  private readonly feeding = new Set<MicDecoderLike>();
  private readonly meter = new PeakMeter();
  /** Peak of what was actually played into the mix (for the `live.levels` talking flag; see takeAirLevelDb). */
  private readonly airMeter = new PeakMeter();
  private readonly mono = new Float32Array(SAMPLES_PER_CHANNEL_PER_FRAME);
  private readonly stereo = new Float32Array(FRAME_SAMPLES);
  private draining = false;
  /** Sources whose tail must finish before this one starts playing (see `playAfter`). */
  private waitFor: MicSource[] = [];
  private onDrained: (() => void) | null = null;
  private drainedNotified = false;
  private destroyed = false;
  private readonly startedAtMs: number;
  private firstAudioAtMs: number | null = null;
  /** When the newest decoded samples were pushed into the playout buffer. */
  private lastPcmAtMs: number | null = null;
  private lines = 0;
  private readonly totals = { chunksIn: 0, bytesIn: 0, droppedChunks: 0, ignoredChunks: 0, decoderFailures: 0, decoderStalls: 0, maxPendingBytes: 0 };

  constructor(options: MicSourceOptions) {
    this.sessionId = options.sessionId;
    this.logger = options.logger;
    this.now = options.now ?? Date.now;
    this.createDecoder = options.createDecoder ?? defaultCreateDecoder;
    this.buffer = new MicPlayoutBuffer(options.playoutConfig, this.now);
    this.startedAtMs = this.now();
  }

  /** Starts a new line (a socket attached) whose chunks are in `format`. */
  beginStream(format: LiveMicFormat): void {
    if (this.destroyed || this.draining) return;
    this.endStream();
    this.lines += 1;
    const line = this.lines;
    let decoder: MicDecoderLike | null = null;
    decoder = this.createDecoder({
      format,
      sessionId: this.sessionId,
      line,
      logger: this.logger,
      onPcm: (samples) => this.handlePcm(decoder!, samples),
      onClosed: (expected) => this.handleDecoderClosed(decoder!, expected),
    });
    this.decoder = decoder;
    this.newest = decoder;
    this.newestDelivered = false;
    this.feeding.add(decoder);
  }

  /** The current line ended (its socket dropped): close its decoder's input; what it already received still plays. */
  endStream(): void {
    const decoder = this.decoder;
    if (!decoder) return;
    this.decoder = null;
    this.retiring.add(decoder);
    decoder.end();
  }

  /** Adds one received MediaRecorder chunk of the current line. */
  pushChunk(chunk: Buffer): void {
    if (this.destroyed || this.draining || !this.decoder) {
      this.totals.ignoredChunks += 1;
      return;
    }
    this.decoder.write(chunk);
  }

  /**
   * Holds this source's playback until every source in `previous` has finished (drained or been destroyed), so
   * a new session never plays over the tail of the one before it. Input is still buffered meanwhile; the playout
   * buffer's latency bound trims the extra depth afterwards if it is large.
   */
  playAfter(previous: readonly MicSource[]): void {
    this.waitFor = previous.filter((p) => !p.done);
  }

  /** True once nothing more will ever be played (drained, faded out, or destroyed). */
  get done(): boolean {
    return this.destroyed || (this.draining && this.buffer.finished);
  }

  getFrame(): Float32Array | null {
    if (this.destroyed) return null;
    if (this.waitFor.length) {
      this.waitFor = this.waitFor.filter((p) => !p.done);
      if (this.waitFor.length) return null;
    }
    const delivered = this.buffer.read(this.mono);
    if (this.draining && this.buffer.finished) this.notifyDrained();
    if (!delivered) return null;

    if (this.firstAudioAtMs === null) {
      this.firstAudioAtMs = this.now();
      this.logger.info(
        { sessionId: this.sessionId, msSinceStart: this.firstAudioAtMs - this.startedAtMs, holdMs: this.buffer.config.holdMs },
        "mic source: first audio on air",
      );
    }
    const mono = this.mono;
    const stereo = this.stereo;
    this.airMeter.addFloat32(mono);
    for (let i = 0, j = 0; i < mono.length; i++, j += 2) {
      const s = mono[i]!;
      stereo[j] = s;
      stereo[j + 1] = s;
    }
    return stereo;
  }

  /**
   * Stops accepting input, lets the current decoder finish what it received, plays out everything buffered (the
   * last frame faded), then calls `onDrained` (asynchronously, outside the mixer tick).
   */
  drain(onDrained: () => void): void {
    if (this.destroyed) {
      queueMicrotask(onDrained);
      return;
    }
    this.draining = true;
    this.onDrained = onDrained;
    this.endStream();
    // With decoders still running, endInput() follows when the last of them has closed (handleDecoderClosed).
    if (this.feeding.size === 0) this.finishInput();
  }

  /** Fades out within one frame (<= 20 ms) instead of playing the buffer out; still ends via `onDrained`. */
  fadeOutNow(): void {
    this.buffer.abort();
    for (const d of [...this.retiring]) this.abortDecoder(d);
    if (this.decoder) {
      const d = this.decoder;
      this.decoder = null;
      this.abortDecoder(d);
    }
    if (this.draining && this.buffer.finished) this.notifyDrained();
  }

  /** Whether a decoder may still deliver audio (bounds how long a drain can take beyond `bufferedMs`). */
  get decoding(): boolean {
    return this.feeding.size > 0;
  }

  /** Audio buffered for playout right now, in ms. */
  get bufferedMs(): number {
    return this.buffer.depthMs;
  }

  /**
   * Estimated time until the mic audio the browser has captured up to now is played into the mix: the playout hold
   * still to run, plus everything buffered, plus -- while a socket is attached -- the audio recorded since the newest
   * decoded samples arrived (still in the browser's recorder or on its way; at most `maxInFlightMs`, so a stalled
   * link cannot inflate it), plus the tails this source waits for (`playAfter`). In steady state this is the
   * capture-to-mix latency (chunk interval + hold). 0 once nothing more will be played. QueueController uses it to
   * start the next song only after the presenter's words up to the click are on air.
   */
  playoutLagMs(maxInFlightMs: number = MAX_IN_FLIGHT_MS): number {
    if (this.done) return 0;
    let lag = this.buffer.holdRemainingMs + this.buffer.depthMs;
    if (this.decoder && this.lastPcmAtMs !== null) {
      lag += Math.min(maxInFlightMs, Math.max(0, this.now() - this.lastPcmAtMs));
    }
    for (const previous of this.waitFor) lag += previous.playoutLagMs(maxInFlightMs);
    return lag;
  }

  stats(): MicSourceStats {
    return {
      bufferMs: Math.round(this.buffer.depthMs),
      targetMs: this.buffer.config.holdMs,
      underruns: this.buffer.stats.underruns,
    };
  }

  /** Peak input level (dBFS, floored) since the previous call. */
  takeLevelDb(): number {
    return this.meter.takeDb();
  }

  /**
   * Peak level (dBFS, floored) of the audio played into the mix since the previous call -- what listeners hear now,
   * about the playout hold later than the input level above. Drives the `live.levels` talking flag.
   */
  takeAirLevelDb(): number {
    return this.airMeter.takeDb();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.onDrained = null;
    for (const d of [...this.retiring]) this.abortDecoder(d);
    if (this.decoder) this.abortDecoder(this.decoder);
    this.decoder = null;
    const t = this.totals;
    const b = this.buffer.stats;
    this.logger.info(
      {
        sessionId: this.sessionId,
        durationSec: Math.round((this.now() - this.startedAtMs) / 100) / 10,
        lines: this.lines,
        chunksIn: t.chunksIn,
        bytesIn: t.bytesIn,
        droppedChunks: t.droppedChunks,
        ignoredChunks: t.ignoredChunks,
        decoderFailures: t.decoderFailures,
        decoderStalls: t.decoderStalls,
        maxPendingBytes: t.maxPendingBytes,
        underruns: b.underruns,
        trims: b.trims,
        trimmedMs: Math.round(b.trimmedMs),
        overflowMs: Math.round(b.overflowMs),
        splices: b.splices,
        maxDepthMs: Math.round(b.maxDepthMs),
        peakDb: Math.round(this.meter.maxDb * 10) / 10,
      },
      "mic source session summary",
    );
  }

  private handlePcm(decoder: MicDecoderLike, samples: Float32Array): void {
    if (this.destroyed || !this.feeding.has(decoder)) return;
    if (decoder === this.newest && !this.newestDelivered) {
      // The new line has audio: older lines' leftovers stop here and the two are spliced.
      this.newestDelivered = true;
      for (const old of [...this.feeding]) if (old !== decoder) this.abortDecoder(old);
      this.buffer.markSplice();
      this.meter.addFloat32(samples);
      this.buffer.push(samples);
      this.lastPcmAtMs = this.now();
      if (decoder === this.decoder) this.onLineAudio?.();
      return;
    }
    this.meter.addFloat32(samples);
    this.buffer.push(samples);
    this.lastPcmAtMs = this.now();
  }

  private handleDecoderClosed(decoder: MicDecoderLike, expected: boolean): void {
    this.feeding.delete(decoder);
    this.retiring.delete(decoder);
    this.accumulate(decoder.stats);
    if (this.destroyed) return;
    if (decoder === this.decoder) {
      this.decoder = null;
      if (!expected) {
        this.totals.decoderFailures += 1;
        this.logger.warn({ sessionId: this.sessionId, line: this.lines }, "mic source: decoder failed");
        this.onDecoderFailed?.();
      }
    }
    if (this.draining && this.feeding.size === 0) this.finishInput();
  }

  private abortDecoder(decoder: MicDecoderLike): void {
    this.feeding.delete(decoder);
    this.retiring.add(decoder);
    decoder.abort();
  }

  private finishInput(): void {
    this.buffer.endInput();
    if (this.buffer.finished) this.notifyDrained();
  }

  private notifyDrained(): void {
    if (this.drainedNotified || !this.onDrained) return;
    this.drainedNotified = true;
    const callback = this.onDrained;
    this.onDrained = null;
    queueMicrotask(callback);
  }

  private accumulate(s: MicDecoderStats): void {
    const t = this.totals;
    t.chunksIn += s.chunksIn;
    t.bytesIn += s.bytesIn;
    t.droppedChunks += s.droppedChunks;
    t.decoderStalls += s.stalls;
    t.maxPendingBytes = Math.max(t.maxPendingBytes, s.maxPendingBytes);
  }
}
