/** Limits and defaults for podcast (RSS) ingestion and playback -- see ADR-0010. */

export const FEED_FETCH_TIMEOUT_MS = 15_000;
export const FEED_MAX_BYTES = 20 * 1024 * 1024;
export const MAX_REDIRECTS = 5;
export const IMAGE_FETCH_TIMEOUT_MS = 10_000;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const AUDIO_PROXY_CONNECT_TIMEOUT_MS = 15_000;
/** Newest N episodes (by publishedAt) kept per refresh. */
export const MAX_EPISODES_PER_FEED = 1000;
/** Episodes no longer in the feed kept per podcast (newest first) for manual queueing; older unreferenced
 * ones are deleted at refresh, so a feed can't grow the table without bound. */
export const MAX_UNAVAILABLE_EPISODES_KEPT = 1000;
/** Used to estimate a duration from enclosure@length when the feed has no itunes:duration. */
export const PODCAST_ASSUMED_BITRATE_BPS = 128_000;
/** Duration assumed when neither itunes:duration nor enclosure@length is known (also the planning
 * estimate of a dynamic schedule-rule item, whose episode is only resolved when the rule fires).
 * Defined in shared-types so the control panel shows the same estimate. */
export { PODCAST_FALLBACK_DURATION_MS } from "@spectado/shared-types";
export const ESTIMATED_DURATION_MIN_MS = 60_000;
export const ESTIMATED_DURATION_MAX_MS = 6 * 3_600_000;
/** An itunes:duration longer than this is treated as bogus (-> estimated instead). */
export const MAX_ITUNES_DURATION_MS = 48 * 3_600_000;
export const DEFAULT_REFRESH_INTERVAL_MINUTES = 30;
export const MIN_REFRESH_INTERVAL_MINUTES = 5;
export const MAX_REFRESH_INTERVAL_MINUTES = 1440;
