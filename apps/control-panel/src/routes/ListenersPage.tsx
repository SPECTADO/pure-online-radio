import { useQuery } from "@tanstack/react-query";
import {
  PLAYED_HISTORY_DEFAULT_HOURS,
  type PlaybackMediaKind,
  type PlaybackSource,
  type PlayedHistoryDTO,
  type PlayedItemDTO,
} from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { formatDuration, formatTimeOfDay } from "../lib/format";
import { useTimeFormat } from "../lib/useTimeFormat";
import { ListenerHistoryCard } from "../components/ListenerHistoryCard";

const HOURS = PLAYED_HISTORY_DEFAULT_HOURS;

/**
 * Listeners (opened from the listener count in the top bar, `system.view`): listeners over the last 24 hours and
 * the last 30 days, and what played in the last 6 hours (GET /status/played).
 */
export function ListenersPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold text-slate-900">Listeners</h1>
      <ListenerHistoryCard hours={24} />
      <ListenerHistoryCard hours={30 * 24} />
      <PlayedSection />
    </div>
  );
}

const KIND_LABELS: Record<PlaybackMediaKind, string> = {
  SONG: "Song",
  JINGLE: "Jingle",
  AD: "Ad",
  VOICE_TRACK: "Voice track",
  PODCAST: "Podcast",
  EXTERNAL_STREAM: "Relay",
  LIVE_MIC: "Live",
};

const KIND_STYLES: Record<PlaybackMediaKind, string> = {
  SONG: "bg-green-100 text-green-800",
  JINGLE: "bg-blue-100 text-blue-800",
  AD: "bg-red-100 text-red-800",
  VOICE_TRACK: "bg-purple-100 text-purple-800",
  PODCAST: "bg-orange-100 text-orange-800",
  EXTERNAL_STREAM: "bg-slate-200 text-slate-700",
  LIVE_MIC: "bg-rose-100 text-rose-800",
};

const SOURCE_LABELS: Record<PlaybackSource, string> = {
  CLOCK_WHEEL: "Rotation",
  SCHEDULED_ITEM: "Schedule",
  MANUAL: "Added by hand",
  EXTERNAL_STREAM: "Relay",
  LIVE_MIC: "Live mic",
};

/** How long it played: start to end, else the recorded (planned) duration; null when unknown. */
export function playedLength(item: Pick<PlayedItemDTO, "startedAt" | "endedAt" | "durationMs">): number | null {
  if (item.endedAt) return Math.max(0, Date.parse(item.endedAt) - Date.parse(item.startedAt));
  return item.durationMs;
}

function PlayedSection() {
  const timeFormat = useTimeFormat();
  const query = useQuery({
    queryKey: ["status", "played", HOURS],
    queryFn: () => apiClient.get<PlayedHistoryDTO>(`/status/played?hours=${HOURS}`),
    refetchInterval: 30_000,
  });
  const items = query.data?.items ?? [];

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">
        Played — last {HOURS} hours{query.data ? ` (${items.length})` : ""}
      </h2>
      {query.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {query.isError && (
        <p className="text-sm text-red-700">
          Couldn't load what played: {query.error instanceof ApiError ? query.error.message : "request failed"}
        </p>
      )}
      {query.data && items.length === 0 && <p className="text-sm text-slate-500">Nothing played in the last {HOURS} hours.</p>}
      {items.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Started</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Source</th>
                <th className="px-4 py-3 text-right">Length</th>
                <th className="px-4 py-3 text-right" title="Listeners when it started">
                  Listeners
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item, index) => {
                const length = playedLength(item);
                // Only the newest entry can still be on air; an older one without an end was never closed.
                const playing = index === 0 && item.endedAt === null;
                return (
                  <tr key={item.id}>
                    <td className="whitespace-nowrap px-4 py-2 tabular-nums text-slate-600">
                      {formatTimeOfDay(Date.parse(item.startedAt), timeFormat)}
                    </td>
                    <td className="px-4 py-2">
                      <span className={`rounded px-2 py-0.5 text-xs font-medium ${KIND_STYLES[item.mediaKind]}`}>
                        {KIND_LABELS[item.mediaKind]}
                      </span>
                    </td>
                    <td className="px-4 py-2">
                      <div className="font-medium text-slate-900">{item.title}</div>
                      {item.artist && <div className="text-xs text-slate-500">{item.artist}</div>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-slate-500">{SOURCE_LABELS[item.source]}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums text-slate-600">
                      {playing ? (
                        <span className="text-green-700">playing</span>
                      ) : length !== null ? (
                        formatDuration(length)
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-600">{item.listenersAtStart ?? "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
