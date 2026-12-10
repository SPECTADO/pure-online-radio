import { describe, expect, it } from "vitest";
import {
  buildListenerHours,
  buildPlayRows,
  buildSummaryRows,
  playListeners,
  buildTotals,
  prepareSamples,
  windowStats,
  type HistoryEntryInput,
  type SampleInput,
} from "./airplayReport.js";
import { monthRange } from "./reportTime.js";

const SONG = { artist: "Now Artist", album: "Now Album", composer: "Now Composer", lyricist: null, publisher: "Now Pub", isrc: "CZ0000000001", year: 1999 };

function entry(over: Partial<Omit<HistoryEntryInput, "startedAt">> & { id: string; startedAt: string }): HistoryEntryInput {
  const { startedAt, ...rest } = over;
  return {
    mediaKind: "SONG",
    songId: "s1",
    jingleId: null,
    adId: null,
    voiceTrackId: null,
    podcastEpisodeId: null,
    externalStreamId: null,
    endedAt: null,
    durationMs: 180_000,
    titleSnapshot: "Song One",
    artistSnapshot: "Snap Artist",
    albumSnapshot: null,
    composerSnapshot: "Snap Composer",
    lyricistSnapshot: null,
    publisherSnapshot: null,
    isrcSnapshot: null,
    listenersAtStart: 10,
    song: SONG,
    ...rest,
    startedAt: new Date(startedAt),
  };
}

// An old (0.6, HLS-only) row unless a split is given: hls defaults to the whole count.
const sample = (at: string, listeners: number, peak = listeners, icecast = 0): SampleInput => ({
  at: new Date(at),
  listeners,
  peak,
  hlsListeners: listeners - icecast,
  icecastListeners: icecast,
});

describe("windowStats (avg/peak over the minute samples overlapping the play)", () => {
  const samples = prepareSamples([
    sample("2026-12-01T10:00:00Z", 10, 12),
    sample("2026-12-01T10:01:00Z", 20, 25),
    sample("2026-12-01T10:02:00Z", 30, 31),
    sample("2026-12-01T10:03:00Z", 40, 50),
  ]);
  const t = (s: string) => Date.parse(`2026-12-01T${s}Z`);

  it("weights each minute by its overlap with [start, end)", () => {
    // 30 s of minute 0 (10), all of minute 1 (20), 30 s of minute 2 (30): (5 + 20 + 15) / 2 = 20.
    expect(windowStats(samples, t("10:00:30"), t("10:02:30"))).toEqual({ avg: 20, peak: 31, avgHls: 20, avgIcecast: 0 });
  });

  it("an exact minute window sees only that minute; the next minute starting at `end` is excluded", () => {
    expect(windowStats(samples, t("10:01:00"), t("10:02:00"))).toEqual({ avg: 20, peak: 25, avgHls: 20, avgIcecast: 0 });
  });

  it("no overlapping samples -> nulls; a zero-length window uses the minute containing it", () => {
    expect(windowStats(samples, t("11:00:00"), t("11:03:00"))).toEqual({ avg: null, peak: null, avgHls: null, avgIcecast: null });
    expect(windowStats(samples, t("10:03:10"), t("10:03:10"))).toEqual({ avg: 40, peak: 50, avgHls: 40, avgIcecast: 0 });
  });

  it("gaps in the samples are skipped, not counted as zero", () => {
    const gappy = prepareSamples([sample("2026-12-01T10:00:00Z", 10), sample("2026-12-01T10:05:00Z", 30)]);
    expect(windowStats(gappy, t("10:00:00"), t("10:06:00"))).toEqual({ avg: 20, peak: 30, avgHls: 20, avgIcecast: 0 });
  });
});

