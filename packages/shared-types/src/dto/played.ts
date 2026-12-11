import { z } from "zod";
import { PlaybackMediaKindSchema } from "./reports.js";

/** Default and longest window of `GET /status/played` (the Listeners page's "played" list). */
export const PLAYED_HISTORY_DEFAULT_HOURS = 6;
export const PLAYED_HISTORY_MAX_HOURS = 24;

/** `?hours=` of GET /status/played: a whole number of hours >= 1, clamped to PLAYED_HISTORY_MAX_HOURS. */
export const PlayedHistoryQuerySchema = z.object({
  hours: z.coerce
    .number()
    .int()
    .min(1)
    .default(PLAYED_HISTORY_DEFAULT_HOURS)
    .transform((h) => Math.min(h, PLAYED_HISTORY_MAX_HOURS)),
});

export const PlaybackSourceSchema = z.enum(["CLOCK_WHEEL", "SCHEDULED_ITEM", "MANUAL", "EXTERNAL_STREAM", "LIVE_MIC"]);
export type PlaybackSource = z.infer<typeof PlaybackSourceSchema>;

/** One played item, from the playback history (titles as they were when it played). */
export const PlayedItemSchema = z.object({
  id: z.string(),
  mediaKind: PlaybackMediaKindSchema,
  source: PlaybackSourceSchema,
  title: z.string(),
  artist: z.string().nullable(),
  startedAt: z.string().datetime(),
  /** null while it plays (or when the end was never recorded). */
  endedAt: z.string().datetime().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  /** Listeners when it started; null when unknown. */
  listenersAtStart: z.number().int().nonnegative().nullable(),
});
export type PlayedItemDTO = z.infer<typeof PlayedItemSchema>;

/** GET /status/played (`system.view`): everything that started in the last `hours`, newest first. */
export const PlayedHistorySchema = z.object({
  hours: z.number().int().positive(),
  from: z.string().datetime(),
  timeZone: z.string(),
  items: z.array(PlayedItemSchema),
});
export type PlayedHistoryDTO = z.infer<typeof PlayedHistorySchema>;
