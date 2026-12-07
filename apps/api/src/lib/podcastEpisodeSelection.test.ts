import { describe, expect, it } from "vitest";
import {
  resolvePodcastEpisode,
  resolvePodcastEpisodeForAir,
  selectPodcastEpisode,
  sortEpisodesNewestFirst,
  type EpisodeCandidate,
} from "./podcastEpisodeSelection.js";

const day = (d: number) => new Date(Date.UTC(2026, 11, d));
const ep = (id: string, published: number, created = 1): EpisodeCandidate => ({
  id,
  publishedAt: day(published),
  createdAt: day(created),
  durationMs: 60_000,
});

const E3 = ep("e3", 3);
const E2 = ep("e2", 2);
const E1 = ep("e1", 1);
// Deliberately not newest-first: feed/DB order must not matter.
const episodes = [E1, E3, E2];
const none = new Set<string>();

describe("selectPodcastEpisode", () => {
  it("LATEST and SECOND_LATEST", () => {
    expect(selectPodcastEpisode(episodes, "LATEST", { skipIfAlreadyPlayed: false, playedIds: none })).toBe(E3);
    expect(selectPodcastEpisode(episodes, "SECOND_LATEST", { skipIfAlreadyPlayed: false, playedIds: none })).toBe(E2);
  });

  it("returns null when there is no such episode", () => {
    expect(selectPodcastEpisode([E1], "SECOND_LATEST", { skipIfAlreadyPlayed: false, playedIds: none })).toBeNull();
    expect(selectPodcastEpisode([], "LATEST", { skipIfAlreadyPlayed: false, playedIds: none })).toBeNull();
    expect(selectPodcastEpisode([], "RANDOM", { skipIfAlreadyPlayed: false, playedIds: none })).toBeNull();
  });

  it("skip-if-played never falls back to an older episode", () => {
    expect(selectPodcastEpisode(episodes, "LATEST", { skipIfAlreadyPlayed: true, playedIds: new Set(["e3"]) })).toBeNull();
    expect(
      selectPodcastEpisode(episodes, "SECOND_LATEST", { skipIfAlreadyPlayed: true, playedIds: new Set(["e2"]) }),
    ).toBeNull();
    expect(selectPodcastEpisode(episodes, "LATEST", { skipIfAlreadyPlayed: true, playedIds: new Set(["e1"]) })).toBe(E3);
  });

  it("ignores playedIds when skipIfAlreadyPlayed is off", () => {
    expect(selectPodcastEpisode(episodes, "LATEST", { skipIfAlreadyPlayed: false, playedIds: new Set(["e3"]) })).toBe(E3);
  });

  it("RANDOM + skip draws only from unplayed episodes", () => {
    expect(
      selectPodcastEpisode(episodes, "RANDOM", { skipIfAlreadyPlayed: true, playedIds: new Set(["e3", "e1"]), random: () => 0.99 }),
    ).toBe(E2);
    expect(
      selectPodcastEpisode(episodes, "RANDOM", { skipIfAlreadyPlayed: true, playedIds: new Set(["e1", "e2", "e3"]) }),
    ).toBeNull();
  });

  it("RANDOM is uniform over the newest-first pool", () => {
    expect(selectPodcastEpisode(episodes, "RANDOM", { skipIfAlreadyPlayed: false, playedIds: none, random: () => 0 })).toBe(E3);
    expect(selectPodcastEpisode(episodes, "RANDOM", { skipIfAlreadyPlayed: false, playedIds: none, random: () => 0.5 })).toBe(E2);
    expect(selectPodcastEpisode(episodes, "RANDOM", { skipIfAlreadyPlayed: false, playedIds: none, random: () => 0.99 })).toBe(E1);
  });
});

describe("sortEpisodesNewestFirst", () => {
  it("breaks publishedAt ties by createdAt desc, then id desc", () => {
    const a = ep("a", 5, 1);
    const b = ep("b", 5, 2);
    const c = ep("c", 5, 2);
    expect(sortEpisodesNewestFirst([a, b, c]).map((e) => e.id)).toEqual(["c", "b", "a"]);
    expect(selectPodcastEpisode([a, b, c], "LATEST", { skipIfAlreadyPlayed: false, playedIds: none })!.id).toBe("c");
  });
});

