import type {
  AirplayPlayRowDTO,
  AirplaySummaryRowDTO,
  AirplayTotalsDTO,
  ListenerHourDTO,
  PlaybackMediaKind,
} from "@spectado/shared-types";
import { LocalClock } from "./reportTime.js";

/**
 * The airplay report's aggregation (v0.5.0 brief §3, ADR-0021). Pure: the route loads the month's history
 * entries (one query, Song joined) and the overlapping ListenerSample rows (one query) and hands them here,
 * so a month of ~15k plays and ~44k samples costs two queries and a linear pass -- no per-row lookups.
 */

/** A PlaybackHistoryEntry as loaded by the route (with its Song's current rights values, if it still exists). */
export interface HistoryEntryInput {
  id: string;
  mediaKind: PlaybackMediaKind;
  songId: string | null;
  jingleId: string | null;
  adId: string | null;
  voiceTrackId: string | null;
  podcastEpisodeId: string | null;
  externalStreamId: string | null;
  startedAt: Date;
  endedAt: Date | null;
  durationMs: number | null;
  titleSnapshot: string;
  artistSnapshot: string | null;
  albumSnapshot: string | null;
  composerSnapshot: string | null;
  lyricistSnapshot: string | null;
  publisherSnapshot: string | null;
  isrcSnapshot: string | null;
  listenersAtStart: number | null;
  song: {
    artist: string;
    album: string | null;
    composer: string | null;
    lyricist: string | null;
    publisher: string | null;
    isrc: string | null;
    year: number | null;
  } | null;
}

/** A ListenerSample row: the minute starting at `at`. */
export interface SampleInput {
  at: Date;
  listeners: number;
  peak: number;
  hlsListeners: number;
  icecastListeners: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The history entry's media item id, or null when the item was deleted (or the kind has none: LIVE_MIC). */
function itemId(e: HistoryEntryInput): string | null {
  switch (e.mediaKind) {
    case "SONG":
      return e.songId;
    case "JINGLE":
      return e.jingleId;
    case "AD":
      return e.adId;
    case "VOICE_TRACK":
      return e.voiceTrackId;
    case "PODCAST":
      return e.podcastEpisodeId;
    case "EXTERNAL_STREAM":
      return e.externalStreamId;
    case "LIVE_MIC":
      return null;
  }
}

function isDeleted(e: HistoryEntryInput): boolean {
  return e.mediaKind !== "LIVE_MIC" && itemId(e) === null;
}

/** Snapshot first; when the snapshot is null and the Song still exists, its current value. */
export function resolveRights(e: HistoryEntryInput) {
  const s = e.song;
  return {
    title: e.titleSnapshot,
    artist: e.artistSnapshot ?? s?.artist ?? null,
    album: e.albumSnapshot ?? s?.album ?? null,
    composer: e.composerSnapshot ?? s?.composer ?? null,
    lyricist: e.lyricistSnapshot ?? s?.lyricist ?? null,
    publisher: e.publisherSnapshot ?? s?.publisher ?? null,
    isrc: e.isrcSnapshot ?? s?.isrc ?? null,
    // No year snapshot exists (the year of a recording does not change); the Song's value or null.
    year: s?.year ?? null,
  };
}

/** Played duration: the stored durationMs, else endedAt − startedAt, else null (still on air). */
function playedMs(e: HistoryEntryInput): number | null {
  if (e.durationMs != null) return e.durationMs;
  if (e.endedAt) return Math.max(0, e.endedAt.getTime() - e.startedAt.getTime());
  return null;
}

/** End of the listening window: endedAt, else startedAt + durationMs, else `now` (still on air). */
function windowEnd(e: HistoryEntryInput, nowMs: number): number {
  if (e.endedAt) return e.endedAt.getTime();
  if (e.durationMs != null) return e.startedAt.getTime() + e.durationMs;
  return Math.max(e.startedAt.getTime(), nowMs);
}

/**
 * Listener stats over [startMs, endMs) from minute samples sorted by `at`. Every sample whose minute
 * [at, at+60 s) overlaps the window counts: `avg` is the overlap-weighted mean of the samples' distinct
 * listeners (`avgHls` / `avgIcecast` the same mean of each output's share, adding up to `avg`), `peak` the highest
 * minute peak. A zero-length window uses the sample containing its start.
 * Binary search to the first overlapping minute, then a short scan -- O(log n + minutes played).
 */
export interface WindowStats {
  avg: number | null;
  peak: number | null;
  avgHls: number | null;
  avgIcecast: number | null;
}

export function windowStats(
  samples: readonly { atMs: number; listeners: number; peak: number; hls: number; icecast: number }[],
  startMs: number,
  endMs: number,
): WindowStats {
  const end = Math.max(endMs, startMs + 1);
  let lo = 0;
  let hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid]!.atMs + MINUTE_MS > startMs) hi = mid;
    else lo = mid + 1;
  }
  let weighted = 0;
  let weightedHls = 0;
  let weightedIcecast = 0;
  let weight = 0;
  let peak: number | null = null;
  for (let i = lo; i < samples.length && samples[i]!.atMs < end; i++) {
    const s = samples[i]!;
    const w = Math.min(s.atMs + MINUTE_MS, end) - Math.max(s.atMs, startMs);
    if (w <= 0) continue;
    weighted += s.listeners * w;
    weightedHls += s.hls * w;
    weightedIcecast += s.icecast * w;
    weight += w;
    peak = peak === null ? s.peak : Math.max(peak, s.peak);
  }
  return {
    avg: weight > 0 ? round2(weighted / weight) : null,
    peak,
    avgHls: weight > 0 ? round2(weightedHls / weight) : null,
    avgIcecast: weight > 0 ? round2(weightedIcecast / weight) : null,
  };
}

