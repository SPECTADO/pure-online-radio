import { prisma } from "@spectado/database";
import { logger } from "../logger.js";
import { refreshPodcast } from "../modules/podcasts/podcastIngest.js";
import { PODCAST_REFRESH_MAX_PER_TICK } from "./constants.js";

/**
 * Refreshes up to PODCAST_REFRESH_MAX_PER_TICK due podcasts per tick, sequentially, oldest attempt first.
 * Due = active, not deleted, and never attempted or last attempted >= refreshIntervalMinutes ago (failed
 * attempts count too, so a broken feed is retried on its interval, not every tick). Runs under its own
 * nonOverlapping guard (scheduler/index.ts): a slow publisher only delays other podcast refreshes, never
 * the clock-wheel fill.
 */
export async function evaluatePodcastRefresh(now: Date): Promise<void> {
  // refreshIntervalMinutes is per row, so "due" can't be a single SQL bound -- the list is small.
  const candidates = await prisma.podcast.findMany({
    where: { isActive: true, deletedAt: null },
    select: { id: true, lastFetchAttemptAt: true, refreshIntervalMinutes: true },
  });
  const due = candidates
    .filter(
      (p) =>
        p.lastFetchAttemptAt === null ||
        p.lastFetchAttemptAt.getTime() <= now.getTime() - p.refreshIntervalMinutes * 60_000,
    )
    .sort((a, b) => (a.lastFetchAttemptAt?.getTime() ?? 0) - (b.lastFetchAttemptAt?.getTime() ?? 0))
    .slice(0, PODCAST_REFRESH_MAX_PER_TICK);

  for (const podcast of due) {
    try {
      await refreshPodcast(podcast.id, new Date());
    } catch (err) {
      // refreshPodcast records feed problems itself; this is only a DB-level failure.
      logger.error({ err, podcastId: podcast.id }, "podcast refresh crashed");
    }
  }
}