describe("windowStats with the HLS / Icecast split", () => {
  const t = (s: string) => Date.parse(`2026-12-01T${s}Z`);

  it("splits the overlap-weighted mean per output; the two shares add up to avg", () => {
    // Minute 0: 10 = 6 HLS + 4 Icecast; minute 1: 20 = 10 HLS + 10 Icecast; the old row at minute 2 is all HLS.
    const samples = prepareSamples([
      sample("2026-12-01T10:00:00Z", 10, 12, 4),
      sample("2026-12-01T10:01:00Z", 20, 25, 10),
      sample("2026-12-01T10:02:00Z", 30, 31),
    ]);
    const stats = windowStats(samples, t("10:00:00"), t("10:03:00"));
    expect(stats).toEqual({ avg: 20, peak: 31, avgHls: 15.33, avgIcecast: 4.67 });
  });

  it("plays rows and the hourly chart carry the split", () => {
    const rows = buildPlayRows(
      [entry({ id: "a", startedAt: "2026-12-01T10:00:00Z", durationMs: 120_000 })],
      [sample("2026-12-01T10:00:00Z", 10, 12, 4), sample("2026-12-01T10:01:00Z", 20, 25, 10)],
      "UTC",
    );
    expect(rows[0]).toMatchObject({ avgListeners: 15, avgHlsListeners: 8, avgIcecastListeners: 7 });
    const hours = buildListenerHours(
      [sample("2026-12-01T10:00:00Z", 10, 12, 4), sample("2026-12-01T10:01:00Z", 20, 25, 10)],
      new Date("2026-12-01T10:00:00Z"),
      new Date("2026-12-01T11:00:00Z"),
      "UTC",
    );
    expect(hours[0]).toMatchObject({ avg: 15, avgHls: 8, avgIcecast: 7 });
  });
});

describe("plays view", () => {
  it("snapshot first, the Song's current value when the snapshot is null", () => {
    const [row] = buildPlayRows([entry({ id: "h1", startedAt: "2026-12-01T10:00:00Z" })], [], "UTC");
    expect(row).toMatchObject({
      title: "Song One",
      artist: "Snap Artist",
      composer: "Snap Composer",
      album: "Now Album",
      publisher: "Now Pub",
      isrc: "CZ0000000001",
      lyricist: null,
      year: 1999,
      itemDeleted: false,
    });
  });

  it("a deleted song keeps its snapshots and nothing else", () => {
    const [row] = buildPlayRows(
      [entry({ id: "h1", startedAt: "2026-12-01T10:00:00Z", songId: null, song: null, isrcSnapshot: "X1" })],
      [],
      "UTC",
    );
    expect(row).toMatchObject({ artist: "Snap Artist", album: null, isrc: "X1", year: null, itemDeleted: true });
  });

  it("local date/time in the station zone, chronological, durations and listener stats", () => {
    const rows = buildPlayRows(
      [
        entry({ id: "b", startedAt: "2026-12-01T10:03:00Z", durationMs: null, endedAt: new Date("2026-12-01T10:04:00Z") }),
        entry({ id: "a", startedAt: "2026-11-30T23:30:00Z", durationMs: 60_000 }),
      ],
      [sample("2026-11-30T23:30:00Z", 4, 6), sample("2026-12-01T10:03:00Z", 8, 9)],
      "Europe/Prague",
    );
    expect(rows.map((r) => [r.id, r.localDate, r.localTime, r.durationMs, r.avgListeners, r.peakListeners])).toEqual([
      ["a", "2026-12-01", "00:30:00", 60_000, 4, 6],
      ["b", "2026-12-01", "11:03:00", 60_000, 8, 9],
    ]);
  });

  it("a play still on air has no duration and is measured up to now", () => {
    const [row] = buildPlayRows(
      [entry({ id: "h1", startedAt: "2026-12-01T10:00:00Z", durationMs: null })],
      [sample("2026-12-01T10:00:00Z", 5), sample("2026-12-01T10:01:00Z", 7)],
      "UTC",
      new Date("2026-12-01T10:01:30Z"),
    );
    expect(row!.durationMs).toBeNull();
    expect(row!.peakListeners).toBe(7);
  });
});

