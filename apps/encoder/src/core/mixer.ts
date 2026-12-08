import { LIVE_MIC_DEFAULT_MUSIC_VOLUME } from "@spectado/shared-types";
import { dbToLinear } from "./gainEnvelope.js";
import { MicDuck, dbToGain } from "./duck.js";
import { LookaheadLimiter } from "./limiter.js";
import type { Logger } from "../util/logger.js";
import type { GainEnvelope, PrimarySlotKind, Source } from "./types.js";
import { FRAME_MS, FRAME_SAMPLES, FRAME_BYTES, SAMPLES_PER_CHANNEL_PER_FRAME, CHANNELS } from "./types.js";

const FRAME_MS_NS = BigInt(FRAME_MS) * 1_000_000n;
const SILENCE_FRAME = Buffer.alloc(FRAME_BYTES); // all-zero f32le frame, written when a tick fails
const TICK_ERROR_LOG_INTERVAL_MS = 10_000;
/**
 * Automatic mic-bus headroom while two or more presenters deliver audio at once (v0.4.0 multi-presenter): -3 dB on
 * the summed mics, ramped across one frame, so two voices at full level do not drive the master limiter as hard.
 * A single presenter stays at unity (bit-identical to before). The limiter still catches whatever peaks remain.
 */
export const MULTI_MIC_HEADROOM_DB = -3;
const MULTI_MIC_HEADROOM_GAIN = dbToLinear(MULTI_MIC_HEADROOM_DB);

/** Where finished frames go: one FIFO per output in production (core/pcmFanOut.ts), a collector in tests. */
export interface FrameSink {
  writeFrame(buf: Buffer): void;
}

interface JingleSlot {
  source: Source;
  envelope: GainEnvelope;
  /** Linear gain applied to the primary bus when this jingle is fully faded in (JinglePlayCommand.duckDb, converted). */
  duckGainLinear: number;
}

/**
 * Real-time audio graph, ticked once per 20 ms frame via a drift-corrected timer.
 *
 * Primary bus: exactly one `Source` at a time (queue track / silence / relay / filler), swapped via
 * `setPrimarySource` by queueController.
 *
 * Jingle overlay: 0 or 1 `Source` mounted via `setJingleSource`. Its fade envelope drives both the jingle's
 * own gain and the music duck it requests (`1 - (1 - duckGain) * jingleGain`); both are interpolated
 * linearly across each frame, so there is no 20 ms zipper.
 *
 * Mic overlay: any number of mic sources (one per presenter on air -- up to LIVE_MIC_MAX_SESSIONS -- plus, briefly,
 * a replaced session's tail), summed at unity -- the browser sets the mic level -- except that while two or more
 * deliver at once the mic sum gets MULTI_MIC_HEADROOM_DB of headroom (ramped). The music duck for the mic
 * (core/duck.ts) is keyed to the mic *delivering* audio (a non-null frame), with hold and dB ramps; it never
 * engages merely because a source is mounted. The combined music gain is min(micDuck, jingleDuck).
 *
 * Output: linear sum of everything, then one always-on, channel-linked look-ahead peak limiter
 * (core/limiter.ts, ceiling 0.98, 5 ms look-ahead): the same processing with or without overlays, and
 * bit-transparent (only delayed) while peaks stay under the ceiling. All per-tick buffers are preallocated.
 *
 * The tick body is guarded: an exception from any source or the sink is logged (rate-limited), a silent
 * frame is written instead, and the next tick is always scheduled -- one throw can never stop the clock. A mic
 * source that throws is handled on the spot instead: it is unmounted (and logged) and the rest of the frame is
 * mixed normally, so a faulty overlay cannot keep the station silent.
 */
export class Mixer {
  private primarySource: Source;
  private primaryKind: PrimarySlotKind;
  private jingleSlot: JingleSlot | null = null;
  private jingleElapsedFrames = 0;
  private lastJingleGain = 0;
  private lastJingleDuck = 1;
  private readonly micSources = new Set<Source>();
  private readonly micDuck: MicDuck;
  private musicVolumeLinear: number;
  private lastMicDuckGain = 1;
  private lastMicDuckEngaged = false;
  /** Gain applied to the mic sum at the end of the previous frame (1, or MULTI_MIC_HEADROOM_GAIN). */
  private lastMicBusGain = 1;
  /**
   * Called when the mic duck engages (the mic started delivering) or releases (hold over, or the source was
   * unmounted). Runs inside the frame render: keep it cheap. The Realtime monitor's `mic.ducked` follows it.
   */
  onMicDuckChange: ((engaged: boolean) => void) | null = null;
  private readonly limiter = new LookaheadLimiter();
  private readonly mix = new Float32Array(FRAME_SAMPLES);
  private readonly out = new Float32Array(FRAME_SAMPLES);
  private readonly outBytes = Buffer.from(this.out.buffer, this.out.byteOffset, this.out.byteLength);
  private timer: NodeJS.Timeout | null = null;
  private startTimeNs = 0n;
  private frameCount = 0;
  private underruns = 0;
  private running = false;
  private tickErrors = 0;
  private tickErrorsSinceLog = 0;
  private lastTickErrorLogAt = 0;

