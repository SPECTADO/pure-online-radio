import { z } from "zod";
import { StreamOutputModeSchema } from "./stream-settings.js";

/**
 * Listener counting. The api counts from the source that matches the ACTIVE output mode (README "Listener
 * counting"):
 * - HLS (v0.5.0 brief §2, ADR-0020): Caddy writes the access-log line of every `.m3u8` request to a file tailed by
 *   the api, which counts distinct clients (a salted hash of client IP + User-Agent, never stored). A listener is a
 *   client that fetched a playlist within the last LISTENER_WINDOW_MS; every HLS player re-fetches its media playlist
 *   every segment duration, so an active player is never older than a few seconds there.
 * - Icecast (v0.6.0, ADR-0023): the api polls Icecast's `/admin/stats` every LISTENER_READING_INTERVAL_MS; a listener
 *   is an open connection, `/low` and `/high` summed.
 */
export const LISTENER_WINDOW_MS = 60_000;
/** How often the api computes the active count, tracks the minute's peak and publishes `radio.control.listeners`. */
export const LISTENER_READING_INTERVAL_MS = 10_000;
/** ListenerSample rows (one per minute) older than this are pruned by the api scheduler. */
export const LISTENER_SAMPLE_RETENTION_MONTHS = 25;

/** GET /status/listeners and the `radio.control.listeners` broadcast: the live count and when it was read. */
export const ListenerCountSchema = z.object({
  listeners: z.number().int().nonnegative(),
  at: z.string().datetime(),
  /** Which source counted it (v0.6.0): the active output mode at the reading. Absent from pre-0.6 apis. */
  source: StreamOutputModeSchema.optional(),
});
export type ListenerCountDTO = z.infer<typeof ListenerCountSchema>;

/** Longest window `GET /status/listeners/history` serves; larger `hours` values are clamped to it. */
export const LISTENER_HISTORY_MAX_HOURS = 48;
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
  /** Mean of the minutes' distinct listeners; null when the bucket has no samples (api down -- not zero). */
  avg: z.number().nullable(),
  /** Highest minute peak (10-second readings); null when the bucket has no samples. */
  max: z.number().int().nullable(),
});
export type ListenerHistoryBucketDTO = z.infer<typeof ListenerHistoryBucketSchema>;

/** GET /status/listeners/history (System Status chart, `system.view`). */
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
  /** Highest minute peak in the window and the minute it happened; null without samples. */
  peak: z.number().int().nullable(),
  peakAt: z.string().datetime().nullable(),
  /** Oldest first, covering [from, to); the last one is the bucket in progress. */
  buckets: z.array(ListenerHistoryBucketSchema),
});
export type ListenerHistoryDTO = z.infer<typeof ListenerHistorySchema>;
