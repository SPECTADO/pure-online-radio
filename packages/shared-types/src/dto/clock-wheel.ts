import { z } from "zod";
import { MediaKindSchema, PodcastEpisodeSelectionSchema, SelectionStrategySchema, WeekdaySchema } from "./common.js";
import { refinePickRule } from "./podcast.js";

export const PickRuleSchema = z.object({
  id: z.string(),
  order: z.number().int().nonnegative(),
  mediaKind: MediaKindSchema,
  // Stored/returned as RANDOM and ignored for PODCAST steps (they use podcastSelection instead).
  selectionStrategy: SelectionStrategySchema,
  categoryId: z.string().nullable(), // null = all categories; always null for PODCAST
  tag: z.string().nullable(), // always null for PODCAST
  // PODCAST only (null/null/false for every other kind): which podcast, how to pick its episode
  // (resolved when the fill engine plans the step and re-resolved at play time), and whether to skip
  // the step when that episode has already aired (no fallback to an older episode).
  podcastId: z.string().nullable().default(null),
  podcastSelection: PodcastEpisodeSelectionSchema.nullable().default(null),
  skipIfAlreadyPlayed: z.boolean().default(false),
});
export type PickRuleDTO = z.infer<typeof PickRuleSchema>;

/** A step as submitted in UpsertClockWheelRequestSchema -- see refinePickRule for the PODCAST rules. */
export const PickRuleInputSchema = PickRuleSchema.omit({ id: true, order: true }).superRefine(refinePickRule);
export type PickRuleInputDTO = z.infer<typeof PickRuleInputSchema>;

export const ClockWheelSlotSchema = z.object({
  id: z.string(),
  weekdays: z.array(WeekdaySchema),
  startTime: z.string(), // "HH:mm"
  endTime: z.string(), // "HH:mm"
});
export type ClockWheelSlotDTO = z.infer<typeof ClockWheelSlotSchema>;

export const ClockWheelSchema = z.object({
  id: z.string(),
  name: z.string(),
  isActive: z.boolean(),
  // Server-computed; exactly one wheel has this true (the required fallback). Absent
  // from UpsertClockWheelRequestSchema below -- it's never client-settable.
  isDefault: z.boolean(),
  slots: z.array(ClockWheelSlotSchema),
  steps: z.array(PickRuleSchema),
});
export type ClockWheelDTO = z.infer<typeof ClockWheelSchema>;

export const UpsertClockWheelRequestSchema = z.object({
  name: z.string().min(1),
  isActive: z.boolean().default(true),
  slots: z.array(ClockWheelSlotSchema.omit({ id: true })),
  // order is always derived from array position server-side, same convention as
  // ScheduleRuleItem in UpsertScheduleRuleRequestSchema -- never client-submitted.
  steps: z.array(PickRuleInputSchema),
});
export type UpsertClockWheelRequestDTO = z.infer<typeof UpsertClockWheelRequestSchema>;
