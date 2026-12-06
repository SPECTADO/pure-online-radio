import { LIVE_MIC_LEVEL_FLOOR_DB } from "@spectado/shared-types";

/** Converts a linear amplitude (0..1 = full scale) to dBFS, floored at LIVE_MIC_LEVEL_FLOOR_DB (never -Infinity). */
export function amplitudeToDb(amplitude: number): number {
  if (!(amplitude > 0)) return LIVE_MIC_LEVEL_FLOOR_DB;
  return Math.max(LIVE_MIC_LEVEL_FLOOR_DB, 20 * Math.log10(amplitude));
}

/**
 * Peak meter over decoded float PCM (full scale = 1.0). `takeDb()` returns the peak since the previous call (for
 * the periodic `stats` message) and resets it; `maxDb` is the session-wide peak for the summary log.
 */
export class PeakMeter {
  private windowPeak = 0;
  private sessionPeak = 0;

  addFloat32(samples: Float32Array): void {
    let peak = this.windowPeak;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i]!;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    this.windowPeak = peak;
    if (peak > this.sessionPeak) this.sessionPeak = peak;
  }

  takeDb(): number {
    const db = amplitudeToDb(this.windowPeak);
    this.windowPeak = 0;
    return db;
  }

  get maxDb(): number {
    return amplitudeToDb(this.sessionPeak);
  }
}
