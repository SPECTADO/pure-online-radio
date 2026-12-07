import { Router } from "express";
import { prisma, type Podcast, type PodcastEpisode } from "@spectado/database";
import {
  CreatePodcastRequestSchema,
  PodcastEpisodeListQuerySchema,
  PodcastEpisodePageSchema,
  PodcastSchema,
  UpdatePodcastRequestSchema,
  type PodcastDTO,
  type PodcastEpisodeDTO,
} from "@spectado/shared-types";
import { logger } from "../../logger.js";
import { deleteObject } from "../../lib/storage.js";
import { proxyEpisodeAudio } from "./enclosureProxy.js";
import { FeedFetchError, createPodcastFromFeed, refreshPodcast } from "./podcastIngest.js";
import { allow, authOnly } from "../../middleware/routeAccess.js";

/**
 * Podcasts = RSS feeds whose episodes are streamed from the publisher (through the api's guarded
 * stream proxy, never cached -- ADR-0010). Feeds are fetched by the api (podcastIngest.ts) on create, on a schedule
 * (scheduler/podcastRefreshScheduler.ts) and on demand (POST /:id/refresh).
 */
export const podcastsRoutes = Router();

const EPISODE_ORDER = [{ publishedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }] as const;

type LatestEpisode = Pick<PodcastEpisode, "id" | "title" | "publishedAt">;

function toPodcastDTO(podcast: Podcast, episodeCount: number, latest: LatestEpisode | null): PodcastDTO {
  return {
    id: podcast.id,
    feedUrl: podcast.feedUrl,
    title: podcast.title,
    description: podcast.description,
    author: podcast.author,
    siteUrl: podcast.siteUrl,
    imageUrl: podcast.imageKey ? `/public/podcasts/${podcast.id}/image` : null,
    isActive: podcast.isActive,
    refreshIntervalMinutes: podcast.refreshIntervalMinutes,
    lastFetchedAt: podcast.lastFetchedAt?.toISOString() ?? null,
    lastFetchAttemptAt: podcast.lastFetchAttemptAt?.toISOString() ?? null,
    lastFetchError: podcast.lastFetchError,
    episodeCount,
    latestEpisode: latest
      ? { id: latest.id, title: latest.title, publishedAt: latest.publishedAt.toISOString() }
      : null,
    createdAt: podcast.createdAt.toISOString(),
  };
}

/** Lists are small (a station follows a handful of podcasts), so one count + one take:1 per podcast is fine. */
async function loadPodcastDTO(podcast: Podcast): Promise<PodcastDTO> {
  const [episodeCount, latest] = await Promise.all([
    prisma.podcastEpisode.count({ where: { podcastId: podcast.id, isAvailable: true } }),
    prisma.podcastEpisode.findFirst({
      where: { podcastId: podcast.id, isAvailable: true },
      orderBy: [...EPISODE_ORDER],
      select: { id: true, title: true, publishedAt: true },
    }),
  ]);
  return PodcastSchema.parse(toPodcastDTO(podcast, episodeCount, latest));
}

function toPodcastEpisodeDTO(
  episode: PodcastEpisode,
  plays: { lastPlayedAt: Date | null; playCount: number } | undefined,
): PodcastEpisodeDTO {
  return {
    id: episode.id,
    podcastId: episode.podcastId,
    title: episode.title,
    description: episode.description,
    publishedAt: episode.publishedAt.toISOString(),
    durationMs: episode.durationMs,
    durationEstimated: episode.durationEstimated,
    mimeType: episode.mimeType,
    isAvailable: episode.isAvailable,
    lastPlayedAt: plays?.lastPlayedAt?.toISOString() ?? null,
    playCount: plays?.playCount ?? 0,
  };
}

function findLivePodcast(id: string) {
  return prisma.podcast.findFirst({ where: { id, deletedAt: null } });
}

podcastsRoutes.get("/", authOnly(), async (_req, res) => {
  const podcasts = await prisma.podcast.findMany({ where: { deletedAt: null }, orderBy: { title: "asc" } });
  res.json(await Promise.all(podcasts.map(loadPodcastDTO)));
});

podcastsRoutes.post("/", allow("library.podcasts.subscribe"), async (req, res) => {
  const parsed = CreatePodcastRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }
  const feedUrl = new URL(parsed.data.feedUrl).href;

  const existing = await prisma.podcast.findUnique({ where: { feedUrl } });
  if (existing && !existing.deletedAt) {
    res.status(409).json({ error: "this feed is already added" });
    return;
  }

  try {
    const podcast = await createPodcastFromFeed(feedUrl, {
      createdById: req.user!.id,
      refreshIntervalMinutes: parsed.data.refreshIntervalMinutes,
    });
    res.status(201).json(await loadPodcastDTO(podcast));
  } catch (err) {
    if (err instanceof FeedFetchError) {
      res.status(422).json({ error: err.message });
      return;
    }
    throw err;
  }
});

// Registered before "/:id" so "episodes" is never taken for a podcast id.
// Authenticated proxy of an episode's enclosure for the control panel's preview player and the header
// Monitor's Realtime deck (a cross-origin publisher URL without CORS would be silent there). On-air
// playback goes through the same guarded proxy via a signed internal URL (enclosureProxy.ts).
podcastsRoutes.get("/episodes/:episodeId/audio", authOnly(), async (req, res) => {
  const episode = await prisma.podcastEpisode.findUnique({ where: { id: req.params.episodeId } });
  if (!episode) {
    res.status(404).json({ error: "episode not found" });
    return;
  }
  await proxyEpisodeAudio(episode, req, res, "preview");
});

