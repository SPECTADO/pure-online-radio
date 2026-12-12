import type { ListenerHistoryBucketDTO } from "@spectado/shared-types";

const MINUTE_MS = 60_000;

/** A ListenerSample row: the minute starting at `at`. */
export interface HistorySample {
  at: Date;
  listeners: number;
  peak: number;
  hlsListeners: number;
  icecastListeners: number;
}

/** 5-minute buckets up to a day (288 points), 10-minute ones up to 48 h (288), hourly ones above (720 for 30 days). */
export function bucketMinutesFor(hours: number): number {
  if (hours <= 24) return 5;
  return hours <= 48 ? 10 : 60;
}

/**
 * The window GET /status/listeners/history covers: `hours` back from the end of the bucket in progress, so the
 * newest bucket is always the current one and every bucket boundary is a multiple of the bucket size since the
 * epoch (stable across refreshes).
 */
export function historyWindow(hours: number, bucketMinutes: number, now: number): { from: Date; to: Date } {
  const bucketMs = bucketMinutes * MINUTE_MS;
  const to = Math.floor(now / bucketMs) * bucketMs + bucketMs;
  return { from: new Date(to - hours * 60 * MINUTE_MS), to: new Date(to) };
}

export interface ListenerHistoryStats {
  buckets: ListenerHistoryBucketDTO[];
  average: number | null;
  peak: number | null;
  peakAt: string | null;
  averageHls: number | null;
  averageIcecast: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Buckets the minute samples of [from, to): mean of `listeners` (and of each output's share) and highest `peak` per bucket, null for buckets
 * without samples (the api was down -- a quiet station writes zero rows, not none). Also the window's overall
 * mean and peak (earliest minute on a tie).
 */
export function buildListenerHistory(
  samples: readonly HistorySample[],
  from: Date,
  to: Date,
  bucketMinutes: number,
): ListenerHistoryStats {
  const bucketMs = bucketMinutes * MINUTE_MS;
  const start = from.getTime();
  const count = Math.max(0, Math.ceil((to.getTime() - start) / bucketMs));
  const acc = Array.from({ length: count }, () => ({ sum: 0, hls: 0, icecast: 0, n: 0, max: 0 }));
  let sum = 0;
  let hlsSum = 0;
  let icecastSum = 0;
  let n = 0;
  let peak: HistorySample | null = null;
  for (const s of samples) {
    const t = s.at.getTime();
    if (t < start || t >= to.getTime()) continue;
    const b = acc[Math.floor((t - start) / bucketMs)]!;
    b.sum += s.listeners;
    b.hls += s.hlsListeners;
    b.icecast += s.icecastListeners;
    b.n++;
    b.max = Math.max(b.max, s.peak);
    sum += s.listeners;
    hlsSum += s.hlsListeners;
    icecastSum += s.icecastListeners;
    n++;
    if (!peak || s.peak > peak.peak || (s.peak === peak.peak && t < peak.at.getTime())) peak = s;
  }
  return {
    buckets: acc.map((b, i) => ({
      start: new Date(start + i * bucketMs).toISOString(),
      avg: b.n > 0 ? round2(b.sum / b.n) : null,
      max: b.n > 0 ? b.max : null,
      avgHls: b.n > 0 ? round2(b.hls / b.n) : null,
      avgIcecast: b.n > 0 ? round2(b.icecast / b.n) : null,
    })),
    average: n > 0 ? round2(sum / n) : null,
    peak: peak ? peak.peak : null,
    peakAt: peak ? peak.at.toISOString() : null,
    averageHls: n > 0 ? round2(hlsSum / n) : null,
    averageIcecast: n > 0 ? round2(icecastSum / n) : null,
  };
}
