import { MIC_DUCK } from "@spectado/shared-types";

/** Gains at or below this are treated as silence (linear 0); also the deepest point of a dB ramp. */
export const DUCK_FLOOR_DB = -60;

export function gainToDb(linear: number): number {
  if (!(linear > 0)) return DUCK_FLOOR_DB;
  return Math.max(DUCK_FLOOR_DB, 20 * Math.log10(linear));
}

export function dbToGain(db: number): number {
  return db <= DUCK_FLOOR_DB ? 0 : 10 ** (db / 20);
}

export interface MicDuckOptions {
  /** Time for a full duck-in (0 dB -> duck depth). */
  attackMs: number;
  /** Time for a full release (duck depth -> 0 dB). */
  releaseMs: number;
  /** How long the duck holds after the mic stops delivering audio while it is still mounted. */
  holdMs: number;
}

/** Shared with the control panel's Realtime monitor, which models the same duck (shared-types MIC_DUCK). */
export const DEFAULT_MIC_DUCK_OPTIONS: MicDuckOptions = { ...MIC_DUCK };

/**
 * Music-under-mic duck, as a per-frame state machine (pure; time advances by `frameMs` per `advance`).
 *
 *  - Ducks only while the mic is *delivering* audio -- never merely because a mic source is mounted or a
 *    session is authorised/connecting.
 *  - Holds the duck up to `holdMs` after the last delivered frame (an underrun or a reconnect), then releases;
 *    re-ducks as soon as audio resumes.
 *  - When no mic source is mounted any more (drain finished) the release starts immediately.
 *  - Ramps are linear in dB, at a rate that covers the full duck depth in `attackMs` / `releaseMs` -- or, when the
 *    target moved further than that (the music volume was changed while ducked, e.g. 0 % -> 60 %), the whole
 *    distance of that move. (Rating every ramp by the new depth alone made 0 % -> 60 % take ~13 s and
 *    60 % -> 100 % ~4 s; see the regression test.)
 *
 * `musicVolume` is the linear music level under the mic (0..1); its dB value is the duck depth.
 */
export class MicDuck {
  private readonly options: MicDuckOptions;
  private depthDb: number;
  private currentDb = 0;
  private holdRemainingMs = 0;
  /** Target of the ramp in progress, and the distance it had to cover when it started. */
  private rampTargetDb = 0;
  private rampSpanDb = 0;

  constructor(musicVolume: number, options: Partial<MicDuckOptions> = {}) {
    this.options = { ...DEFAULT_MIC_DUCK_OPTIONS, ...options };
    this.depthDb = gainToDb(musicVolume);
  }

  setMusicVolume(linear: number): void {
    this.depthDb = gainToDb(linear);
  }

  /** Current music gain in dB (0 = not ducked). */
  get gainDb(): number {
    return this.currentDb;
  }

  get gain(): number {
    return dbToGain(this.currentDb);
  }

  /** Whether the duck is engaged (delivering or holding), i.e. ramping toward/sitting at the duck depth. */
  get engaged(): boolean {
    return this.holdRemainingMs > 0;
  }

  /**
   * Advances one frame. `delivering`: the mic produced audio this frame. `mounted`: a mic source is still in
   * the mixer. Returns the gain in dB at the end of the frame.
   */
  advance(delivering: boolean, mounted: boolean, frameMs: number): number {
    if (delivering) this.holdRemainingMs = this.options.holdMs;
    else if (!mounted) this.holdRemainingMs = 0;
    else this.holdRemainingMs = Math.max(0, this.holdRemainingMs - frameMs);

    const targetDb = this.holdRemainingMs > 0 ? this.depthDb : 0;
    if (targetDb !== this.rampTargetDb) {
      this.rampTargetDb = targetDb;
      this.rampSpanDb = Math.abs(this.currentDb - targetDb);
    }
    const span = Math.max(1, -this.depthDb, this.rampSpanDb);
    if (this.currentDb > targetDb) {
      this.currentDb = Math.max(targetDb, this.currentDb - (span * frameMs) / this.options.attackMs);
    } else if (this.currentDb < targetDb) {
      this.currentDb = Math.min(targetDb, this.currentDb + (span * frameMs) / this.options.releaseMs);
    }
    return this.currentDb;
  }
}
