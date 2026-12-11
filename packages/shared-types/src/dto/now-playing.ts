import { z } from "zod";
import { PlaybackModeSchema } from "./common.js";

export const NowPlayingSchema = z.object({
  isLive: z.boolean(), // false => "off air" / filler / silence
  type: z.enum(["track", "jingle", "external_relay", "filler", "silence"]),
  title: z.string().nullable(),
  artist: z.string().nullable(),
  album: z.string().nullable(),
  coverArtUrl: z.string().nullable(),
  startedAt: z.string().datetime().nullable(),
  durationMs: z.number().int().positive().nullable(),
  // true when durationMs is no reliable end: every PODCAST episode (it plays to its natural EOF;
  // durationMs is the feed's itunes:duration claim -- dynamic ads make files longer -- or an estimate).
  // UIs show "≈" and must not treat startedAt + durationMs as the real end; the api's ASAP external
  // streams wait for the item to change instead of cutting it. Absent = false.
  durationEstimated: z.boolean().optional(),
  /** A podcast episode is on air (v0.9.0): `artist` is the show's name. Absent from an older encoder. */
  isPodcast: z.boolean().optional(),
  mode: PlaybackModeSchema,
});
export type NowPlayingDTO = z.infer<typeof NowPlayingSchema>;
