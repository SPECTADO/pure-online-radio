import { z } from "zod";

/**
 * Listener counting (v0.5.0 brief §2, ADR-0020). Caddy sends the access-log line of every `.m3u8` request over UDP
 * to the api, which counts distinct clients (a salted hash of client IP + User-Agent, never stored). A listener is
 * a client that fetched a playlist within the last LISTENER_WINDOW_MS; every HLS player re-fetches its media
 * playlist every segment duration, so an active player is never older than a few seconds there.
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
});
export type ListenerCountDTO = z.infer<typeof ListenerCountSchema>;
