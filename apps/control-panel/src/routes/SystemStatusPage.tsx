import { useQuery } from "@tanstack/react-query";
import {
  HEARTBEAT_STALE_MS,
  STREAM_OUTPUT_KEYS,
  STREAM_OUTPUT_LABELS,
  type CategoryLibraryStatsDTO,
  type HeartbeatStatus,
  type ComponentHealth,
  type ComponentStatusDTO,
  type LibraryStatsDTO,
  type QueueStatsDTO,
  type StorageStatsDTO,
  type SystemStatusDTO,
} from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { formatBytes, formatTimeOfDay, formatUptime } from "../lib/format";
import { useTimeFormat } from "../lib/useTimeFormat";
import { describeOutputState, type OutputStateView } from "../lib/streamApply";
import { useEncoderHeartbeat } from "../lib/useEncoderStatus";
import { statusOutage } from "../lib/statusFallback";
import { ListenerHistoryCard } from "../components/ListenerHistoryCard";
import { WebRoutingDiagram } from "../components/WebRoutingDiagram";

const STATUS_KEY = ["system-status"];

export function SystemStatusPage() {
  const timeFormat = useTimeFormat();
  const query = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => apiClient.get<SystemStatusDTO>("/status"),
    refetchInterval: 10_000,
  });

  const status = query.data;
  // The outputs a fresh heartbeat reports as not running; an encoder that is silent greys nothing out.
  const heartbeat = useEncoderHeartbeat();
  const outputsOff =
    heartbeat && Date.now() - heartbeat.receivedAt <= HEARTBEAT_STALE_MS
      ? { hls: !heartbeat.status.outputs.hls.running, icecast: !heartbeat.status.outputs.icecast.running }
      : undefined;

  // GET /status failed while the page is open: react-query keeps the last good answer, which would show every
  // component green. Draw what the failure says instead (lib/statusFallback.ts) and no stale numbers.
  const outage = query.isError ? statusOutage(query.error) : null;
  const shown = outage ? null : status;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-slate-900">System Status</h1>
        {status && (
          <span className="text-sm text-slate-500">
            {outage ? "Last good answer" : "Updated"} {formatTimeOfDay(new Date(status.generatedAt).getTime(), timeFormat)}
          </span>
        )}
      </div>

      {query.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {query.isError && (
        <div role="alert" className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          Couldn't load system status: {outage ? outage.summary : query.error instanceof ApiError ? query.error.message : "request failed"}
          {outage && " Checking again every 10 seconds."}
        </div>
      )}

      {outage && (
        <>
          <ComponentsSection components={outage.components} />
          <EncoderOutputsSection />
          <WebRoutingDiagram components={outage.components} outputsOff={outputsOff} />
        </>
      )}

      {shown && (
        <>
          <NoOutputWarning components={shown.components} />
          <ComponentsSection components={shown.components} />
          <EncoderOutputsSection />
          <ListenerHistoryCard />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            {shown.queue !== null ? (
              <QueueSection queue={shown.queue} />
            ) : (
              <UnavailableSection title="Queue" />
            )}
            <div className="lg:col-span-2">
              {shown.library || shown.storage ? (
                <LibraryAndStorageSection library={shown.library} storage={shown.storage} />
              ) : (
                <UnavailableSection title="Library & Storage" />
              )}
            </div>
          </div>
          {shown.library ? (
            <CategoryBreakdownSection byCategory={shown.library.byCategory} />
          ) : (
            <UnavailableSection title="Active items by category" />
          )}
          <WebRoutingDiagram components={shown.components} outputsOff={outputsOff} />
        </>
      )}
    </div>
  );
}

const HEALTH_STYLES: Record<ComponentHealth, string> = {
  ok: "bg-green-100 text-green-800",
  degraded: "bg-yellow-100 text-yellow-800",
  error: "bg-red-100 text-red-800",
  unknown: "bg-slate-100 text-slate-500",
  idle: "bg-sky-100 text-sky-800",
};

const MESSAGE_STYLES: Record<ComponentHealth, string> = {
  ok: "text-red-600",
  degraded: "text-amber-700",
  error: "text-red-600",
  unknown: "text-red-600",
  idle: "text-slate-500",
};

const HEALTH_LABELS: Record<ComponentHealth, string> = {
  ok: "Operational",
  degraded: "Degraded",
  error: "Down",
  unknown: "Unknown",
  idle: "Idle",
};

/** The encoder component's message when no output runs (the api's warning state, a saved choice rather than an outage). */
function NoOutputWarning({ components }: { components: ComponentStatusDTO[] }) {
  const encoder = components.find((c) => c.key === "encoder");
  if (!encoder || encoder.health !== "degraded" || !encoder.message?.startsWith("No output")) return null;
  return (
    <div role="alert" className="rounded-md border border-amber-300 bg-amber-100 px-4 py-3 text-sm text-amber-900">
      <strong>{encoder.message}.</strong> The queue and schedule keep running.
    </div>
  );
}

const OUTPUT_STATE_STYLES: Record<OutputStateView["state"], string> = {
  "on-air": "bg-green-100 text-green-800",
  unhealthy: "bg-yellow-100 text-yellow-800",
  failed: "bg-red-100 text-red-800",
  off: "bg-slate-100 text-slate-500",
};

/** What each output runs right now, from the encoder's live heartbeat (every user may see it; the saved settings need settings.stream). */
function EncoderOutputsSection() {
  const heartbeat = useEncoderHeartbeat();
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">Outputs</h2>
      {!heartbeat ? (
        <p className="text-sm text-slate-500">Waiting for the encoder…</p>
      ) : Date.now() - heartbeat.receivedAt > HEARTBEAT_STALE_MS ? (
        // A stale heartbeat (encoder or the realtime link down) would show outputs that may have stopped long ago.
        <p className="text-sm text-red-600">No fresh heartbeat from the encoder: what its outputs do is unknown.</p>
      ) : (
        <EncoderOutputs outputs={heartbeat.status.outputs} />
      )}
    </section>
  );
}

