import { useQuery } from "@tanstack/react-query";
import type { ListenerHistoryDTO } from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { formatTimeOfDay } from "../lib/format";
import { hourTicks, usableTimeZone } from "../lib/listenerHistory";
import { useTimeFormat } from "../lib/useTimeFormat";
import { ListenerSeriesChart } from "./ListenersChart";

const HOURS = 24;
export const LISTENER_HISTORY_KEY = ["status", "listeners", "history", HOURS];

/** System Status: listeners over the last 24 h (GET /status/listeners/history, `system.view`), refreshed every minute. */
export function ListenerHistoryCard() {
  const query = useQuery({
    queryKey: LISTENER_HISTORY_KEY,
    queryFn: () => apiClient.get<ListenerHistoryDTO>(`/status/listeners/history?hours=${HOURS}`),
    refetchInterval: 60_000,
  });
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">Listeners — last 24 hours</h2>
      {query.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {query.isError && (
        <p className="text-sm text-red-700">
          Couldn't load listener history: {query.error instanceof ApiError ? query.error.message : "request failed"}
        </p>
      )}
      {query.data && <ListenerHistoryView history={query.data} />}
    </section>
  );
}

export function ListenerHistoryView({ history }: { history: ListenerHistoryDTO }) {
  const timeFormat = useTimeFormat();
  const timeZone = usableTimeZone(history.timeZone);
  const ticks = hourTicks(
    history.buckets.map((b) => b.start),
    history.bucketMinutes,
    timeZone,
    3,
    timeFormat,
  );
  const peakTime =
    history.peakAt &&
    new Date(history.peakAt).toLocaleTimeString([], {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      hour12: timeFormat === "12h",
    });

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-3 gap-3">
        <Stat
          label="Now"
          value={String(history.current.listeners)}
          sub={`HLS ${history.current.hls} · Icecast ${history.current.icecast}`}
        />
        <Stat
          label="Peak (24 h)"
          value={history.peak !== null ? String(history.peak) : "—"}
          sub={peakTime ? `at ${peakTime}` : null}
        />
        <Stat
          label="Average (24 h)"
          value={history.average !== null ? history.average.toFixed(1) : "—"}
          sub={averageSplit(history)}
        />
      </div>
      <ListenerSeriesChart
        points={history.buckets}
        ticks={ticks}
        avgLabel={`${history.bucketMinutes}-minute average`}
        maxLabel={`${history.bucketMinutes}-minute peak`}
        summary={
          <>
            {timeZone ?? "browser time"} · updated {formatTimeOfDay(Date.parse(history.current.at), timeFormat)}
          </>
        }
        ariaLabel={`Listeners over the last ${history.hours} hours; peak ${history.peak ?? "none"}`}
        emptyText="No listener data yet."
        area
        markGaps
        width={720}
        height={200}
      />
    </div>
  );
}

/** "HLS 3.2 · Icecast 1.1" -- each output's share of the average; null without samples. */
export function averageSplit(history: Pick<ListenerHistoryDTO, "averageHls" | "averageIcecast">): string | null {
  if (history.averageHls === null || history.averageIcecast === null) return null;
  return `HLS ${history.averageHls.toFixed(1)} · Icecast ${history.averageIcecast.toFixed(1)}`;
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string | null }) {
  return (
    <div className="flex flex-col">
      <span className="text-xs text-slate-500">{label}</span>
      <span className="text-2xl font-semibold tabular-nums text-slate-900">{value}</span>
      {sub && <span className="text-xs text-slate-400">{sub}</span>}
    </div>
  );
}
