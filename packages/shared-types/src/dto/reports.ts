import { z } from "zod";

/**
 * The monthly airplay report (v0.5.0 brief §3, ADR-0021). `GET /reports/airplay` (JSON) and
 * `GET /reports/airplay.csv` take the same query; `GET /reports/listeners` feeds the listeners chart.
 * All need `reports.view`. Month boundaries are local midnight on the 1st in StationSettings.timeZone.
 */

/** Every PlaybackMediaKind (the history's kinds: MediaKind plus the two non-library ones). */
export const PlaybackMediaKindSchema = z.enum([
  "SONG",
  "JINGLE",
  "AD",
  "EXTERNAL_STREAM",
  "LIVE_MIC",
  "VOICE_TRACK",
  "PODCAST",
]);
export type PlaybackMediaKind = z.infer<typeof PlaybackMediaKindSchema>;
export const PLAYBACK_MEDIA_KINDS = PlaybackMediaKindSchema.options;

/** The report's default kind filter: songs only (the collecting societies' report). */
export const DEFAULT_REPORT_KINDS: readonly PlaybackMediaKind[] = ["SONG"];

export const ReportMonthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month must be YYYY-MM");

export const AirplayViewSchema = z.enum(["plays", "summary"]);
export type AirplayView = z.infer<typeof AirplayViewSchema>;

/** `kinds` arrives as "SONG,JINGLE" (or repeated `kinds=`); empty/absent = DEFAULT_REPORT_KINDS. */
const KindsParamSchema = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((value, ctx) => {
    const raw = (Array.isArray(value) ? value : value === undefined ? [] : [value])
      .flatMap((v) => v.split(","))
      .map((v) => v.trim().toUpperCase())
      .filter(Boolean);
    if (raw.length === 0) return [...DEFAULT_REPORT_KINDS];
    const kinds: PlaybackMediaKind[] = [];
    for (const k of raw) {
      const parsed = PlaybackMediaKindSchema.safeParse(k);
      if (!parsed.success) {
        ctx.addIssue({ code: "custom", message: `unknown kind "${k}"` });
        return z.NEVER;
      }
      if (!kinds.includes(parsed.data)) kinds.push(parsed.data);
    }
    return kinds;
  });

export const AirplayQuerySchema = z.object({
  month: ReportMonthSchema,
  kinds: KindsParamSchema,
  view: AirplayViewSchema.default("plays"),
});
export type AirplayQueryDTO = z.input<typeof AirplayQuerySchema>;

export const ListenersReportQuerySchema = z.object({ month: ReportMonthSchema });

/** The rights/credit columns shared by both views: the history snapshot first, else the Song's current value. */
const RightsColumns = {
  title: z.string(),
  artist: z.string().nullable(),
  album: z.string().nullable(),
  composer: z.string().nullable(),
  lyricist: z.string().nullable(),
  publisher: z.string().nullable(),
  isrc: z.string().nullable(),
  year: z.number().int().nullable(),
};

/** `view=plays`: one row per PlaybackHistoryEntry started in the month. */
export const AirplayPlayRowSchema = z.object({
  id: z.string(),
  startedAt: z.string().datetime(),
  /** Station-local date "YYYY-MM-DD" and time "HH:MM:SS". */
  localDate: z.string(),
  localTime: z.string(),
  mediaKind: PlaybackMediaKindSchema,
  ...RightsColumns,
  /** Played duration (durationMs, else endedAt − startedAt); null while unknown (still on air). */
  durationMs: z.number().int().nullable(),
  listenersAtStart: z.number().int().nullable(),
  /** Overlap-weighted mean of the minute samples overlapping [startedAt, endedAt]; null without samples. */
  avgListeners: z.number().nullable(),
  /** Highest minute peak among those samples; null without samples. */
  peakListeners: z.number().int().nullable(),
  /** The HLS and Icecast shares of avgListeners (they add up to it); null without samples. */
  avgHlsListeners: z.number().nullable(),
  avgIcecastListeners: z.number().nullable(),
  /** The media item no longer exists (the row lives on its snapshots). */
  itemDeleted: z.boolean(),
});
export type AirplayPlayRowDTO = z.infer<typeof AirplayPlayRowSchema>;