describe("summary view", () => {
  const entries = [
    entry({ id: "h1", startedAt: "2026-12-01T10:00:00Z", listenersAtStart: 10 }),
    entry({ id: "h2", startedAt: "2026-12-02T10:00:00Z", listenersAtStart: null }),
    entry({ id: "h3", startedAt: "2026-12-03T10:00:00Z", listenersAtStart: 20 }),
    // Two plays of a deleted song: grouped by title + artist snapshot.
    entry({ id: "h4", startedAt: "2026-12-04T10:00:00Z", songId: null, song: null, titleSnapshot: "Gone", artistSnapshot: "Ghost", isrcSnapshot: "OLD" }),
    entry({ id: "h5", startedAt: "2026-12-05T10:00:00Z", songId: null, song: null, titleSnapshot: "Gone", artistSnapshot: "Ghost" }),
    // Same title, other artist: a separate group.
    entry({ id: "h6", startedAt: "2026-12-06T10:00:00Z", songId: null, song: null, titleSnapshot: "Gone", artistSnapshot: "Other" }),
    entry({ id: "h7", startedAt: "2026-12-07T10:00:00Z", songId: "s2", titleSnapshot: "Song Two", song: { ...SONG, year: null } }),
  ];
  const plays = buildPlayRows(entries, [sample("2026-12-03T10:01:00Z", 30, 44)], "UTC");
  const summary = buildSummaryRows(entries, plays);

  it("one row per media item, or per title+artist snapshot when the item is gone; most plays first", () => {
    expect(summary.map((r) => [r.title, r.artist, r.plays, r.itemDeleted])).toEqual([
      ["Song One", "Snap Artist", 3, false],
      ["Gone", "Ghost", 2, true],
      ["Gone", "Other", 1, true],
      ["Song Two", "Snap Artist", 1, false],
    ]);
  });

  it("sums, averages over known listener counts, peak, rights fall back to older plays", () => {
    const one = summary[0]!;
    expect(one).toMatchObject({
      totalDurationMs: 540_000,
      // h1: 10 at start, no sample; h2: unknown; h3: 20 at start, 44 at its peak.
      listenersSum: 54,
      avgListenersPerPlay: 27,
      peakListeners: 44,
      publisher: "Now Pub",
      year: 1999,
    });
    // The deleted song's latest play has no ISRC snapshot; the older one does.
    expect(summary[1]).toMatchObject({ isrc: "OLD", peakListeners: null });
  });

  it("a play counts the highest listener count known from the time it was on air", () => {
    expect(playListeners({ listenersAtStart: 3, peakListeners: 40 })).toBe(40);
    // The start reading can exceed the minute peaks (a sample was lost, or the minute is not written yet).
    expect(playListeners({ listenersAtStart: 12, peakListeners: 5 })).toBe(12);
    expect(playListeners({ listenersAtStart: null, peakListeners: 7 })).toBe(7);
    expect(playListeners({ listenersAtStart: 9, peakListeners: null })).toBe(9);
    expect(playListeners({ listenersAtStart: null, peakListeners: null })).toBeNull();
  });

  it("a long item is counted by its peak, not by the moment it started", () => {
    const episode = entry({ id: "p1", startedAt: "2026-12-08T10:00:00Z", durationMs: 45 * 60_000, listenersAtStart: 2 });
    const rows = buildPlayRows(
      [episode],
      [sample("2026-12-08T10:00:00Z", 2, 2), sample("2026-12-08T10:30:00Z", 25, 31), sample("2026-12-08T10:44:00Z", 9, 9)],
      "UTC",
    );
    expect(buildSummaryRows([episode], rows)[0]).toMatchObject({ listenersSum: 31, avgListenersPerPlay: 31, peakListeners: 31 });
    expect(buildTotals(rows, 1).avgListenersPerPlay).toBe(31);
  });

  it("totals", () => {
    const totals = buildTotals(plays, summary.length);
    expect(totals).toMatchObject({ plays: 7, distinctItems: 4, totalDurationMs: 7 * 180_000 });
    // A count is known for 6 plays: 10 + 44 (h3's peak) + 4 × 10 = 94 -> 15.67.
    expect(totals.avgListenersPerPlay).toBe(15.67);
    // Only h3 overlaps a sample: 30 listeners × 0.05 h.
    expect(totals.listenerHours).toBe(1.5);
  });
});

describe("listeners chart (hourly)", () => {
  it("every local hour of the month, avg of minute listeners and max of minute peaks", () => {
    const { from, to } = monthRange("2026-10", "Europe/Prague");
    const hours = buildListenerHours(
      [
        sample("2026-09-30T22:00:00Z", 2, 3),
        sample("2026-09-30T22:01:00Z", 4, 9),
        sample("2026-09-30T21:59:00Z", 99, 99), // September in Prague: excluded
      ],
      from,
      to,
      "Europe/Prague",
    );
    expect(hours).toHaveLength(31 * 24 + 1);
    expect(hours[0]).toEqual({ start: "2026-09-30T22:00:00.000Z", local: "2026-10-01 00:00", avg: 3, max: 9, avgHls: 3, avgIcecast: 0 });
    expect(hours[1]!.avg).toBeNull();
    expect(hours.filter((h) => h.local === "2026-10-25 02:00")).toHaveLength(2);
  });
});