export function prepareSamples(samples: readonly SampleInput[]) {
  return samples
    .map((s) => ({ atMs: s.at.getTime(), listeners: s.listeners, peak: s.peak, hls: s.hlsListeners, icecast: s.icecastListeners }))
    .sort((a, b) => a.atMs - b.atMs);
}

/** `view=plays`: one row per entry, chronological. */
export function buildPlayRows(
  entries: readonly HistoryEntryInput[],
  samples: readonly SampleInput[],
  timeZone: string,
  now: Date = new Date(),
): AirplayPlayRowDTO[] {
  const sorted = prepareSamples(samples);
  const clock = new LocalClock(timeZone);
  return [...entries]
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.id.localeCompare(b.id))
    .map((e) => {
      const start = e.startedAt.getTime();
      const stats = windowStats(sorted, start, windowEnd(e, now.getTime()));
      return {
        id: e.id,
        startedAt: e.startedAt.toISOString(),
        localDate: clock.date(start),
        localTime: clock.time(start),
        mediaKind: e.mediaKind,
        ...resolveRights(e),
        durationMs: playedMs(e),
        listenersAtStart: e.listenersAtStart,
        avgListeners: stats.avg,
        peakListeners: stats.peak,
        avgHlsListeners: stats.avgHls,
        avgIcecastListeners: stats.avgIcecast,
        itemDeleted: isDeleted(e),
      };
    });
}

/**
 * The listener count of one play, for the summary and the totals: the highest count we have from the time it was
 * on air -- the highest minute peak overlapping the play, or the reading taken when it started if that is higher
 * or no sample covers the play. A count taken only at the start says little about a long item (a podcast
 * episode, a relay). Null when neither is known.
 */
export function playListeners(row: Pick<AirplayPlayRowDTO, "listenersAtStart" | "peakListeners">): number | null {
  if (row.peakListeners === null) return row.listenersAtStart;
  if (row.listenersAtStart === null) return row.peakListeners;
  return Math.max(row.peakListeners, row.listenersAtStart);
}

/** Summary group: the media item, or -- once it is deleted -- its title+artist snapshot. */
export function summaryKey(e: HistoryEntryInput): string {
  const id = itemId(e);
  if (id) return `${e.mediaKind}:${id}`;
  return `snapshot:${e.mediaKind}:${e.titleSnapshot}\u0001${e.artistSnapshot ?? ""}`;
}

const RIGHTS_FIELDS = ["artist", "album", "composer", "lyricist", "publisher", "isrc", "year"] as const;

