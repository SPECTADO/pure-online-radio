import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  AIRPLAY_PLAYS_COLUMNS,
  AIRPLAY_SUMMARY_COLUMNS,
  DEFAULT_REPORT_KINDS,
  type AirplayReportDTO,
  type AirplayView,
  type ListenersReportDTO,
  type PlaybackMediaKind,
} from "@spectado/shared-types";
import { apiClient } from "../lib/apiClient";
import {
  airplayQuery,
  downloadApiFile,
  formatLongDuration,
  MONTH_OPTIONS,
  previousMonth,
  REPORT_KIND_OPTIONS,
  reportYearOptions,
} from "../lib/reports";
import { showToast } from "../lib/toastStore";
import { rowActionButton } from "../lib/buttonStyles";
import { ListenersChart } from "../components/ListenersChart";

/** The table shows at most this many rows; the CSV always has them all. */
const TABLE_ROW_LIMIT = 500;

const inputClass =
  "rounded-md border border-slate-300 px-2 py-1 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";

const num = (v: number | null) => (v === null ? "—" : String(v));
const text = (v: string | null) => v ?? "—";

function TotalsBar({ report }: { report: AirplayReportDTO }) {
  const t = report.totals;
  const items: Array<[string, string]> = [
    ["Plays", String(t.plays)],
    [report.kinds.length === 1 && report.kinds[0] === "SONG" ? "Distinct songs" : "Distinct items", String(t.distinctItems)],
    ["Total duration", formatLongDuration(t.totalDurationMs)],
    ["Avg listeners at start", num(t.avgListenersAtStart)],
    ["Listener-hours", String(t.listenerHours)],
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
      {items.map(([label, value]) => (
        <div key={label} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="text-xs font-medium uppercase text-slate-500">{label}</div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-slate-900">{value}</div>
        </div>
      ))}
    </div>
  );
}

