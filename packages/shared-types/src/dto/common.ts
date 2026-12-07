import { z } from "zod";

export const RoleSchema = z.enum(["MANAGER", "ADMIN"]);
export type Role = z.infer<typeof RoleSchema>;

// PODCAST = a PodcastEpisode, streamed by the encoder straight from the publisher's enclosure URL
// (never stored in Garage) -- see ADR-0010 and dto/podcast.ts.
export const MediaKindSchema = z.enum(["SONG", "JINGLE", "AD", "VOICE_TRACK", "PODCAST"]);
export type MediaKind = z.infer<typeof MediaKindSchema>;

/** How a podcast clock-wheel step / schedule-rule item / queue item picks its episode. Deliberately
 * separate from SelectionStrategy (which picks from a filtered pool under separation rules):
 * LATEST = newest available episode by publishedAt, SECOND_LATEST = newest - 1, RANDOM = uniform
 * among available episodes (minus already-played ones when skipIfAlreadyPlayed). */
export const PodcastEpisodeSelectionSchema = z.enum(["LATEST", "SECOND_LATEST", "RANDOM"]);
export type PodcastEpisodeSelection = z.infer<typeof PodcastEpisodeSelectionSchema>;

/** UI labels; also the display title of a dynamic podcast item in a schedule rule. */
export const PODCAST_SELECTION_LABELS: Record<PodcastEpisodeSelection, string> = {
  LATEST: "Latest episode",
  SECOND_LATEST: "Second latest (latest − 1)",
  RANDOM: "Random episode",
};

export const SelectionStrategySchema = z.enum(["RANDOM", "LEAST_RECENTLY_PLAYED", "WEIGHTED_RECENCY"]);
export type SelectionStrategy = z.infer<typeof SelectionStrategySchema>;

export const JingleTypeSchema = z.enum([
  "STATION_ID",
  "SWEEPER",
  "SFX",
  "PROMO",
  "ADVERT",
  "OTHER",
]);
export type JingleType = z.infer<typeof JingleTypeSchema>;

export const ScheduledItemStatusSchema = z.enum([
  "PENDING",
  "PLAYED",
  "SKIPPED",
  "CANCELLED",
]);
export type ScheduledItemStatus = z.infer<typeof ScheduledItemStatusSchema>;

export const ExternalStreamStatusSchema = z.enum([
  "SCHEDULED",
  "PLAYING",
  "STOPPED",
  "FAILED",
  "CANCELLED",
]);
export type ExternalStreamStatus = z.infer<typeof ExternalStreamStatusSchema>;

export const PlaybackModeSchema = z.enum(["LIVE", "MANUAL"]);
export type PlaybackMode = z.infer<typeof PlaybackModeSchema>;

export const WeekdaySchema = z.number().int().min(0).max(6); // 0=Sun..6=Sat
export type Weekday = z.infer<typeof WeekdaySchema>;

export const ScheduleTriggerTypeSchema = z.enum(["ONE_TIME", "WEEKLY", "INTERVAL", "PLAY_COUNT"]);
export type ScheduleTriggerType = z.infer<typeof ScheduleTriggerTypeSchema>;

export const ScheduleInsertionModeSchema = z.enum(["ASAP", "AT_TIME"]);
export type ScheduleInsertionMode = z.infer<typeof ScheduleInsertionModeSchema>;

export const ExternalStreamEndBehaviorSchema = z.enum(["NATURAL", "AT_TIME", "AFTER_DURATION"]);
export type ExternalStreamEndBehavior = z.infer<typeof ExternalStreamEndBehaviorSchema>;
