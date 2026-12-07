import { z } from "zod";
import { MediaKindSchema, PodcastEpisodeSelectionSchema, ScheduledItemStatusSchema } from "./common.js";
import { PodcastItemRefShape, refinePodcastItemRef } from "./podcast.js";

/** A manager-queued or time-scheduled one-off item ("play this at/after time T"). */
export const QueueEntrySchema = z.object({
  id: z.string(),
  mediaKind: MediaKindSchema,
  // PODCAST: the concrete (planned/resolved) EPISODE id -- may still change at play time when
  // podcastSelection is non-null.
  mediaId: z.string(),
  // Denormalized for display so the queue/dashboard UI never has to N+1 back
  // to the library for a title -- artist is null for jingles/ads (neither has one).
  // PODCAST: title = episode title, artist = podcast title.
  title: z.string(),
  artist: z.string().nullable(),
  durationMs: z.number().int().positive(),
  scheduledFor: z.string().datetime().nullable(), // null = "as soon as due" (the manual queue)
  status: ScheduledItemStatusSchema,
  addedAt: z.string().datetime(),
  // Denormalized, same convention as title/artist -- null for a manually-queued or
  // ad-hoc one-off item; set when this row was materialized by a ScheduleRule firing.
  scheduleRuleName: z.string().nullable(),
  // Denormalized, same convention -- set when this row was materialized by the
  // clock-wheel fill engine instead (see apps/api/src/scheduler/clockWheelEngine.ts).
  clockWheelName: z.string().nullable(),
  // PODCAST only (null/null/false/false for every other kind): the podcast the episode belongs to,
  // the dynamic selection (non-null = re-resolved at play time; null = a fixed episode), the
  // skip-if-already-played toggle, and whether durationMs is an estimate (no itunes:duration).
  podcastId: z.string().nullable(),
  podcastSelection: PodcastEpisodeSelectionSchema.nullable(),
  skipIfAlreadyPlayed: z.boolean(),
  durationEstimated: z.boolean(),
});
export type QueueEntryDTO = z.infer<typeof QueueEntrySchema>;

/** For mediaKind PODCAST, `mediaId` is the PODCAST id plus exactly one of podcastEpisodeId (a fixed
 * episode) / podcastSelection ("queue latest" = podcastSelection LATEST) -- see refinePodcastItemRef. */
export const CreateQueueEntryRequestSchema = z
  .object({
    mediaKind: MediaKindSchema,
    mediaId: z.string(),
    scheduledFor: z.string().datetime().nullable().optional(),
    // Insert at the front of the manual queue (plays right after whatever's
    // currently airing) instead of appending to the back.
    playNext: z.boolean().optional(),
    ...PodcastItemRefShape,
  })
  .superRefine(refinePodcastItemRef);
export type CreateQueueEntryRequestDTO = z.infer<typeof CreateQueueEntryRequestSchema>;
