/**
 * Clock offset between this browser and the server (the api, which shares the encoder's host clock), measured
 * NTP-style from GET /status/monitor's `serverTime`. The Realtime monitor needs it to turn the encoder's
 * `startedAt` timestamps into positions: encoderNow = Date.now() + offsetMs.
 *
 * Pure and framework-free so it can be unit-tested; the store does the fetching.
 */

/** A sample whose round trip took longer than this is too uncertain to use (its error bound is RTT/2). */
export const CLOCK_SYNC_MAX_RTT_MS = 500;
/** Samples taken per measurement; the one with the lowest RTT wins. */
export const CLOCK_SYNC_SAMPLES = 3;
/** How often the offset is re-measured while Realtime is on (it is also re-measured when the tab becomes visible). */
export const CLOCK_SYNC_INTERVAL_MS = 5 * 60 * 1000;

export interface ClockSample {
  /** server clock minus local clock, ms (add it to Date.now() to get server time). */
  offsetMs: number;
  rttMs: number;
}

/**
 * One request/response pair: `t0` local time when the request was sent, `t1` local time when the response
 * arrived, `serverMs` the server's clock when it answered. Assumes the server stamped the response halfway
 * through the round trip, so the error is at most RTT/2.
 */
export function offsetFromSample(t0: number, t1: number, serverMs: number): ClockSample {
  const rttMs = Math.max(0, t1 - t0);
  return { offsetMs: serverMs - (t0 + rttMs / 2), rttMs };
}

/** The lowest-RTT sample under CLOCK_SYNC_MAX_RTT_MS, or null when every sample was too slow (or there were none). */
export function pickBest(samples: readonly ClockSample[]): ClockSample | null {
  let best: ClockSample | null = null;
  for (const sample of samples) {
    if (!Number.isFinite(sample.offsetMs) || sample.rttMs > CLOCK_SYNC_MAX_RTT_MS) continue;
    if (!best || sample.rttMs < best.rttMs) best = sample;
  }
  return best;
}

/**
 * Takes `count` samples one after another with `sample()` (which performs one timed request and returns the
 * local send/receive times plus the server time, or throws), and returns the best one together with everything
 * the winning request returned (`extra`), so a caller can use the same response as its data snapshot. Failed
 * samples are skipped; resolves to null if none was usable.
 */
export async function measureOffset<T>(
  sample: () => Promise<{ t0: number; t1: number; serverMs: number; extra: T }>,
  count = CLOCK_SYNC_SAMPLES,
): Promise<{ best: ClockSample; extra: T; latestExtra: T } | null> {
  let best: { best: ClockSample; extra: T } | null = null;
  let latestExtra: T | undefined;
  let haveLatest = false;
  for (let i = 0; i < count; i++) {
    let result: Awaited<ReturnType<typeof sample>>;
    try {
      result = await sample();
    } catch {
      continue;
    }
    latestExtra = result.extra;
    haveLatest = true;
    const candidate = offsetFromSample(result.t0, result.t1, result.serverMs);
    if (pickBest([candidate]) && (!best || candidate.rttMs < best.best.rttMs)) {
      best = { best: candidate, extra: result.extra };
    }
  }
  if (!best || !haveLatest) return null;
  return { ...best, latestExtra: latestExtra as T };
}