/** `view=summary`: one row per media item (or per title+artist snapshot when the item was deleted). */
export const AirplaySummaryRowSchema = z.object({
  key: z.string(),
  mediaKind: PlaybackMediaKindSchema,
  ...RightsColumns,
  plays: z.number().int(),
  totalDurationMs: z.number().int(),
  /**
   * Σ of each play's listener count: the highest count seen while it was on air (peakListeners, or
   * listenersAtStart when that is higher or no minute sample covers the play). Plays with neither add nothing.
   */
  listenersSum: z.number().int(),
  /** listenersSum / plays with a known listener count; null when none is known. */
  avgListenersPerPlay: z.number().nullable(),
  peakListeners: z.number().int().nullable(),
  itemDeleted: z.boolean(),
});
export type AirplaySummaryRowDTO = z.infer<typeof AirplaySummaryRowSchema>;

export const AirplayTotalsSchema = z.object({
  plays: z.number().int(),
  /** Distinct media items (summary groups) among the plays. */
  distinctItems: z.number().int(),
  totalDurationMs: z.number().int(),
  /** Mean of the plays' listener counts (see AirplaySummaryRowSchema.listenersSum); null when none is known. */
  avgListenersPerPlay: z.number().nullable(),
  /** Σ avgListeners × played hours over plays with both known. */
  listenerHours: z.number(),
});
export type AirplayTotalsDTO = z.infer<typeof AirplayTotalsSchema>;

const ReportHeader = {
  month: z.string(),
  timeZone: z.string(),
  /** UTC instants of local midnight on the 1st of the month and of the next month. */
  from: z.string().datetime(),
  to: z.string().datetime(),
  kinds: z.array(PlaybackMediaKindSchema),
  totals: AirplayTotalsSchema,
};

export const AirplayReportSchema = z.discriminatedUnion("view", [
  z.object({ view: z.literal("plays"), ...ReportHeader, rows: z.array(AirplayPlayRowSchema) }),
  z.object({ view: z.literal("summary"), ...ReportHeader, rows: z.array(AirplaySummaryRowSchema) }),
]);
export type AirplayReportDTO = z.infer<typeof AirplayReportSchema>;
export type AirplayPlaysReportDTO = Extract<AirplayReportDTO, { view: "plays" }>;
export type AirplaySummaryReportDTO = Extract<AirplayReportDTO, { view: "summary" }>;

/** One station-local hour of the month for the listeners chart. */
export const ListenerHourSchema = z.object({
  /** UTC instant the hour starts. */
  start: z.string().datetime(),
  /** Station-local "YYYY-MM-DD HH:00". */
  local: z.string(),
  /** Mean of the minute samples' distinct listeners; null when the hour has no samples. */
  avg: z.number().nullable(),
  /** Highest minute peak; null when the hour has no samples. */
  max: z.number().int().nullable(),
  /** The mean's HLS and Icecast shares (they add up to `avg`); null when the hour has no samples. */
  avgHls: z.number().nullable(),
  avgIcecast: z.number().nullable(),
});
export type ListenerHourDTO = z.infer<typeof ListenerHourSchema>;

export const ListenersReportSchema = z.object({
  month: z.string(),
  timeZone: z.string(),
  from: z.string().datetime(),
  to: z.string().datetime(),
  hours: z.array(ListenerHourSchema),
});
export type ListenersReportDTO = z.infer<typeof ListenersReportSchema>;

/** Column headers, shared by the panel table and the CSV so both say the same thing. */
export const AIRPLAY_PLAYS_COLUMNS = [
  "Date",
  "Time",
  "Title",
  "Artist",
  "Album",
  "Composer",
  "Lyricist",
  "Publisher",
  "ISRC",
  "Year",
  "Kind",
  "Duration",
  "Listeners at start",
  "Avg listeners",
  "Peak listeners",
  "Avg HLS listeners",
  "Avg Icecast listeners",
] as const;

export const AIRPLAY_SUMMARY_COLUMNS = [
  "Title",
  "Artist",
  "Album",
  "Composer",
  "Lyricist",
  "Publisher",
  "ISRC",
  "Year",
  "Kind",
  "Plays",
  "Total duration",
  "Listeners (sum)",
  "Avg listeners per play",
  "Peak listeners",
] as const;
