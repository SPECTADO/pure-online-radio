import { Router, type Request, type Response } from "express";
import { prisma } from "@spectado/database";
import {
  AirplayQuerySchema,
  ListenersReportQuerySchema,
  type AirplayReportDTO,
  type ListenersReportDTO,
} from "@spectado/shared-types";
import { allow } from "../../middleware/routeAccess.js";
import { ensureStationSettings } from "../settings/stationSettings.js";
import {
  buildListenerHours,
  buildPlayRows,
  buildSummaryRows,
  buildTotals,
  type HistoryEntryInput,
} from "./airplayReport.js";
import { playsCsv, summaryCsv } from "./csv.js";
import { monthRange } from "./reportTime.js";

/**
 * The monthly airplay report (v0.5.0 brief §3, ADR-0021), all behind `reports.view`:
 * - `GET /reports/airplay?month=YYYY-MM&kinds=SONG,JINGLE&view=plays|summary` -- JSON rows + totals;
 * - `GET /reports/airplay.csv` -- the same, as a Czech-Excel CSV download (csv.ts);
 * - `GET /reports/listeners?month=YYYY-MM` -- hourly avg/max listeners for the chart.
 * Month boundaries are local midnight on the 1st in StationSettings.timeZone. Two queries per report
 * (history with the Song joined, then the overlapping ListenerSample rows); aggregation is pure.
 */
export const reportsRoutes = Router();

/** A play can only overlap a sample this long after the month ends (generous: a long podcast/relay). */
const MAX_TAIL_MS = 24 * 3_600_000;

async function loadAirplay(req: Request, res: Response): Promise<AirplayReportDTO | null> {
  const parsed = AirplayQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid query", issues: parsed.error.issues });
    return null;
  }
  const { month, kinds, view } = parsed.data;
  const { timeZone } = await ensureStationSettings();
  const { from, to } = monthRange(month, timeZone);

  const entries: HistoryEntryInput[] = await prisma.playbackHistoryEntry.findMany({
    where: { startedAt: { gte: from, lt: to }, mediaKind: { in: kinds } },
    orderBy: [{ startedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      mediaKind: true,
      songId: true,
      jingleId: true,
      adId: true,
      voiceTrackId: true,
      podcastEpisodeId: true,
      externalStreamId: true,
      startedAt: true,
      endedAt: true,
      durationMs: true,
      titleSnapshot: true,
      artistSnapshot: true,
      albumSnapshot: true,
      composerSnapshot: true,
      lyricistSnapshot: true,
      publisherSnapshot: true,
      isrcSnapshot: true,
      listenersAtStart: true,
      song: {
        select: { artist: true, album: true, composer: true, lyricist: true, publisher: true, isrc: true, year: true },
      },
    },
  });

  // Samples overlapping any play: from the minute before the month to the latest play end (capped).
  const now = Date.now();
  let lastEnd = to.getTime();
  for (const e of entries) {
    const end = e.endedAt?.getTime() ?? (e.durationMs != null ? e.startedAt.getTime() + e.durationMs : now);
    if (end > lastEnd) lastEnd = end;
  }
  lastEnd = Math.min(lastEnd, to.getTime() + MAX_TAIL_MS);
  const samples =
    entries.length === 0
      ? []
      : await prisma.listenerSample.findMany({
          where: { at: { gte: new Date(from.getTime() - 60_000), lt: new Date(lastEnd) } },
          select: { at: true, listeners: true, peak: true, hlsListeners: true, icecastListeners: true },
          orderBy: { at: "asc" },
        });

  const plays = buildPlayRows(entries, samples, timeZone, new Date(now));
  const summary = buildSummaryRows(entries, plays);
  const header = {
    month,
    timeZone,
    from: from.toISOString(),
    to: to.toISOString(),
    kinds,
    totals: buildTotals(plays, summary.length),
  };
  return view === "summary" ? { view, ...header, rows: summary } : { view, ...header, rows: plays };
}

reportsRoutes.get("/airplay", allow("reports.view"), async (req, res, next) => {
  try {
    const report = await loadAirplay(req, res);
    if (report) res.json(report);
  } catch (err) {
    next(err);
  }
});

reportsRoutes.get("/airplay.csv", allow("reports.view"), async (req, res, next) => {
  try {
    const report = await loadAirplay(req, res);
    if (!report) return;
    const body = report.view === "summary" ? summaryCsv(report.rows) : playsCsv(report.rows);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="airplay-${report.month}-${report.view}.csv"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(body);
  } catch (err) {
    next(err);
  }
});

reportsRoutes.get("/listeners", allow("reports.view"), async (req, res, next) => {
  const parsed = ListenersReportQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid query", issues: parsed.error.issues });
    return;
  }
  try {
    const { month } = parsed.data;
    const { timeZone } = await ensureStationSettings();
    const { from, to } = monthRange(month, timeZone);
    const samples = await prisma.listenerSample.findMany({
      where: { at: { gte: from, lt: to } },
      select: { at: true, listeners: true, peak: true, hlsListeners: true, icecastListeners: true },
    });
    const body: ListenersReportDTO = {
      month,
      timeZone,
      from: from.toISOString(),
      to: to.toISOString(),
      hours: buildListenerHours(samples, from, to, timeZone),
    };
    res.json(body);
  } catch (err) {
    next(err);
  }
});