podcastsRoutes.get("/:id", authOnly(), async (req, res) => {
  const podcast = await findLivePodcast(req.params.id);
  if (!podcast) {
    res.status(404).json({ error: "podcast not found" });
    return;
  }
  res.json(await loadPodcastDTO(podcast));
});

podcastsRoutes.patch("/:id", allow("library.podcasts.edit"), async (req, res) => {
  const parsed = UpdatePodcastRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }
  const existing = await findLivePodcast(req.params.id);
  if (!existing) {
    res.status(404).json({ error: "podcast not found" });
    return;
  }

  const { isActive, refreshIntervalMinutes } = parsed.data;
  const podcast = await prisma.podcast.update({
    where: { id: existing.id },
    data: {
      isActive,
      refreshIntervalMinutes,
      // Re-activating makes it due immediately (it wasn't refreshed while inactive).
      ...(isActive === true && !existing.isActive ? { lastFetchAttemptAt: null } : {}),
    },
  });
  res.json(await loadPodcastDTO(podcast));
});

/**
 * Soft delete (isActive=false, deletedAt=now) so history rows / played queue rows keep their episode;
 * re-adding the same feed URL revives the row. Blocked (409) while a clock-wheel step, a schedule rule
 * item or a manually queued item still references it -- same idea as the song delete guard
 * (lib/mediaReferences.ts); pending rotation filler is dropped instead and the fill engine refills.
 */
podcastsRoutes.delete("/:id", allow("library.podcasts.delete"), async (req, res) => {
  const podcast = await findLivePodcast(req.params.id);
  if (!podcast) {
    res.status(404).json({ error: "podcast not found" });
    return;
  }

  const [step, ruleItem, pendingManual] = await Promise.all([
    prisma.clockWheelStep.findFirst({
      where: { podcastId: podcast.id },
      select: { clockWheel: { select: { name: true } } },
    }),
    prisma.scheduleRuleItem.findFirst({
      where: { podcastId: podcast.id },
      select: { scheduleRule: { select: { name: true } } },
    }),
    prisma.scheduledItem.findFirst({
      where: { status: "PENDING", clockWheelStepId: null, podcastEpisode: { podcastId: podcast.id } },
      select: { id: true },
    }),
  ]);
  if (step) {
    res.status(409).json({ error: `still used by clock wheel "${step.clockWheel.name}" -- remove that step first` });
    return;
  }
  if (ruleItem) {
    res
      .status(409)
      .json({ error: `still used by schedule rule "${ruleItem.scheduleRule.name}" -- remove it from that rule first` });
    return;
  }
  if (pendingManual) {
    res.status(409).json({ error: "still pending in the queue -- remove it first" });
    return;
  }

  await prisma.$transaction([
    prisma.scheduledItem.deleteMany({
      where: { status: "PENDING", clockWheelStepId: { not: null }, podcastEpisode: { podcastId: podcast.id } },
    }),
    prisma.podcast.update({
      where: { id: podcast.id },
      data: { isActive: false, deletedAt: new Date(), imageKey: null, imageMimeType: null },
    }),
  ]);
  if (podcast.imageKey) {
    await deleteObject(podcast.imageKey).catch((err: unknown) => {
      logger.warn({ err, podcastId: podcast.id }, "failed to delete podcast image object");
    });
  }
  res.status(204).send();
});

podcastsRoutes.post("/:id/refresh", allow("library.podcasts.edit"), async (req, res) => {
  const podcast = await findLivePodcast(req.params.id);
  if (!podcast) {
    res.status(404).json({ error: "podcast not found" });
    return;
  }
  await refreshPodcast(podcast.id);
  const fresh = await findLivePodcast(podcast.id);
  res.json(await loadPodcastDTO(fresh ?? podcast));
});

podcastsRoutes.get("/:id/episodes", authOnly(), async (req, res) => {
  const parsed = PodcastEpisodeListQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid query", details: parsed.error.issues });
    return;
  }
  const podcast = await findLivePodcast(req.params.id);
  if (!podcast) {
    res.status(404).json({ error: "podcast not found" });
    return;
  }

  const { page, pageSize, search, includeUnavailable } = parsed.data;
  const where = {
    podcastId: podcast.id,
    ...(includeUnavailable ? {} : { isAvailable: true }),
    ...(search ? { title: { contains: search, mode: "insensitive" as const } } : {}),
  };
  const [total, episodes] = await Promise.all([
    prisma.podcastEpisode.count({ where }),
    prisma.podcastEpisode.findMany({
      where,
      orderBy: [...EPISODE_ORDER],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  const plays = episodes.length
    ? await prisma.playbackHistoryEntry.groupBy({
        by: ["podcastEpisodeId"],
        where: { podcastEpisodeId: { in: episodes.map((e) => e.id) } },
        _max: { startedAt: true },
        _count: { _all: true },
      })
    : [];
  const playsById = new Map(
    plays.map((row) => [row.podcastEpisodeId, { lastPlayedAt: row._max.startedAt, playCount: row._count._all }]),
  );

  res.json(
    PodcastEpisodePageSchema.parse({
      items: episodes.map((episode) => toPodcastEpisodeDTO(episode, playsById.get(episode.id))),
      total,
      page,
      pageSize,
    }),
  );
});
