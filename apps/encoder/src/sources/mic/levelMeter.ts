import { LIVE_MIC_LEVEL_FLOOR_DB } from "@spectado/shared-types";

/** Converts a linear amplitude (0..1 = full scale) to dBFS, floored at LIVE_MIC_LEVEL_FLOOR_DB (never -Infinity). */
export function amplitudeToDb(amplitude: number): number {
  if (!(amplitude > 0)) return LIVE_MIC_LEVEL_FLOOR_DB;
  return Math.max(LIVE_MIC_LEVEL_FLOOR_DB, 20 * Math.log10(amplitude));
}

/** RMS level of `samples[0..n)` in dBFS (sine at full scale = -3 dBFS), -Infinity for digital silence. */
export function rmsDb(samples: Float32Array, n = samples.length): number {
  if (n <= 0) return -Infinity;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const s = samples[i]!;
    sum += s * s;
  }
  return 10 * Math.log10(sum / n);
}

/**
 * Peak meter over incoming s16 PCM. `takeDb()` returns the peak since the previous call (for the periodic
 * `stats` message) and resets it; `maxDb` is the session-wide peak for the summary log.
 */
export class PeakMeter {
  private windowPeak = 0;
  private sessionPeak = 0;

  addInt16(pcm: Int16Array): void {
    let peak = this.windowPeak;
    for (let i = 0; i < pcm.length; i++) {
      const v = pcm[i]!;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    this.windowPeak = peak;
    if (peak > this.sessionPeak) this.sessionPeak = peak;
  }

  takeDb(): number {
    const db = amplitudeToDb(this.windowPeak / 32768);
    this.windowPeak = 0;
    return db;
  }

  get maxDb(): number {
    return amplitudeToDb(this.sessionPeak / 32768);
  }
}
