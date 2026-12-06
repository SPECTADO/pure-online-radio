/**
 * Mix timings and gain curves shared by the encoder's mixer and the control panel's Realtime monitor, so the
 * monitor replays the same fades and ducks. Pure functions, copied verbatim from the encoder
 * (apps/encoder/src/core/duck.ts, crossfadeEnvelope.ts, gainEnvelope.ts); keep both in step until the encoder
 * imports them from here.
 */

/** Music-under-mic duck timings (the encoder's DEFAULT_MIC_DUCK_OPTIONS). */
export const MIC_DUCK = {
  /** Time for a full duck-in (0 dB -> duck depth). */
  attackMs: 300,
  /** Time for a full release (duck depth -> 0 dB). */
  releaseMs: 1_000,
  /** How long the duck holds after the mic stops delivering audio while it is still mounted. */
  holdMs: 2_000,
} as const;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Converts a dB gain (e.g. a jingle's duckDb, typically negative) to a linear multiplier. */
export function dbToLinear(db: number): number {
  return 10 ** (db / 20);
}

/** Crossfade fade-out of the outgoing track: equal-power cos curve, 1 -> 0 over `durationMs` (0 => 0). */
export function equalPowerFadeOutGain(elapsedMs: number, durationMs: number): number {
  if (durationMs <= 0) return 0;
  const t = clamp01(elapsedMs / durationMs);
  return Math.cos(t * (Math.PI / 2));
}

/** Crossfade fade-in of the incoming track: equal-power sin curve, 0 -> 1 over `durationMs` (0 => 1, a hard cut). */
export function equalPowerFadeInGain(elapsedMs: number, durationMs: number): number {
  if (durationMs <= 0) return 1;
  const t = clamp01(elapsedMs / durationMs);
  return Math.sin(t * (Math.PI / 2));
}

/**
 * Jingle overlay gain: linear 0 -> 1 over `fadeInMs`, holds at 1, linear back to 0 over the final `fadeOutMs`
 * before `durationMs` (the encoder's JingleGainEnvelope).
 */
export function jingleGainAt(elapsedMs: number, durationMs: number, fadeInMs: number, fadeOutMs: number): number {
  if (elapsedMs < fadeInMs) {
    return fadeInMs > 0 ? clamp01(elapsedMs / fadeInMs) : 1;
  }
  const fadeOutStart = durationMs - fadeOutMs;
  if (elapsedMs > fadeOutStart) {
    return fadeOutMs > 0 ? clamp01((durationMs - elapsedMs) / fadeOutMs) : 0;
  }
  return 1;
}

/**
 * Music gain requested by a jingle: full duck (`duckDb`) exactly when the jingle is fully faded in, full music once
 * it has faded out -- `1 - (1 - duckGain) * jingleGain`, as in the encoder's mixer.
 */
export function jingleDuckGain(duckDb: number, jingleGain: number): number {
  return 1 - (1 - dbToLinear(duckDb)) * jingleGain;
}