  constructor(
    initialPrimarySource: Source,
    initialPrimaryKind: PrimarySlotKind,
    private readonly sink: FrameSink,
    private readonly logger: Logger,
    musicVolume: number = LIVE_MIC_DEFAULT_MUSIC_VOLUME,
  ) {
    this.primarySource = initialPrimarySource;
    this.primaryKind = initialPrimaryKind;
    this.musicVolumeLinear = musicVolume;
    this.micDuck = new MicDuck(musicVolume);
  }

  /** Swaps the active primary source (e.g. silence -> queue track). */
  setPrimarySource(source: Source, kind: PrimarySlotKind): void {
    this.primarySource = source;
    this.primaryKind = kind;
  }

  get primarySlotKind(): PrimarySlotKind {
    return this.primaryKind;
  }

  /** Mounts a jingle overlay. `duckDb` is the JinglePlayCommand's ducking depth (dB, typically negative). */
  setJingleSource(source: Source, envelope: GainEnvelope, duckDb: number): void {
    this.jingleSlot = { source, envelope, duckGainLinear: dbToLinear(duckDb) };
    this.jingleElapsedFrames = 0;
  }

  clearJingleSource(): void {
    this.jingleSlot = null;
    this.jingleElapsedFrames = 0;
  }

  get jingleActive(): boolean {
    return this.jingleSlot !== null;
  }

  /** Mounts a mic source. It is summed whenever it returns a frame; the music ducks only while it does. */
  addMicSource(source: Source): void {
    this.micSources.add(source);
  }

  removeMicSource(source: Source): void {
    this.micSources.delete(source);
  }

  get micActive(): boolean {
    return this.micSources.size > 0;
  }

  /** Whether the music is currently ducked (or holding the duck) for the mic. */
  get micDuckEngaged(): boolean {
    return this.micDuck.engaged;
  }

  /** Music level under the mic (linear 0..1, the "music volume" slider). Applies to an active duck at once (ramped). */
  setMusicVolume(linear: number): void {
    this.musicVolumeLinear = linear;
    this.micDuck.setMusicVolume(linear);
  }

  get musicVolume(): number {
    return this.musicVolumeLinear;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startTimeNs = process.hrtime.bigint();
    this.frameCount = 0;
    this.logger.info({ frameMs: FRAME_MS, frameBytes: FRAME_BYTES }, "mixer started");
    this.scheduleNext(0);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.logger.info({ framesEmitted: this.frameCount, underruns: this.underruns, tickErrors: this.tickErrors }, "mixer stopped");
  }

  get underrunCount(): number {
    return this.underruns;
  }

