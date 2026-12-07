---
spoor_id: a9b2f686-cf41-4075-b7ee-4db0d527735e
adr: 21
title: Airplay report from history snapshots with a Song fallback, as Czech-Excel CSV, in the station time zone, listener stats from minute samples
status: accepted
date: 2026-12-07
deciders: [Ladislav Soukup (product decisions), Claude (design)]
tags: [v0-5-0, reporting, listeners]
anchors: [apps/api/src/modules/reports/airplayReport.ts, apps/api/src/modules/reports/csv.ts, apps/api/src/modules/reports/reportTime.ts, apps/api/src/modules/reports/reports.routes.ts, apps/api/src/modules/internal/historySnapshot.ts, packages/shared-types/src/dto/reports.ts, apps/control-panel/src/routes/ReportsPage.tsx]
---
# Airplay report from history snapshots with a Song fallback, as Czech-Excel CSV, in the station time zone, listener stats from minute samples

## Context

v0.5.0 (`docs/briefs/v0.5.0-reporting.md` §3) adds a monthly airplay report: what was played, with the rights
metadata a collecting society (OSA/Intergram-style) asks for (composer, lyricist, publisher, ISRC, year) and how
many people listened. The people filing it work in Excel with a Czech locale. Songs are edited and deleted over
time (deleting a Song sets `PlaybackHistoryEntry.songId` to null), the station runs in a local time zone with DST,
and a month holds roughly 15 000 plays and 44 000 per-minute listener samples.

## Decision

- **Data model: snapshots at play time, the live Song as a fallback.** When an item is claimed,
  `historySnapshot()` copies title, artist, album, composer, lyricist, publisher and ISRC into
  `PlaybackHistoryEntry.*Snapshot` (plus `listenersAtStart`). The report reads each column as *snapshot first;
  when the snapshot is null and the Song still exists, the Song's current value*. So the report shows what was true
  when it aired, survives deletion, and still benefits from metadata filled in later (the backfill, or a manager
  fixing a song) for history written before the fields existed. `year` has no snapshot (a recording's year doesn't
  change); it comes from the Song only.
- **Report shapes.** `plays`: one row per history entry started in the month (filtered by `kinds`, default
  `SONG`). `summary`: one row per media item, or, once the item is deleted, per `titleSnapshot` + `artistSnapshot`
  (+ kind); its rights columns are the latest play's values, each falling back to older plays when null. Totals:
  plays, distinct items, total duration, average listeners at start, listener-hours.
- **Time zone.** Month boundaries are local midnight on the 1st in `StationSettings.timeZone` (IANA). The UTC
  instants are computed with `Intl.DateTimeFormat` offsets in two passes (`reportTime.ts`), never a fixed offset, so
  DST months come out right (Europe/Prague: March is 743 h, October 745 h). Dates and times in the report are
  station-local; the listeners chart buckets by the UTC instant at which each local hour starts, so October's
  repeated 02:00 hour is two buckets.
- **Listener stats from the minute samples**, not from `listenersAtStart` alone. `listenersAtStart` is one reading
  at one instant; a play's audience is better described over its whole duration. For each play, every
  `ListenerSample` minute overlapping `[startedAt, endedAt)` counts: *avg* = overlap-weighted mean of the minutes'
  distinct listeners, *peak* = highest minute peak. A missing minute (api not running) is skipped, not counted as
  zero. Both report columns are kept: `listenersAtStart` for compatibility with how stations usually report, avg/peak
  for accuracy.
- **Performance.** Two queries per report: the month's history rows with the Song joined (Prisma batches the
  relation into one `IN` query), then the samples from one minute before the month to the latest play end. Samples
  are sorted once; each play binary-searches its first overlapping minute and scans the few minutes it spans. The
  aggregation is pure (`airplayReport.ts`) and unit-tested.
- **CSV, not XLSX.** `GET /reports/airplay.csv`: UTF-8 with a BOM, `;` separator, CRLF, RFC 4180 quoting, English
  headers matching the panel. Numbers use a **decimal comma** and no grouping (`12,5`), durations `h:mm:ss` with
  hours always present (`0:03:25`, so Excel never reads it as 3 h 25 min), dates ISO `YYYY-MM-DD`. Text cells that
  start with `=`, `+`, `-`, `@` (or tab/CR) get a leading `'` against formula injection: titles and credits come
  from file tags, which are untrusted.

Rejected:

- **Reading only the live Song (no snapshots).** Deleted songs would lose every column but the title, and edits
  would rewrite history that was already reported.
- **Snapshots only (no fallback).** History written before 0.5.0, and plays of songs whose credits were filled in
  later, would stay empty for good.
- **XLSX.** Needs a new dependency (and its supply-chain surface) for a file that is a flat table; a well-formed
  CSV opens directly in Excel, LibreOffice and every society's import tool.
- **`.` decimals or `,` separator.** Czech Excel uses `;` as the list separator and `,` as the decimal mark; with
  either alternative the numbers open as text or the columns split wrongly. Stations in other locales can import
  with explicit settings; this is a deliberate choice for the actual users.
- **Month boundaries in UTC or a fixed offset.** Plays around midnight on the 1st would land in the wrong month,
  and a fixed offset is wrong for half of the year.

## Consequences

- Reports for months before the snapshots existed still show rights data, but with the Song's *current* values.
- A play still on air shows its full planned duration (`durationMs` is set when the encoder claims it); its
  listener stats cover only the minutes sampled so far.
- `distinctItems` counts summary groups: a deleted song and a new upload of the same file count as two.
- The CSV favours Czech Excel; other locales may need "Data → From Text/CSV" with `;` and `,` set explicitly.
- The chart uses station-local hours; zones with :30/:45 offsets work (offsets are cached per 15-minute slot).
