import type { Prisma, PodcastEpisodeSelection } from "@spectado/database";

/**
 * How a podcast clock-wheel step / schedule-rule item / queue item turns into a concrete episode
 * (ADR-0010). Deliberately separate from the song SelectionStrategy machinery: no separation rules, no
 * category/tag pool -- just "newest", "newest - 1" or "any", over the podcast's AVAILABLE episodes
 * (isAvailable = still in the feed), with an optional skip-if-already-aired rule that never falls back
 * to an older episode.
 */

export interface EpisodeCandidate {
  id: string;
  publishedAt: Date;
  createdAt: Date;
  durationMs: number;
}

/** publishedAt desc, createdAt desc, id desc -- the one episode ordering used everywhere. */
export function sortEpisodesNewestFirst<T extends EpisodeCandidate>(episodes: T[]): T[] {
  return [...episodes].sort(
    (a, b) =>
      b.publishedAt.getTime() - a.publishedAt.getTime() ||
      b.createdAt.getTime() - a.createdAt.getTime() ||
      (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
}

/**
 * LATEST        -> newest; null when skipIfAlreadyPlayed and it has been played (no fallback to older)
 * SECOND_LATEST -> newest - 1 (null with fewer than 2 episodes); same skip rule
 * RANDOM        -> uniform pick from the episodes (minus playedIds when skipIfAlreadyPlayed); empty -> null
 */
export function selectPodcastEpisode<T extends EpisodeCandidate>(
  episodes: T[],
  selection: PodcastEpisodeSelection,
  opts: { skipIfAlreadyPlayed: boolean; playedIds: ReadonlySet<string>; random?: () => number },
): T | null {
  const sorted = sortEpisodesNewestFirst(episodes);

  if (selection === "RANDOM") {
    const pool = opts.skipIfAlreadyPlayed ? sorted.filter((e) => !opts.playedIds.has(e.id)) : sorted;
    if (pool.length === 0) return null;
    const index = Math.min(pool.length - 1, Math.floor((opts.random ?? Math.random)() * pool.length));
    return pool[index]!;
  }

  const picked = sorted[selection === "LATEST" ? 0 : 1];
  if (!picked) return null;
  if (opts.skipIfAlreadyPlayed && opts.playedIds.has(picked.id)) return null;
  return picked;
}

/** Root client or an interactive-transaction client -- both expose the same delegates. */
type Db = Prisma.TransactionClient;

/** Episode ids (among `episodeIds`) that have aired at least once, plus -- when countPendingAsPlayed --
 * those already planned in a PENDING queue row (excluding `excludeScheduledItemId`). */
async function findPlayedIds(
  db: Db,
  episodeIds: string[],
  opts: { countPendingAsPlayed: boolean; excludeScheduledItemId?: string },
): Promise<Set<string>> {
  if (episodeIds.length === 0) return new Set();
  const [history, pending] = await Promise.all([
    db.playbackHistoryEntry.findMany({
      where: { podcastEpisodeId: { in: episodeIds } },
      select: { podcastEpisodeId: true },
      distinct: ["podcastEpisodeId"],
    }),
    opts.countPendingAsPlayed
      ? db.scheduledItem.findMany({
          where: {
            podcastEpisodeId: { in: episodeIds },
            status: "PENDING",
            ...(opts.excludeScheduledItemId ? { id: { not: opts.excludeScheduledItemId } } : {}),
          },
          select: { podcastEpisodeId: true },
          distinct: ["podcastEpisodeId"],
        })
      : Promise.resolve([]),
  ]);
  const ids = new Set<string>();
  for (const row of [...history, ...pending]) if (row.podcastEpisodeId) ids.add(row.podcastEpisodeId);
  return ids;
}

/**
 * Resolves a dynamic podcast reference to a concrete episode. null when the podcast is inactive/deleted,
 * has no matching episode, or the skip rule applies.
 *
 * `countPendingAsPlayed` is true only for the clock-wheel fill engine's plan-time de-dup (two LATEST+skip
 * steps inside the planning horizon must not both plan the same episode, RANDOM+skip must not plan
 * duplicates). Everything that puts an item on air "now" -- a schedule rule firing, a manual add, the
 * claim itself -- uses resolvePodcastEpisodeForAir instead: skip means "has aired" (a history row), and
 * an episode that is merely planned for later must not drop time-bound content (claim-time
 * revalidation already de-duplicates whichever of the two rows plays second).
 */
export async function resolvePodcastEpisode(
  db: Db,
  p: {
    podcastId: string;
    selection: PodcastEpisodeSelection;
    skipIfAlreadyPlayed: boolean;
    countPendingAsPlayed: boolean;
    excludeScheduledItemId?: string;
    random?: () => number;
  },
): Promise<EpisodeCandidate | null> {
  const podcast = await db.podcast.findFirst({
    where: { id: p.podcastId, isActive: true, deletedAt: null },
    select: { id: true },
  });
  if (!podcast) return null;

  const episodes = await db.podcastEpisode.findMany({
    where: { podcastId: p.podcastId, isAvailable: true },
    orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { id: true, publishedAt: true, createdAt: true, durationMs: true },
    take: p.selection === "RANDOM" ? undefined : 2,
  });

  // LATEST/SECOND_LATEST only ever look at the one candidate they'd return.
  const relevant =
    p.selection === "RANDOM" ? episodes : episodes.slice(p.selection === "LATEST" ? 0 : 1, p.selection === "LATEST" ? 1 : 2);
  const playedIds = p.skipIfAlreadyPlayed
    ? await findPlayedIds(
        db,
        relevant.map((e) => e.id),
        { countPendingAsPlayed: p.countPendingAsPlayed, excludeScheduledItemId: p.excludeScheduledItemId },
      )
    : new Set<string>();

  return selectPodcastEpisode(episodes, p.selection, {
    skipIfAlreadyPlayed: p.skipIfAlreadyPlayed,
    playedIds,
    random: p.random,
  });
}

/** resolvePodcastEpisode for a time-bound trigger (schedule rule firing, manual add, claim): pending
 * (planned-but-not-aired) queue rows never count as played -- see resolvePodcastEpisode. */
export function resolvePodcastEpisodeForAir(
  db: Db,
  p: { podcastId: string; selection: PodcastEpisodeSelection; skipIfAlreadyPlayed: boolean; random?: () => number },
): Promise<EpisodeCandidate | null> {
  return resolvePodcastEpisode(db, { ...p, countPendingAsPlayed: false });
}

/** Has this episode aired at least once (any PlaybackHistoryEntry)? */
export async function isEpisodePlayed(db: Db, episodeId: string): Promise<boolean> {
  const row = await db.playbackHistoryEntry.findFirst({ where: { podcastEpisodeId: episodeId }, select: { id: true } });
  return row !== null;
}