function ReportTable({ report }: { report: AirplayReportDTO }) {
  const header = report.view === "plays" ? AIRPLAY_PLAYS_COLUMNS : AIRPLAY_SUMMARY_COLUMNS;
  const cells: string[][] =
    report.view === "plays"
      ? report.rows.slice(0, TABLE_ROW_LIMIT).map((r) => [
          r.localDate,
          r.localTime,
          r.title,
          text(r.artist),
          text(r.album),
          text(r.composer),
          text(r.lyricist),
          text(r.publisher),
          text(r.isrc),
          num(r.year),
          r.mediaKind,
          formatLongDuration(r.durationMs),
          num(r.listenersAtStart),
          num(r.avgListeners),
          num(r.peakListeners),
          num(r.avgHlsListeners),
          num(r.avgIcecastListeners),
        ])
      : report.rows.slice(0, TABLE_ROW_LIMIT).map((r) => [
          r.title,
          text(r.artist),
          text(r.album),
          text(r.composer),
          text(r.lyricist),
          text(r.publisher),
          text(r.isrc),
          num(r.year),
          r.mediaKind,
          String(r.plays),
          formatLongDuration(r.totalDurationMs),
          String(r.listenersAtStartSum),
          num(r.avgListenersPerPlay),
          num(r.peakListeners),
        ]);
  const keys = report.rows.slice(0, TABLE_ROW_LIMIT).map((r) => ("id" in r ? r.id : r.key));
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              {header.map((h) => (
                <th key={h} className="whitespace-nowrap px-3 py-3">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {cells.map((row, i) => (
              <tr key={keys[i]} className="align-top">
                {row.map((cell, j) => (
                  <td key={j} className={`px-3 py-2 ${cell === "—" ? "text-slate-400" : "text-slate-700"} ${j < 2 ? "whitespace-nowrap" : ""}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {report.rows.length > TABLE_ROW_LIMIT && (
        <p className="text-xs text-slate-500">
          Showing the first {TABLE_ROW_LIMIT} of {report.rows.length} rows. Download the CSV for all of them.
        </p>
      )}
    </div>
  );
}

/** Reports (v0.5.0, ADR-0021): the monthly airplay report and the listeners chart. Needs `reports.view`. */
export function ReportsPage() {
  const [month, setMonth] = useState(() => previousMonth());
  const [kinds, setKinds] = useState<PlaybackMediaKind[]>([...DEFAULT_REPORT_KINDS]);
  const [view, setView] = useState<AirplayView>("summary");
  const [downloading, setDownloading] = useState(false);

  const [selectedYear, selectedMonth] = month.split("-") as [string, string];
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const query = airplayQuery(month, kinds, view);
  const report = useQuery({
    queryKey: ["reports", "airplay", month, kinds, view],
    queryFn: () => apiClient.get<AirplayReportDTO>(`/reports/airplay?${query}`),
    enabled: validMonth && kinds.length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const listeners = useQuery({
    queryKey: ["reports", "listeners", month],
    queryFn: () => apiClient.get<ListenersReportDTO>(`/reports/listeners?month=${month}`),
    enabled: validMonth,
    retry: false,
  });

  function toggleKind(kind: PlaybackMediaKind) {
    setKinds((prev) =>
      prev.includes(kind)
        ? prev.filter((k) => k !== kind)
        : REPORT_KIND_OPTIONS.map((o) => o.kind).filter((k) => k === kind || prev.includes(k)),
    );
  }

  async function downloadCsv() {
    setDownloading(true);
    try {
      await downloadApiFile(`/reports/airplay.csv?${query}`, `airplay-${month}-${view}.csv`);
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Couldn't download the CSV");
    } finally {
      setDownloading(false);
    }
  }

  const data = report.data;
  const tz = data?.timeZone ?? listeners.data?.timeZone;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-slate-900">Reports</h1>
        {tz && <span className="text-sm text-slate-500">Station time zone: {tz}</span>}
      </div>

      <p className="text-sm text-slate-500">
        Monthly airplay report with rights metadata for the collecting societies, and listener counts from the station's
        stream (HLS or Icecast, whichever was on air).
      </p>

      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-600">Month</span>
          <div className="flex gap-2">
            <select
              value={selectedYear}
              onChange={(e) => setMonth(`${e.target.value}-${selectedMonth}`)}
              className={inputClass}
              aria-label="Report year"
            >
              {reportYearOptions(Number(selectedYear)).map((y) => (
                <option key={y} value={String(y)}>
                  {y}
                </option>
              ))}
            </select>
            <select
              value={selectedMonth}
              onChange={(e) => setMonth(`${selectedYear}-${e.target.value}`)}
              className={inputClass}
              aria-label="Report month"
            >
              {MONTH_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-xs font-medium text-slate-600">Kinds</legend>
          <div className="flex flex-wrap gap-3 pt-1">
            {REPORT_KIND_OPTIONS.map((o) => (
              <label key={o.kind} className="flex items-center gap-1.5 text-sm text-slate-700">
                <input type="checkbox" checked={kinds.includes(o.kind)} onChange={() => toggleKind(o.kind)} />
                {o.label}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-600">View</span>
          <div className="inline-flex overflow-hidden rounded-md border border-slate-300" role="group">
            {(["plays", "summary"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={`px-3 py-1 text-sm font-medium ${view === v ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}
              >
                {v === "plays" ? "Plays" : "Summary"}
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={downloadCsv}
          disabled={!validMonth || kinds.length === 0 || downloading}
          className={`${rowActionButton} ml-auto py-1.5 text-sm`}
        >
          {downloading ? "Downloading…" : "Download CSV"}
        </button>
      </div>

      {kinds.length === 0 && <p className="text-sm text-slate-500">Pick at least one kind.</p>}
      {report.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {report.isError && (
        <div className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          Couldn't load the report: {(report.error as Error).message}
        </div>
      )}

      {data && kinds.length > 0 && (
        <>
          <TotalsBar report={data} />
          {data.rows.length === 0 ? (
            <p className="text-sm text-slate-500">Nothing was played in this month for these kinds.</p>
          ) : (
            <ReportTable report={data} />
          )}
        </>
      )}

      <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4">
        <h2 className="text-sm font-semibold text-slate-700">Listeners over the month</h2>
        {listeners.isError && (
          <p className="text-sm text-red-700">Couldn't load listener data: {(listeners.error as Error).message}</p>
        )}
        {listeners.data && <ListenersChart hours={listeners.data.hours} />}
      </section>
    </div>
  );
}
