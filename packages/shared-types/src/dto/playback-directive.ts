import { z } from "zod";
import { MediaKindSchema } from "./common.js";

/**
 * Response contract for GET /internal/playback/next — the encoder's only
 * source of truth for "what should play now". `url` depends on mediaKind:
 * SONG/JINGLE/AD/VOICE_TRACK get a short-lived presigned S3 GET URL (the
 * encoder never holds its own storage credentials); PODCAST gets a signed URL
 * of the api's guarded stream proxy, which streams the publisher's enclosure
 * (never cached -- ADR-0010). The encoder never opens a feed-supplied URL itself.
 */
export const TrackDirectiveSchema = z.object({
  type: z.literal("track"),
  requestId: z.string(), // idempotency key: retries of the same requestId must not double-consume state
  mediaKind: MediaKindSchema,
  mediaId: z.string(),
  title: z.string(),
  artist: z.string().nullable(),
  // API-relative path (e.g. "/library/songs/{id}/cover-art"), same convention
  // as SongDTO.coverArtUrl -- null for jingles/ads/voice tracks, which have no cover art.
  // PODCAST: "/public/podcasts/{podcastId}/image" (public route) or null when it has no image.
  coverArtUrl: z.string().nullable(),
  durationMs: z.number().int().positive(),
  // true when durationMs is an estimate (PODCAST without itunes:duration). Absent = false. A PODCAST
  // ends on the stream's natural EOF; durationMs only drives planning/countdown and a backstop.
  durationEstimated: z.boolean().optional(),
  // SONG/JINGLE/AD/VOICE_TRACK: a short-lived presigned Garage GET URL.
  // PODCAST: <INTERNAL_API_URL>/internal/podcast-episodes/:id/stream?exp=&sig= -- the api proxies the
  // publisher's enclosure through its private-network guard (ADR-0010).
  url: z.string().url(),
  // When the URL stops working (presigned / signed). The encoder ignores this field for every kind today.
  urlExpiresAt: z.string().datetime(),
  // The claimed queue row. Lets the encoder report a PODCAST that never produced audio
  // (POST /internal/playback/failed) so it isn't counted as aired. Absent on older apis.
  scheduledItemId: z.string().optional(),
  // Already-resolved (defaults applied, clamped to durationMs -- see
  // resolveMixPoints) crossfade points. Null for JINGLE/AD/VOICE_TRACK/PODCAST: only
  // SONG-to-SONG transitions crossfade, see QueueController.beginCrossfade.
  mixInPointMs: z.number().int().nonnegative().nullable(),
  mixInDurationMs: z.number().int().nonnegative().nullable(),
  mixOutPointMs: z.number().int().nonnegative().nullable(),
  mixOutDurationMs: z.number().int().nonnegative().nullable(),
});
export type TrackDirectiveDTO = z.infer<typeof TrackDirectiveSchema>;

export const ExternalRelayDirectiveSchema = z.object({
  type: z.literal("external_relay"),
  requestId: z.string(),
  relayId: z.string(),
  url: z.string().url(),
  until: z.string().datetime(),
});
export type ExternalRelayDirectiveDTO = z.infer<typeof ExternalRelayDirectiveSchema>;

export const SilenceDirectiveSchema = z.object({
  type: z.literal("silence"),
  requestId: z.string(),
  reason: z.enum(["queue-empty", "library-empty", "resolution-error"]),
  retryAfterMs: z.number().int().positive(),
});
export type SilenceDirectiveDTO = z.infer<typeof SilenceDirectiveSchema>;

export const PlaybackDirectiveSchema = z.discriminatedUnion("type", [
  TrackDirectiveSchema,
  ExternalRelayDirectiveSchema,
  SilenceDirectiveSchema,
]);
export type PlaybackDirectiveDTO = z.infer<typeof PlaybackDirectiveSchema>;

/** POST /internal/playback/failed -- the encoder reports a claimed PODCAST item whose stream never produced
 * audio (publisher 503, DNS failure, ...). The api drops its history row and marks the row SKIPPED, so
 * skip-if-already-played rules don't treat an episode that never aired as played. */
export const PlaybackFailedReportSchema = z.object({
  scheduledItemId: z.string().min(1),
});
export type PlaybackFailedReportDTO = z.infer<typeof PlaybackFailedReportSchema>;