function EncoderOutputs({ outputs }: { outputs: HeartbeatStatus["outputs"] }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {STREAM_OUTPUT_KEYS.map((key) => {
        const view = describeOutputState(key, outputs[key]);
        return (
          <div key={key} data-testid={`output-${key}`} className="flex flex-col gap-2 rounded-lg border border-slate-200 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-slate-900">{STREAM_OUTPUT_LABELS[key]}</span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${OUTPUT_STATE_STYLES[view.state]}`}>
                {view.label}
              </span>
            </div>
            {view.running && <div className="text-sm text-slate-500">{view.running}</div>}
            {view.error && <div className={`text-xs ${view.state === "on-air" ? "text-slate-500" : "text-red-600"}`}>{view.error}</div>}
          </div>
        );
      })}
    </div>
  );
}

function ComponentsSection({ components }: { components: ComponentStatusDTO[] }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">Components</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {components.map((component) => (
          <ComponentCard key={component.key} component={component} />
        ))}
      </div>
    </section>
  );
}

function ComponentCard({ component }: { component: ComponentStatusDTO }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-slate-200 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-slate-900">{component.label}</span>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${HEALTH_STYLES[component.health]}`}>
          {HEALTH_LABELS[component.health]}
        </span>
      </div>
      {component.uptimeSec !== null && (
        <div className="text-sm text-slate-500">Uptime: {formatUptime(component.uptimeSec)}</div>
      )}
      {component.currentSegment && (
        <div className="truncate text-xs text-slate-400" title={component.currentSegment}>
          Segment: {component.currentSegment}
        </div>
      )}
      {component.message && (
        // Red only for an outage: an idle or not-configured component's message is information, a degraded one
        // (e.g. the encoder with no output enabled) a warning.
        <div className={`text-xs ${MESSAGE_STYLES[component.health]}`}>
          {component.message}
        </div>
      )}
    </div>
  );
}

/** Rendered in place of a section whose data came back null -- its backing
 * service was unreachable when /status gathered stats (see the matching
 * "Down"/"error" component card above for which one). */
function UnavailableSection({ title }: { title: string }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">{title}</h2>
      <p className="text-sm text-slate-500">Unavailable right now.</p>
    </section>
  );
}

function QueueSection({ queue }: { queue: QueueStatsDTO }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">Queue</h2>
      <div className="text-3xl font-semibold tabular-nums text-slate-900">{queue.total}</div>
      <p className="mt-1 text-sm text-slate-500">
        item{queue.total === 1 ? "" : "s"} queued (due, rotation &amp; manual)
      </p>
      <p className="mt-3 text-sm text-slate-500">
        <span className="font-medium text-slate-900">{queue.manual}</span> manually added
      </p>
    </section>
  );
}

function CategoryBreakdownSection({ byCategory }: { byCategory: CategoryLibraryStatsDTO[] }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">
        Active items by category
      </h2>

      {byCategory.length === 0 ? (
        <p className="text-sm text-slate-500">No categories yet.</p>
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3 text-right">Songs</th>
                <th className="px-4 py-3 text-right">Jingles</th>
                <th className="px-4 py-3 text-right">Ads</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {byCategory.map((category) => (
                <tr key={category.categoryId}>
                  <td className="px-4 py-3 font-medium text-slate-900">{category.categoryName}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-600">{category.activeSongs}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-600">{category.activeJingles}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-600">{category.activeAds}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const MEDIA_ROWS: { key: "songs" | "jingles" | "ads"; label: string }[] = [
  { key: "songs", label: "Songs" },
  { key: "jingles", label: "Jingles" },
  { key: "ads", label: "Ads" },
];

function LibraryAndStorageSection({
  library,
  storage,
}: {
  library: LibraryStatsDTO | null;
  storage: StorageStatsDTO | null;
}) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Library &amp; Storage</h2>
        {storage && (
          <span className="text-sm text-slate-500">
            <span className="font-medium text-slate-900">{formatBytes(storage.totalBytes)}</span> across{" "}
            {storage.totalObjectCount} object{storage.totalObjectCount === 1 ? "" : "s"}
          </span>
        )}
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3 text-right">Active / Total</th>
              <th className="px-4 py-3 text-right">Objects</th>
              <th className="px-4 py-3 text-right">Size</th>
              <th className="px-4 py-3 text-right">Share</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {MEDIA_ROWS.map((row) => {
              const libraryStats = library?.[row.key] ?? null;
              const storageStats = storage?.[row.key] ?? null;
              const share =
                storage && storageStats && storage.totalBytes > 0
                  ? (storageStats.totalBytes / storage.totalBytes) * 100
                  : null;
              return (
                <tr key={row.key}>
                  <td className="px-4 py-3 font-medium text-slate-900">{row.label}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-500">
                    {libraryStats ? (
                      <>
                        <span className="font-medium text-slate-900">{libraryStats.active}</span> / {libraryStats.total}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-600">
                    {storageStats ? storageStats.objectCount : "—"}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-600">
                    {storageStats ? formatBytes(storageStats.totalBytes) : "—"}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-400">
                    {share !== null ? `${share.toFixed(1)}%` : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="mt-3 text-xs text-slate-400">
        Storage totals reflect everything in the bucket (including cover art and the station logo), not just the
        three media types broken out above.
      </p>
    </section>
  );
}
