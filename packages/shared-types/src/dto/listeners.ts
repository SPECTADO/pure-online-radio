import { z } from "zod";

/**
 * Listener counting (README "Listener counting"). Since v0.7.0 the count is the SUM of the outputs the encoder is
 * running, with the split kept (an output that is off counts 0):
 * - HLS (v0.5.0 brief §2, ADR-0020): Caddy writes the access-log line of every `.m3u8` request to a file tailed by
 *   the api, which counts distinct clients (a salted hash of client IP + User-Agent, never stored). A listener is a
 *   client that fetched a playlist within the last LISTENER_WINDOW_MS; every HLS player re-fetches its media playlist
 *   every segment duration, so an active player is never older than a few seconds there.
 * - Icecast (v0.6.0, ADR-0030): the api polls Icecast's `/admin/stats` every LISTENER_READING_INTERVAL_MS; a listener
 *   is an open connection, `/low` and `/high` summed.
 * The two definitions differ (distinct clients in 60 s vs open connections) and someone playing both outputs is
 * counted twice, so the total is an approximation.
 */
export const LISTENER_WINDOW_MS = 60_000;
/** How often the api computes the active count, tracks the minute's peak and publishes `radio.control.listeners`. */
export const LISTENER_READING_INTERVAL_MS = 10_000;
/** ListenerSample rows (one per minute) older than this are pruned by the api scheduler. */
export const LISTENER_SAMPLE_RETENTION_MONTHS = 25;

/**
 * A 0.5/0.6 api sends one count and (0.6) the `source` it came from, no split: it is read as all HLS (no `source`
 * or HLS) or all Icecast, so the total always equals hls + icecast.
 */
function upgradeLegacyListenerCount(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const o = raw as Record<string, unknown>;
  if (typeof o.listeners !== "number" || (o.hls !== undefined && o.icecast !== undefined)) return raw;
  const { source, ...rest } = o;
  return source === "ICECAST" ? { ...rest, hls: 0, icecast: o.listeners } : { ...rest, hls: o.listeners, icecast: 0 };
}

/**
 * GET /status/listeners and the `radio.control.listeners` broadcast: the live count and when it was read.
 * `listeners` is the total of the running outputs; `hls` and `icecast` are the split (an output that is off, or
 * whose source is unavailable, is 0), so `listeners === hls + icecast`.
 */
export const ListenerCountSchema = z.preprocess(
  upgradeLegacyListenerCount,
  z.object({
    listeners: z.number().int().nonnegative(),
    hls: z.number().int().nonnegative(),
    icecast: z.number().int().nonnegative(),
    at: z.string().datetime(),
  }),
);
export type ListenerCountDTO = z.infer<typeof ListenerCountSchema>;

/** Longest window `GET /status/listeners/history` serves (30 days, the Listeners page); larger `hours` values are
 * clamped to it. */
export const LISTENER_HISTORY_MAX_HOURS = 30 * 24;
/** Default window of `GET /status/listeners/history` (the System Status chart). */
export const LISTENER_HISTORY_DEFAULT_HOURS = 24;

/** `?hours=` of GET /status/listeners/history: a whole number of hours >= 1, clamped to LISTENER_HISTORY_MAX_HOURS. */
export const ListenerHistoryQuerySchema = z.object({
  hours: z.coerce
    .number()
    .int()
    .min(1)
    .default(LISTENER_HISTORY_DEFAULT_HOURS)
    .transform((h) => Math.min(h, LISTENER_HISTORY_MAX_HOURS)),
});

/** One bucket of the listener history: the ListenerSample minutes starting in [start, start + bucketMinutes). */
export const ListenerHistoryBucketSchema = z.object({
  /** UTC instant the bucket starts (aligned to a multiple of bucketMinutes since the epoch). */
  start: z.string().datetime(),
  /** Mean of the minutes' listeners (HLS + Icecast); null when the bucket has no samples (api down -- not zero). */
  avg: z.number().nullable(),
  /** Highest minute peak (10-second readings, the summed count); null when the bucket has no samples. */
  max: z.number().int().nullable(),
  /** Mean of the minutes' HLS and Icecast shares of `avg`; null when the bucket has no samples. */
  avgHls: z.number().nullable(),
  avgIcecast: z.number().nullable(),
});
export type ListenerHistoryBucketDTO = z.infer<typeof ListenerHistoryBucketSchema>;

/** GET /status/listeners/history (System Status and Listeners page charts, `system.view`). */
export const ListenerHistorySchema = z.object({
  hours: z.number().int().positive(),
  /** 5 for windows up to 24 h, 10 above. */
  bucketMinutes: z.number().int().positive(),
  /** StationSettings.timeZone, for the hour ticks. */
  timeZone: z.string(),
  from: z.string().datetime(),
  to: z.string().datetime(),
  /** The live count (same as GET /status/listeners). */
  current: ListenerCountSchema,
  /** Mean of every minute sample in the window; null without samples. */
  average: z.number().nullable(),
  /** The same mean for each output's share (they add up to `average`); null without samples. */
  averageHls: z.number().nullable(),
  averageIcecast: z.number().nullable(),
  /** Highest minute peak in the window and the minute it happened; null without samples. */
  peak: z.number().int().nullable(),
  peakAt: z.string().datetime().nullable(),
  /** Oldest first, covering [from, to); the last one is the bucket in progress. */
  buckets: z.array(ListenerHistoryBucketSchema),
});
export type ListenerHistoryDTO = z.infer<typeof ListenerHistorySchema>;