/** `view=summary`, from the plays rows (so both views agree): most plays first, then by title. */
export function buildSummaryRows(
  entries: readonly HistoryEntryInput[],
  playRows: readonly AirplayPlayRowDTO[],
): AirplaySummaryRowDTO[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const groups = new Map<string, { rows: AirplayPlayRowDTO[] }>();
  for (const row of playRows) {
    const key = summaryKey(byId.get(row.id)!);
    const g = groups.get(key);
    if (g) g.rows.push(row);
    else groups.set(key, { rows: [row] });
  }
  const out: AirplaySummaryRowDTO[] = [];
  for (const [key, { rows }] of groups) {
    // Rights columns: the most recent play's values, each field falling back to older plays when null.
    const recentFirst = [...rows].reverse();
    const latest = recentFirst[0]!;
    const rights = Object.fromEntries(
      RIGHTS_FIELDS.map((f) => [f, recentFirst.find((r) => r[f] !== null)?.[f] ?? null]),
    ) as Pick<AirplaySummaryRowDTO, (typeof RIGHTS_FIELDS)[number]>;
    const known = rows.map(playListeners).filter((n): n is number => n !== null);
    const listenersSum = known.reduce((sum, n) => sum + n, 0);
    const peaks = rows.map((r) => r.peakListeners).filter((p): p is number => p !== null);
    out.push({
      key,
      mediaKind: latest.mediaKind,
      title: latest.title,
      ...rights,
      plays: rows.length,
      totalDurationMs: rows.reduce((sum, r) => sum + (r.durationMs ?? 0), 0),
      listenersSum,
      avgListenersPerPlay: known.length > 0 ? round2(listenersSum / known.length) : null,
      peakListeners: peaks.length > 0 ? Math.max(...peaks) : null,
      itemDeleted: latest.itemDeleted,
    });
  }
  return out.sort((a, b) => b.plays - a.plays || a.title.localeCompare(b.title) || a.key.localeCompare(b.key));
}

export function buildTotals(playRows: readonly AirplayPlayRowDTO[], distinctItems: number): AirplayTotalsDTO {
  let totalDurationMs = 0;
  let knownCount = 0;
  let knownSum = 0;
  let listenerHours = 0;
  for (const r of playRows) {
    totalDurationMs += r.durationMs ?? 0;
    const listeners = playListeners(r);
    if (listeners !== null) {
      knownCount++;
      knownSum += listeners;
    }
    if (r.avgListeners !== null && r.durationMs !== null) listenerHours += (r.avgListeners * r.durationMs) / HOUR_MS;
  }
  return {
    plays: playRows.length,
    distinctItems,
    totalDurationMs,
    avgListenersPerPlay: knownCount > 0 ? round2(knownSum / knownCount) : null,
    listenerHours: round2(listenerHours),
  };
}

/**
 * The listeners chart: every station-local hour of [from, to) with the mean of its minute samples'
 * distinct listeners and the highest minute peak (null for hours without samples). DST months come out
 * with 743 / 745 hours in Europe/Prague.
 */
export function buildListenerHours(
  samples: readonly SampleInput[],
  from: Date,
  to: Date,
  timeZone: string,
): ListenerHourDTO[] {
  const clock = new LocalClock(timeZone);
  const buckets = new Map<number, { sum: number; hls: number; icecast: number; n: number; max: number }>();
  for (const s of samples) {
    const t = s.at.getTime();
    if (t < from.getTime() || t >= to.getTime()) continue;
    const key = clock.localHourStart(t);
    const b = buckets.get(key);
    if (b) {
      b.sum += s.listeners;
      b.hls += s.hlsListeners;
      b.icecast += s.icecastListeners;
      b.n++;
      b.max = Math.max(b.max, s.peak);
    } else {
      buckets.set(key, { sum: s.listeners, hls: s.hlsListeners, icecast: s.icecastListeners, n: 1, max: s.peak });
    }
  }
  const hours: ListenerHourDTO[] = [];
  let h = clock.localHourStart(from.getTime());
  while (h < to.getTime()) {
    const b = buckets.get(h);
    hours.push({
      start: new Date(h).toISOString(),
      local: clock.hourLabel(h),
      avg: b ? round2(b.sum / b.n) : null,
      max: b ? b.max : null,
      avgHls: b ? round2(b.hls / b.n) : null,
      avgIcecast: b ? round2(b.icecast / b.n) : null,
    });
    const next = clock.localHourStart(h + HOUR_MS);
    h = next > h ? next : h + HOUR_MS;
  }
  return hours;
}
