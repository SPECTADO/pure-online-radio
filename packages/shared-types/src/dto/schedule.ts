import { z } from "zod";
import { MediaKindSchema, PodcastEpisodeSelectionSchema } from "./common.js";
import { PodcastItemRefShape, refinePodcastItemRef } from "./podcast.js";
import { refineScheduleTrigger, ScheduleTriggerSchema } from "./schedule-trigger.js";

/** One ordered song/jingle/ad/voice track/podcast episode in a ScheduleRule's block. Denormalized title/artist/
 * durationMs, same convention as QueueEntrySchema, so the UI never N+1s back to the
 * library. */
export const ScheduleRuleItemSchema = z.object({
  id: z.string(),
  order: z.number().int().nonnegative(),
  mediaKind: MediaKindSchema,
  mediaId: z.string(), // PODCAST: the PODCAST id (the episode is podcastEpisodeId / podcastSelection)
  // PODCAST: title = episode title (fixed) or PODCAST_SELECTION_LABELS[selection] (dynamic);
  // artist = podcast title; durationMs = episode.durationMs (fixed) or the api's 30 min fallback
  // estimate (dynamic, with durationEstimated true).
  title: z.string(),
  artist: z.string().nullable(),
  durationMs: z.number().int().positive(),
  // PODCAST only (null/null/false/false for every other kind): exactly one of podcastEpisodeId
  // (fixed) / podcastSelection (dynamic, resolved when the rule fires and again at play time).
  podcastEpisodeId: z.string().nullable(),
  podcastSelection: PodcastEpisodeSelectionSchema.nullable(),
  skipIfAlreadyPlayed: z.boolean(),
  durationEstimated: z.boolean(),
});
export type ScheduleRuleItemDTO = z.infer<typeof ScheduleRuleItemSchema>;

/** One item as submitted in UpsertScheduleRuleRequestSchema -- see refinePodcastItemRef. */
export const ScheduleRuleItemInputSchema = z
  .object({ mediaKind: MediaKindSchema, mediaId: z.string(), ...PodcastItemRefShape })
  .superRefine(refinePodcastItemRef);
export type ScheduleRuleItemInputDTO = z.infer<typeof ScheduleRuleItemInputSchema>;

export const ScheduleRuleSchema = ScheduleTriggerSchema.extend({
  id: z.string(),
  name: z.string(),
  isActive: z.boolean(),
  lastTriggeredAt: z.string().datetime().nullable(),
  items: z.array(ScheduleRuleItemSchema),
});
export type ScheduleRuleDTO = z.infer<typeof ScheduleRuleSchema>;

/** Create-and-replace-items, same "Upsert" convention as UpsertClockWheelRequestSchema:
 * used for both POST (create) and PATCH (update, replacing the whole item list). */
export const UpsertScheduleRuleRequestSchema = ScheduleTriggerSchema.extend({
  name: z.string().min(1),
  isActive: z.boolean().default(true),
  items: z
    .array(ScheduleRuleItemInputSchema)
    .min(1, "a schedule rule needs at least one item"),
}).superRefine(refineScheduleTrigger);
export type UpsertScheduleRuleRequestDTO = z.infer<typeof UpsertScheduleRuleRequestSchema>;
