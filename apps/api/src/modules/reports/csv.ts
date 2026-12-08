import {
  AIRPLAY_PLAYS_COLUMNS,
  AIRPLAY_SUMMARY_COLUMNS,
  type AirplayPlayRowDTO,
  type AirplaySummaryRowDTO,
} from "@spectado/shared-types";

/**
 * The airplay report's CSV (ADR-0021), shaped for Excel with a Czech locale -- the people filing the
 * collecting-society reports open it by double-click:
 * - UTF-8 with a BOM (without it Excel reads the file as cp1250 and mangles diacritics);
 * - `;` as the separator (Czech Excel's list separator; `,` is the decimal comma there);
 * - CRLF line ends and RFC 4180 quoting (a cell with `;`, `"`, CR or LF is quoted, `"` doubled);
 * - decimals with a comma ("12,5"), no thousands separator, so Czech Excel reads them as numbers;
 * - durations as h:mm:ss (always with hours, so "0:03:25" is never misread as 3 h 25 min);
 * - dates ISO "YYYY-MM-DD", times "HH:MM:SS" in the station time zone;
 * - formula-injection guard: a text cell starting with = + - @ (or tab/CR) gets a leading `'`.
 */

export const CSV_BOM = "﻿";
const SEP = ";";
const EOL = "\r\n";

/** Text cell: injection guard, then RFC 4180 quoting. */
export function textCell(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  if (/[";\r\n]/.test(v)) v = `"${v.replace(/"/g, '""')}"`;
  return v;
}

/** Number cell: decimal comma, at most 2 decimals, no grouping; empty for null. */
export function numberCell(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  const rounded = Math.round(value * 100) / 100;
  return String(rounded).replace(".", ",");
}

/** Duration cell: h:mm:ss (hours unbounded, for monthly totals). */
export function durationCell(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function toCsv(header: readonly string[], rows: string[][]): string {
  const lines = [header.map(textCell).join(SEP), ...rows.map((r) => r.join(SEP))];
  return CSV_BOM + lines.join(EOL) + EOL;
}

export function playsCsv(rows: readonly AirplayPlayRowDTO[]): string {
  return toCsv(
    AIRPLAY_PLAYS_COLUMNS,
    rows.map((r) => [
      textCell(r.localDate),
      textCell(r.localTime),
      textCell(r.title),
      textCell(r.artist),
      textCell(r.album),
      textCell(r.composer),
      textCell(r.lyricist),
      textCell(r.publisher),
      textCell(r.isrc),
      numberCell(r.year),
      textCell(r.mediaKind),
      durationCell(r.durationMs),
      numberCell(r.listenersAtStart),
      numberCell(r.avgListeners),
      numberCell(r.peakListeners),
      numberCell(r.avgHlsListeners),
      numberCell(r.avgIcecastListeners),
    ]),
  );
}

export function summaryCsv(rows: readonly AirplaySummaryRowDTO[]): string {
  return toCsv(
    AIRPLAY_SUMMARY_COLUMNS,
    rows.map((r) => [
      textCell(r.title),
      textCell(r.artist),
      textCell(r.album),
      textCell(r.composer),
      textCell(r.lyricist),
      textCell(r.publisher),
      textCell(r.isrc),
      numberCell(r.year),
      textCell(r.mediaKind),
      numberCell(r.plays),
      durationCell(r.totalDurationMs),
      numberCell(r.listenersAtStartSum),
      numberCell(r.avgListenersPerPlay),
      numberCell(r.peakListeners),
    ]),
  );
}
