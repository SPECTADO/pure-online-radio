import { z } from "zod";
import { type MediaKind, type PodcastEpisodeSelection, PodcastEpisodeSelectionSchema } from "./common.js";

/**
 * Podcasts = RSS feeds the api refreshes periodically (apps/api/src/modules/podcasts/). Episode audio is
 * never stored: the encoder streams PodcastEpisode.enclosureUrl straight from the publisher (ADR-0010).
 * A podcast is played through mediaKind PODCAST on queue entries, clock-wheel steps and schedule-rule
 * items, either as a fixed episode or dynamically via PodcastEpisodeSelection (LATEST / SECOND_LATEST /
 * RANDOM, re-resolved at play time) with an optional skipIfAlreadyPlayed toggle.
 */

/** Duration assumed for an episode whose feed gives neither itunes:duration nor enclosure@length, and the planning
 * estimate (durationEstimated: true) of a dynamic LATEST / SECOND_LATEST / RANDOM item before it is resolved. */
export const PODCAST_FALLBACK_DURATION_MS = 30 * 60_000;

export const PodcastLatestEpisodeSchema = z.object({
  id: z.string(),
  title: z.string(),
  publishedAt: z.string().datetime(),
});
export type PodcastLatestEpisodeDTO = z.infer<typeof PodcastLatestEpisodeSchema>;

export const PodcastSchema = z.object({
  id: z.string(),
  feedUrl: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  author: z.string().nullable(),
  siteUrl: z.string().nullable(),
  // API-relative "/public/podcasts/{id}/image" (public route serving the Garage copy), null when no image.
  imageUrl: z.string().nullable(),
  isActive: z.boolean(),
  refreshIntervalMinutes: z.number().int().positive(),
  lastFetchedAt: z.string().datetime().nullable(), // last successful fetch+parse
  lastFetchAttemptAt: z.string().datetime().nullable(),
  lastFetchError: z.string().nullable(), // null after a success
  episodeCount: z.number().int().nonnegative(), // available episodes only
  latestEpisode: PodcastLatestEpisodeSchema.nullable(),
  createdAt: z.string().datetime(),
});
export type PodcastDTO = z.infer<typeof PodcastSchema>;

const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), "must be an http(s) URL");

const refreshIntervalMinutes = z.number().int().min(5).max(1440);

/** POST /podcasts -- the api fetches + parses the feed synchronously (422 when it can't). */
export const CreatePodcastRequestSchema = z.object({
  feedUrl: httpUrl,
  refreshIntervalMinutes: refreshIntervalMinutes.optional(),
});
export type CreatePodcastRequestDTO = z.infer<typeof CreatePodcastRequestSchema>;

/** PATCH /podcasts/:id. `isActive: true` also schedules an immediate refresh. */
export const UpdatePodcastRequestSchema = z.object({
  isActive: z.boolean().optional(),
  refreshIntervalMinutes: refreshIntervalMinutes.optional(),
});
export type UpdatePodcastRequestDTO = z.infer<typeof UpdatePodcastRequestSchema>;

export const PodcastEpisodeSchema = z.object({
  id: z.string(),
  podcastId: z.string(),
  title: z.string(),
  description: z.string().nullable(), // plain text
  publishedAt: z.string().datetime(),
  durationMs: z.number().int().positive(), // effective duration -- an estimate when durationEstimated
  durationEstimated: z.boolean(),
  mimeType: z.string(),
  // false once the episode left the feed: never picked by LATEST/SECOND_LATEST/RANDOM, but a fixed
  // (manually chosen) reference still plays.
  isAvailable: z.boolean(),
  lastPlayedAt: z.string().datetime().nullable(), // from PlaybackHistoryEntry
  playCount: z.number().int().nonnegative(),
});
export type PodcastEpisodeDTO = z.infer<typeof PodcastEpisodeSchema>;

/** GET /podcasts/:id/episodes query (newest first). */
export const PodcastEpisodeListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  search: z.string().trim().max(200).optional(), // case-insensitive title contains
  // Not z.coerce.boolean(): that turns the query string "false" into true.
  includeUnavailable: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});
export type PodcastEpisodeListQueryDTO = z.infer<typeof PodcastEpisodeListQuerySchema>;

export const PodcastEpisodePageSchema = z.object({
  items: z.array(PodcastEpisodeSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});
export type PodcastEpisodePageDTO = z.infer<typeof PodcastEpisodePageSchema>;

/**
 * Podcast reference fields shared by queue-entry and schedule-rule-item requests (spread into the object,
 * then `.superRefine(refinePodcastItemRef)`). For mediaKind PODCAST, `mediaId` is the PODCAST id and exactly
 * one of podcastEpisodeId (a fixed episode) / podcastSelection (dynamic, re-resolved at play time) is set;
 * skipIfAlreadyPlayed = skip the item when the resolved episode has already aired (no fallback to an older
 * one). For every other kind all three must be absent/null/false.
 */
export const PodcastItemRefShape = {
  podcastEpisodeId: z.string().nullable().default(null),
  podcastSelection: PodcastEpisodeSelectionSchema.nullable().default(null),
  skipIfAlreadyPlayed: z.boolean().default(false),
};

export function refinePodcastItemRef(
  v: {
    mediaKind: MediaKind;
    podcastEpisodeId: string | null;
    podcastSelection: PodcastEpisodeSelection | null;
    skipIfAlreadyPlayed: boolean;
  },
  ctx: z.RefinementCtx,
): void {
  if (v.mediaKind === "PODCAST") {
    if ((v.podcastEpisodeId === null) === (v.podcastSelection === null)) {
      ctx.addIssue({
        code: "custom",
        message: "a podcast item needs exactly one of podcastEpisodeId or podcastSelection",
        path: ["podcastSelection"],
      });
    }
    return;
  }
  if (v.podcastEpisodeId !== null || v.podcastSelection !== null || v.skipIfAlreadyPlayed) {
    ctx.addIssue({
      code: "custom",
      message: "podcast fields are only allowed when mediaKind is PODCAST",
      path: ["mediaKind"],
    });
  }
}

/** Clock-wheel step rule: PODCAST needs podcastId + podcastSelection and no categoryId/tag (selectionStrategy
 * is stored as RANDOM and ignored); every other kind needs podcastId/podcastSelection null and
 * skipIfAlreadyPlayed false. Used by PickRuleInputSchema (dto/clock-wheel.ts). */
export function refinePickRule(
  v: {
    mediaKind: MediaKind;
    categoryId: string | null;
    tag: string | null;
    podcastId: string | null;
    podcastSelection: PodcastEpisodeSelection | null;
    skipIfAlreadyPlayed: boolean;
  },
  ctx: z.RefinementCtx,
): void {
  if (v.mediaKind === "PODCAST") {
    if (!v.podcastId) {
      ctx.addIssue({ code: "custom", message: "a podcast step needs a podcastId", path: ["podcastId"] });
    }
    if (v.podcastSelection === null) {
      ctx.addIssue({
        code: "custom",
        message: "a podcast step needs a podcastSelection",
        path: ["podcastSelection"],
      });
    }
    if (v.categoryId !== null || v.tag !== null) {
      ctx.addIssue({
        code: "custom",
        message: "categoryId/tag are not allowed on a podcast step",
        path: ["categoryId"],
      });
    }
    return;
  }
  if (v.podcastId !== null || v.podcastSelection !== null || v.skipIfAlreadyPlayed) {
    ctx.addIssue({
      code: "custom",
      message: "podcast fields are only allowed when mediaKind is PODCAST",
      path: ["mediaKind"],
    });
  }
}