  /**
   * Mixes the next frame and returns it (a view over a preallocated buffer, valid until the next call).
   * The tick loop writes it to the sink; tests call it directly.
   */
  renderFrame(): Buffer {
    const n = SAMPLES_PER_CHANNEL_PER_FRAME;
    const mix = this.mix;

    // --- primary ---
    const primaryFrame = this.primarySource.getFrame();
    if (!primaryFrame) this.underruns += 1;

    // --- mic(s): summed first so the duck knows whether any mic delivered this frame ---
    mix.fill(0);
    let micDelivering = false;
    let micsDelivering = 0;
    for (const source of this.micSources) {
      let frame: Float32Array | null;
      try {
        frame = source.getFrame();
      } catch (err) {
        // A broken mic source is unmounted so it cannot silence the whole station tick after tick; the
        // music and every other source keep playing.
        this.micSources.delete(source);
        this.noteTickError(err);
        continue;
      }
      if (!frame) continue;
      micDelivering = true;
      micsDelivering += 1;
      for (let i = 0; i < FRAME_SAMPLES; i++) mix[i]! += frame[i]!;
    }
    // Headroom for several presenters talking at once, ramped across the frame (no zipper on the switch).
    const busStart = this.lastMicBusGain;
    const busEnd = micsDelivering >= 2 ? MULTI_MIC_HEADROOM_GAIN : 1;
    this.lastMicBusGain = busEnd;
    if (busStart !== 1 || busEnd !== 1) {
      for (let k = 0; k < n; k++) {
        const g = busStart + (busEnd - busStart) * ((k + 1) / n);
        const i = k * CHANNELS;
        mix[i]! *= g;
        mix[i + 1]! *= g;
      }
    }

    // --- music gain: min(mic duck, jingle duck), both interpolated across the frame ---
    const micStart = this.lastMicDuckGain;
    const micEnd = dbToGain(this.micDuck.advance(micDelivering, this.micSources.size > 0, FRAME_MS));
    this.lastMicDuckGain = micEnd;
    const micDuckEngaged = this.micDuck.engaged;
    if (micDuckEngaged !== this.lastMicDuckEngaged) {
      this.lastMicDuckEngaged = micDuckEngaged;
      try {
        this.onMicDuckChange?.(micDuckEngaged);
      } catch (err) {
        // A failing listener (a status publish) must never cost a frame.
        this.noteTickError(err);
      }
    }

    let jingleStart = this.lastJingleGain;
    let jingleEnd = 0;
    let jDuckStart = this.lastJingleDuck;
    let jDuckEnd = 1;
    let jingleFrame: Float32Array | null = null;
    if (this.jingleSlot) {
      const { source, envelope, duckGainLinear } = this.jingleSlot;
      if (this.jingleElapsedFrames === 0) jingleStart = envelope.gainAt(0);
      this.jingleElapsedFrames += 1;
      jingleEnd = envelope.gainAt(this.jingleElapsedFrames * FRAME_MS);
      jDuckStart = 1 - (1 - duckGainLinear) * jingleStart;
      jDuckEnd = 1 - (1 - duckGainLinear) * jingleEnd;
      jingleFrame = source.getFrame();
    }
    this.lastJingleGain = jingleEnd;
    this.lastJingleDuck = jDuckEnd;

    const constantMusic = micStart === micEnd && jDuckStart === jDuckEnd;
    const musicConst = Math.min(micEnd, jDuckEnd);
    if (primaryFrame) {
      if (constantMusic && musicConst === 1) {
        for (let i = 0; i < FRAME_SAMPLES; i++) mix[i]! += primaryFrame[i]!;
      } else if (constantMusic) {
        for (let i = 0; i < FRAME_SAMPLES; i++) mix[i]! += primaryFrame[i]! * musicConst;
      } else {
        for (let k = 0; k < n; k++) {
          const t = (k + 1) / n;
          const g = Math.min(micStart + (micEnd - micStart) * t, jDuckStart + (jDuckEnd - jDuckStart) * t);
          const i = k * CHANNELS;
          mix[i]! += primaryFrame[i]! * g;
          mix[i + 1]! += primaryFrame[i + 1]! * g;
        }
      }
    }
    if (jingleFrame) {
      for (let k = 0; k < n; k++) {
        const g = jingleStart + (jingleEnd - jingleStart) * ((k + 1) / n);
        const i = k * CHANNELS;
        mix[i]! += jingleFrame[i]! * g;
        mix[i + 1]! += jingleFrame[i + 1]! * g;
      }
    }

    this.limiter.process(mix, this.out);
    return this.outBytes;
  }

  private scheduleNext(delayMs: number): void {
    this.timer = setTimeout(() => this.tick(), Math.max(0, delayMs));
  }

  private tick(): void {
    if (!this.running) return;
    try {
      this.sink.writeFrame(this.renderFrame());
    } catch (err) {
      this.noteTickError(err);
      try {
        this.sink.writeFrame(SILENCE_FRAME);
      } catch {
        // The sink itself is failing; nothing more to do this tick.
      }
    } finally {
      this.frameCount += 1;
      if (this.running) {
        // Drift correction: schedule frame N+1 at its ideal offset from the fixed start time.
        const idealElapsedNs = BigInt(this.frameCount) * FRAME_MS_NS;
        const actualElapsedNs = process.hrtime.bigint() - this.startTimeNs;
        this.scheduleNext(Number(idealElapsedNs - actualElapsedNs) / 1_000_000);
      }
    }
  }

  private noteTickError(err: unknown): void {
    this.tickErrors += 1;
    this.tickErrorsSinceLog += 1;
    const now = Date.now();
    if (now - this.lastTickErrorLogAt >= TICK_ERROR_LOG_INTERVAL_MS) {
      this.logger.error(
        { err, errorsSinceLastLog: this.tickErrorsSinceLog, totalErrors: this.tickErrors },
        "mixer tick threw; wrote silence and kept the clock running",
      );
      this.lastTickErrorLogAt = now;
      this.tickErrorsSinceLog = 0;
    }
  }
}