/** Minimal stand-in for the Prisma delegates resolvePodcastEpisode touches. */
function fakeDb(opts: {
  active?: boolean;
  episodes: EpisodeCandidate[];
  historyIds?: string[];
  pending?: { id: string; podcastEpisodeId: string }[];
}) {
  const calls: { episodeTake?: number; pendingQueried: boolean } = { pendingQueried: false };
  const db = {
    podcast: { findFirst: async () => (opts.active === false ? null : { id: "p1" }) },
    podcastEpisode: {
      findMany: async (args: { take?: number }) => {
        calls.episodeTake = args.take;
        const sorted = sortEpisodesNewestFirst(opts.episodes);
        return args.take ? sorted.slice(0, args.take) : sorted;
      },
    },
    playbackHistoryEntry: {
      findMany: async (args: { where: { podcastEpisodeId: { in: string[] } } }) =>
        (opts.historyIds ?? []).filter((id) => args.where.podcastEpisodeId.in.includes(id)).map((id) => ({ podcastEpisodeId: id })),
    },
    scheduledItem: {
      findMany: async (args: { where: { podcastEpisodeId: { in: string[] }; id?: { not: string } } }) => {
        calls.pendingQueried = true;
        return (opts.pending ?? [])
          .filter((row) => args.where.podcastEpisodeId.in.includes(row.podcastEpisodeId))
          .filter((row) => row.id !== args.where.id?.not)
          .map((row) => ({ podcastEpisodeId: row.podcastEpisodeId }));
      },
    },
  };
  return { db: db as never, calls };
}

describe("resolvePodcastEpisode", () => {
  it("returns null for an inactive/deleted podcast", async () => {
    const { db } = fakeDb({ active: false, episodes });
    expect(
      await resolvePodcastEpisode(db, { podcastId: "p1", selection: "LATEST", skipIfAlreadyPlayed: false, countPendingAsPlayed: false }),
    ).toBeNull();
  });

  it("only loads two episodes for LATEST/SECOND_LATEST, all for RANDOM", async () => {
    const latest = fakeDb({ episodes });
    await resolvePodcastEpisode(latest.db, { podcastId: "p1", selection: "SECOND_LATEST", skipIfAlreadyPlayed: false, countPendingAsPlayed: false });
    expect(latest.calls.episodeTake).toBe(2);
    const random = fakeDb({ episodes });
    await resolvePodcastEpisode(random.db, { podcastId: "p1", selection: "RANDOM", skipIfAlreadyPlayed: false, countPendingAsPlayed: false });
    expect(random.calls.episodeTake).toBeUndefined();
  });

  it("counts pending queue rows as played only when asked (plan time vs claim time)", async () => {
    const pending = [{ id: "row1", podcastEpisodeId: "e3" }];
    const plan = fakeDb({ episodes, pending });
    expect(
      await resolvePodcastEpisode(plan.db, { podcastId: "p1", selection: "LATEST", skipIfAlreadyPlayed: true, countPendingAsPlayed: true }),
    ).toBeNull();

    const claim = fakeDb({ episodes, pending });
    expect(
      (await resolvePodcastEpisode(claim.db, { podcastId: "p1", selection: "LATEST", skipIfAlreadyPlayed: true, countPendingAsPlayed: false }))?.id,
    ).toBe("e3");
    expect(claim.calls.pendingQueried).toBe(false);

    const excluded = fakeDb({ episodes, pending });
    expect(
      (
        await resolvePodcastEpisode(excluded.db, {
          podcastId: "p1",
          selection: "LATEST",
          skipIfAlreadyPlayed: true,
          countPendingAsPlayed: true,
          excludeScheduledItemId: "row1",
        })
      )?.id,
    ).toBe("e3");
  });

  it("skips an already-aired episode from history", async () => {
    const { db } = fakeDb({ episodes, historyIds: ["e2"] });
    expect(
      await resolvePodcastEpisode(db, { podcastId: "p1", selection: "SECOND_LATEST", skipIfAlreadyPlayed: true, countPendingAsPlayed: false }),
    ).toBeNull();
    expect(
      (await resolvePodcastEpisode(db, { podcastId: "p1", selection: "RANDOM", skipIfAlreadyPlayed: true, countPendingAsPlayed: false, random: () => 0.99 }))?.id,
    ).toBe("e1");
  });
});

describe("resolvePodcastEpisodeForAir (schedule rule firing, manual add, claim)", () => {
  it("does not skip an episode that is only planned later (pending row), only one that has aired", async () => {
    // The fill engine planned the newest episode e3 for later; a LATEST + skip rule firing now must still air it.
    const planned = fakeDb({ episodes, pending: [{ id: "wheelRow", podcastEpisodeId: "e3" }] });
    expect(
      (await resolvePodcastEpisodeForAir(planned.db, { podcastId: "p1", selection: "LATEST", skipIfAlreadyPlayed: true }))?.id,
    ).toBe("e3");
    expect(planned.calls.pendingQueried).toBe(false);

    const aired = fakeDb({ episodes, historyIds: ["e3"] });
    expect(
      await resolvePodcastEpisodeForAir(aired.db, { podcastId: "p1", selection: "LATEST", skipIfAlreadyPlayed: true }),
    ).toBeNull();
  });
});
