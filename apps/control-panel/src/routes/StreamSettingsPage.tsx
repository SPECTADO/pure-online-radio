import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  buildPublicStream,
  type ApplyStreamSettingsResponseDTO,
  type HlsOutputSettings,
  type IcecastOutputSettings,
  type StreamCodec,
  type StreamSettingsIssue,
  type StreamSettingsResponseDTO,
} from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { showToast } from "../lib/toastStore";
import { formatDateTime, formatUptime } from "../lib/format";
import { useTimeFormat } from "../lib/useTimeFormat";
import { Modal } from "../components/Modal";
import { gateProps, useCan } from "../lib/permissions";
import {
  broadcastsNothing,
  describeApplyDifferences,
  describeApplyPlan,
  describeRunningOutputs,
  planApply,
  runningOutputs,
} from "../lib/streamApply";
import { formFromSettings, formIssues, formToRequest, isFormDirty, type StreamForm } from "../lib/streamForm";

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";
const labelClass = "mb-1 block text-sm font-medium text-slate-700";

const STREAM_SETTINGS_KEY = ["settings", "stream"];

const CODECS: StreamCodec[] = ["AAC", "MP3"];

export function StreamSettingsPage() {
  const timeFormat = useTimeFormat();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: STREAM_SETTINGS_KEY,
    queryFn: () => apiClient.get<StreamSettingsResponseDTO>("/settings/stream"),
    // Keeps the "not applied" banner in step with the encoder's heartbeat (every 5 s).
    refetchInterval: 5_000,
  });
  const canApply = useCan("settings.stream");
  const [confirmApply, setConfirmApply] = useState(false);
  // Saving with both outputs off is asked first: the station stops broadcasting once that is applied.
  const [confirmStop, setConfirmStop] = useState(false);

  const [form, setForm] = useState<StreamForm | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Seed local form state once the current settings load -- same singleton-settings-form
  // pattern as StationSettingsPage/QueueRulesPage (fetched once, not a list of
  // independently-editable rows).
  // Only when the SAVED settings change (first load, a save, someone else's save) -- not on every poll, which would
  // throw away what the user is typing.
  const seededUpdatedAt = useRef<string | null>(null);
  useEffect(() => {
    if (!query.data || seededUpdatedAt.current === query.data.updatedAt) return;
    seededUpdatedAt.current = query.data.updatedAt;
    setForm(formFromSettings(query.data));
  }, [query.data]);

  const updateMutation = useMutation({
    mutationFn: (payload: ReturnType<typeof formToRequest>) =>
      apiClient.patch<StreamSettingsResponseDTO>("/settings/stream", payload),
    onSuccess: (saved) => {
      setConfirmStop(false);
      queryClient.setQueryData(STREAM_SETTINGS_KEY, saved);
      showToast(
        "success",
        saved.apply?.state === "notApplied"
          ? "Stream settings saved -- use Apply and Restart to put them on air"
          : "Stream settings saved",
      );
    },
    onError: (err) => {
      setConfirmStop(false);
      const message = err instanceof ApiError ? err.message : "Update failed";
      setError(message);
      showToast("error", `Couldn't save stream settings: ${message}`);
    },
  });

  const applyMutation = useMutation({
    mutationFn: () => apiClient.post<ApplyStreamSettingsResponseDTO>("/settings/stream/apply"),
    onSuccess: (result) => {
      setConfirmApply(false);
      showToast("success", result.message || "Stream settings applied -- they are on air");
    },
    onError: (err) => {
      setConfirmApply(false);
      const message = err instanceof ApiError ? err.message : "Apply failed";
      showToast("error", `Couldn't apply the stream settings: ${message}`);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: STREAM_SETTINGS_KEY }),
  });

  const issues = form ? formIssues(form) : [];

  function save() {
    if (!form) return;
    updateMutation.mutate(formToRequest(form));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!form || issues.length > 0) return;
    if (broadcastsNothing(form)) setConfirmStop(true);
    else save();
  }

  function patchHls(patch: Partial<HlsOutputSettings>) {
    setForm((f) => (f ? { ...f, hls: { ...f.hls, ...patch } } : f));
  }
  function patchIcecast(patch: Partial<IcecastOutputSettings>) {
    setForm((f) => (f ? { ...f, icecast: { ...f.icecast, ...patch } } : f));
  }

  const icecastAvailable = query.data?.icecastAvailable ?? false;
  const apply = query.data?.apply;
  // The form differs from what is saved: Apply and Restart applies the SAVED settings, not these edits.
  const dirty = !!form && !!query.data && isFormDirty(form, query.data);
  const plan = planApply(apply);
  const planText = describeApplyPlan(plan, runningOutputs(apply));
  const urlChanges = (["hls", "icecast"] as const)
    .filter((key) => plan[key] === "start" || plan[key] === "stop")
    .map(
      (key) => `${key === "hls" ? "HLS" : "Icecast"} ${plan[key] === "start" ? "becomes available" : "stops working"}`,
    );
  const issuesFor = (output: "hls" | "icecast") => issues.filter((i) => i.path[0] === output);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold text-slate-900">Stream Settings</h1>

      {query.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {query.isError && (
        <div className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          Couldn't load stream settings: {(query.error as Error).message}
        </div>
      )}

      {query.data && form && (
        <form onSubmit={handleSubmit} className="flex max-w-5xl flex-col gap-6">
          <ApplyBanner
            apply={apply}
            planText={planText}
            dirty={dirty}
            canApply={canApply}
            applying={applyMutation.isPending}
            onApply={() => setConfirmApply(true)}
          />

          <p className="text-xs text-slate-500">
            Two independent outputs, each with its own codec and bitrates. Switch on either one, both, or none (the
            programme keeps running, but nothing is sent out). Applying a change restarts only the output it changes.
          </p>

          <ListenerUrlsCard settings={query.data} />

          {/* The two outputs side by side on a wide screen, stacked on a narrow one. */}
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <OutputCard
              title="HLS"
              description={
                <>
                  The web player's adaptive stream at <code>/master.m3u8</code>, with time-shift and optional low
                  latency.
                </>
              }
              enabled={form.hls.enabled}
              onEnabledChange={(enabled) => patchHls({ enabled })}
            >
              <CodecAndBitrates
                idPrefix="hls"
                value={form.hls}
                onChange={patchHls}
                note="Used by both stream variants."
              />

              <div>
                <h3 className="mb-1 text-sm font-medium text-slate-700">Segments &amp; Time-Shift</h3>
                <p className="mb-3 text-xs text-slate-500">
                  Segment length trades off start-up/seek latency against request overhead; segment count controls how
                  far back a listener can rewind (the live-edge/time-shift window).
                </p>
                <div className="grid grid-cols-2 gap-4">
                  <label>
                    <span className={labelClass}>Segment length (seconds)</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={form.hls.segmentSeconds}
                      onChange={(e) => patchHls({ segmentSeconds: Number(e.target.value) })}
                      className={inputClass}
                    />
                  </label>
                  <label>
                    <span className={labelClass}>Segment count</span>
                    <input
                      type="number"
                      min={3}
                      max={30}
                      value={form.hls.segmentCount}
                      onChange={(e) => patchHls({ segmentCount: Number(e.target.value) })}
                      className={inputClass}
                    />
                  </label>
                </div>
                <p className="mt-2 text-xs text-slate-400">
                  ~{formatUptime(form.hls.segmentSeconds * form.hls.segmentCount)} time-shift/DVR window at these values
                  {form.hls.lowLatencyEnabled ? " (also sets the LL-HLS part size, below)" : ""}.
                </p>
              </div>

              <div>
                <h3 className="mb-1 text-sm font-medium text-slate-700">Low Latency HLS</h3>
                <p className="mb-3 text-xs text-slate-500">
                  Real LL-HLS: fragmented MP4 (CMAF) with genuine EXT-X-PART/PRELOAD-HINT byte-range parts, packaged by
                  GPAC alongside ffmpeg (ffmpeg's own HLS muxer has no partial-segment support at all). Cuts
                  glass-to-glass latency from ~16-32s down to roughly 1-2s. Requires the AAC codec above -- MP3-in-fMP4
                  isn't a supported HLS combination.
                </p>
                <div className="flex gap-2">
                  {([false, true] as const).map((value) => (
                    <button
                      key={String(value)}
                      type="button"
                      disabled={value && form.hls.codec === "MP3"}
                      onClick={() => patchHls({ lowLatencyEnabled: value })}
                      className={`rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                        form.hls.lowLatencyEnabled === value
                          ? "bg-slate-900 text-white"
                          : "border border-slate-300 text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {value ? "On" : "Off"}
                    </button>
                  ))}
                </div>
                {form.hls.codec === "MP3" && (
                  <p className="mt-2 text-xs text-slate-400">Switch the codec to AAC above to enable this.</p>
                )}
              </div>
              <IssueList issues={issuesFor("hls")} />
            </OutputCard>

            <OutputCard
              title="Icecast"
              description={
                <>
                  Two plain streams any player opens, at <code>/stream/low</code> and <code>/stream/high</code>.
                </>
              }
              enabled={form.icecast.enabled}
              onEnabledChange={(enabled) => patchIcecast({ enabled })}
              switchDisabled={!icecastAvailable && !form.icecast.enabled}
              footer={
                !icecastAvailable && (
                  <p className="text-xs text-slate-400">
                    Icecast is not configured: set <code>ICECAST_SOURCE_PASSWORD</code> and{" "}
                    <code>ICECAST_ADMIN_PASSWORD</code> in <code>.env</code> and recreate the stack to use it.
                  </p>
                )
              }
            >
              <CodecAndBitrates
                idPrefix="icecast"
                value={form.icecast}
                onChange={patchIcecast}
                note="Used by both mounts below. MP3 is the most compatible choice for Icecast: every browser and player plays it."
              />
              <IssueList issues={issuesFor("icecast")} />
            </OutputCard>
          </div>

          <div className="flex items-center justify-between border-t border-slate-100 pt-4">
            <span className="text-xs text-slate-400">
              Last updated {formatDateTime(query.data.updatedAt, timeFormat)}
            </span>
            <button
              type="submit"
              disabled={updateMutation.isPending || issues.length > 0}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {updateMutation.isPending ? "Saving…" : "Save changes"}
            </button>
          </div>

          {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
        </form>
      )}

      {confirmStop && (
        <Modal title="Stop broadcasting?" onClose={() => !updateMutation.isPending && setConfirmStop(false)}>
          <div className="flex flex-col gap-3 text-sm text-slate-600">
            <p className="rounded-md bg-red-50 px-3 py-2 text-red-700">
              <strong>The station will stop broadcasting</strong> once these settings are applied: both outputs are off.
            </p>
            <p>
              The queue, schedule and mix keep running and plays are still recorded, but nothing is sent to listeners
              until you switch an output on again. The panel shows a warning on every page meanwhile.
            </p>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmStop(false)}
              disabled={updateMutation.isPending}
              className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={save}
              disabled={updateMutation.isPending}
              className="rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {updateMutation.isPending ? "Saving…" : "Save anyway"}
            </button>
          </div>
        </Modal>
      )}

      {confirmApply && query.data && (
        <Modal title="Apply stream settings now?" onClose={() => !applyMutation.isPending && setConfirmApply(false)}>
          <div className="flex flex-col gap-3 text-sm text-slate-600">
            {broadcastsNothing(query.data) && (
              <p className="rounded-md bg-red-50 px-3 py-2 text-red-700">
                <strong>The station will stop broadcasting:</strong> both outputs are saved as off.
              </p>
            )}
            <p>
              {planText ? <strong>{planText}</strong> : <strong>No output changes.</strong>} The encoder changes only
              the outputs named as starting, stopping or restarting. The music, queue, live mic and relays keep running.
            </p>
            {(plan.hls === "restart" || plan.icecast === "restart") && (
              <p>Listeners of a restarted output drop for a few seconds and their players reconnect by themselves.</p>
            )}
            {urlChanges.length > 0 && (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
                Switching an output on or off changes which listener URLs work: {urlChanges.join("; ")}.
                {(plan.hls === "stop" || plan.icecast === "stop") &&
                  " Apps and links that use a stopped output stop working."}{" "}
                The web player follows by itself.
              </p>
            )}
            {dirty && (
              <p className="text-amber-700">Your unsaved changes on this page are not part of it -- save them first.</p>
            )}
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmApply(false)}
              disabled={applyMutation.isPending}
              className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => applyMutation.mutate()}
              {...gateProps(canApply, "settings.stream", {
                disabled: applyMutation.isPending,
              })}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {applyMutation.isPending ? "Applying…" : "Apply and Restart"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** One output's card: its name, the Enabled switch and, below, its settings (kept, dimmed, while it is off). */
function OutputCard({
  title,
  description,
  enabled,
  onEnabledChange,
  switchDisabled = false,
  footer,
  children,
}: {
  title: string;
  description: ReactNode;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  switchDisabled?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const labelId = `output-${title.toLowerCase()}-label`;
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6" aria-labelledby={labelId}>
      <div className="flex items-center justify-between gap-3">
        <h2 id={labelId} className="text-sm font-semibold uppercase tracking-wide text-slate-400">
          {title}
        </h2>
        <div className="flex items-center gap-2">
          <span className={`text-xs font-medium ${enabled ? "text-emerald-700" : "text-slate-400"}`}>
            {enabled ? "Enabled" : "Disabled"}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={`${title} enabled`}
            disabled={switchDisabled}
            onClick={() => onEnabledChange(!enabled)}
            className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              enabled ? "bg-slate-900" : "bg-slate-300"
            }`}
          >
            <span
              aria-hidden
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${enabled ? "left-4.5" : "left-0.5"}`}
            />
          </button>
        </div>
      </div>
      <p className="mt-1 mb-4 text-xs text-slate-500">{description}</p>
      {footer && <div className="mb-4">{footer}</div>}
      <div className={`flex flex-col gap-5 ${enabled ? "" : "opacity-60"}`}>
        {!enabled && (
          <p className="text-xs text-slate-500">Off: these settings are kept and used when you switch it on.</p>
        )}
        {children}
      </div>
    </section>
  );
}

/** Codec and the low/high bitrates, the same fields for both outputs. */
function CodecAndBitrates({
  idPrefix,
  value,
  onChange,
  note,
}: {
  idPrefix: string;
  value: {
    codec: StreamCodec;
    lowBitrateKbps: number;
    highBitrateKbps: number;
  };
  onChange: (patch: { codec?: StreamCodec; lowBitrateKbps?: number; highBitrateKbps?: number }) => void;
  note: string;
}) {
  return (
    <div className="flex flex-col gap-4">
      <label>
        <span className={labelClass}>Codec</span>
        <select
          id={`${idPrefix}-codec`}
          value={value.codec}
          onChange={(e) => onChange({ codec: e.target.value as StreamCodec })}
          className={inputClass}
        >
          {CODECS.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-slate-400">{note}</p>
      </label>

      <div className="grid grid-cols-2 gap-4">
        <label>
          <span className={labelClass}>Low bitrate (kbps)</span>
          <input
            id={`${idPrefix}-low`}
            type="number"
            min={32}
            max={320}
            value={value.lowBitrateKbps}
            onChange={(e) => onChange({ lowBitrateKbps: Number(e.target.value) })}
            className={inputClass}
          />
        </label>
        <label>
          <span className={labelClass}>High bitrate (kbps)</span>
          <input
            id={`${idPrefix}-high`}
            type="number"
            min={32}
            max={320}
            value={value.highBitrateKbps}
            onChange={(e) => onChange({ highBitrateKbps: Number(e.target.value) })}
            className={inputClass}
          />
        </label>
      </div>
      <p className="text-xs text-slate-400">
        The low variant is mixed down to mono/44.1kHz, the high variant kept stereo/48kHz -- listeners' players pick
        whichever fits their connection.
      </p>
    </div>
  );
}

function IssueList({ issues }: { issues: StreamSettingsIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
      {issues.map((issue) => (
        <li key={issue.path.join(".")}>{issue.message}</li>
      ))}
    </ul>
  );
}

/**
 * Whether the saved settings are on air (`apply` in GET /settings/stream, from the encoder's heartbeat): a "not
 * applied" banner with the Apply and Restart button, an "encoder offline" note, and the encoder's own output error (e.g. it
 * refused Icecast for a missing source password) when it reports one.
 */
function ApplyBanner({
  apply,
  planText,
  dirty,
  canApply,
  applying,
  onApply,
}: {
  apply: StreamSettingsResponseDTO["apply"];
  planText: string;
  dirty: boolean;
  canApply: boolean;
  applying: boolean;
  onApply: () => void;
}) {
  // An api older than "Apply and Restart" sends no apply status: nothing to say.
  if (!apply) return null;
  const running = describeRunningOutputs(apply);
  const errors = [apply.hls.error, apply.icecast.error].filter((e): e is string => !!e);
  return (
    <>
      {apply.state === "notApplied" && (
        <div className="flex items-start justify-between gap-4 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <div>
            <p className="font-medium">The saved settings are not applied.</p>
            <p className="mt-1 text-xs">
              Not on air yet: {describeApplyDifferences(apply)}.
              {running ? <> The encoder runs {running}.</> : <> The encoder runs no output.</>}
              {planText && <> Apply and Restart: {planText}</>}
              {dirty && " Apply and Restart uses the saved settings, not unsaved edits on this page."}
            </p>
          </div>
          <button
            type="button"
            onClick={onApply}
            {...gateProps(canApply, "settings.stream", { disabled: applying })}
            className="shrink-0 rounded-md bg-amber-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {applying ? "Applying…" : "Apply and Restart"}
          </button>
        </div>
      )}
      {apply.state === "encoderOffline" && (
        <div className="rounded-md bg-slate-50 px-4 py-3 text-sm text-slate-600">
          The encoder is not running. The saved settings apply when it starts.
        </div>
      )}
      {errors.length > 0 && (
        <div className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          <span className="font-medium">The encoder reports:</span> {errors.join("; ")}
        </div>
      )}
    </>
  );
}

/**
 * Read-only: where listeners connect for the SAVED output (not the form's unsaved choice), as absolute URLs on the
 * station's public address, built by the same helper as the api's GET /public/stream.
 */
function ListenerUrlsCard({ settings }: { settings: StreamSettingsResponseDTO }) {
  // An api older than 0.6 sends no publicBaseUrl; the panel's own origin is the best guess then.
  const stream = buildPublicStream(
    {
      hls: settings.hls.enabled,
      icecast: settings.icecast.enabled ? settings.icecast : null,
    },
    settings.publicBaseUrl ?? window.location.origin,
  );
  const rows = [
    ...(stream.hls ? [{ label: "HLS (adaptive, low + high)", url: stream.hls.absoluteUrl }] : []),
    ...(stream.icecast
      ? [
          {
            label: `Icecast low -- ${stream.icecast.low.codec}, ${stream.icecast.low.bitrateKbps} kbps, mono`,
            url: stream.icecast.low.absoluteUrl,
          },
          {
            label: `Icecast high -- ${stream.icecast.high.codec}, ${stream.icecast.high.bitrateKbps} kbps, stereo`,
            url: stream.icecast.high.absoluteUrl,
          },
        ]
      : []),
  ];

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-400">Listener URLs</h2>
      <p className="mb-4 text-xs text-slate-500">
        For apps, players and directories, for the saved outputs. They work once these settings are applied. The web
        player finds the right one by itself.
      </p>
      {rows.length === 0 && <p className="text-sm text-slate-500">No output is enabled.</p>}
      <ul className="flex flex-col gap-3 lg:gap-2">
        {rows.map((row) => (
          // One line per address on a wide screen (label, address, Copy); label above the address on a narrow one.
          <li key={row.url} className="flex flex-col gap-1 lg:flex-row lg:items-center lg:gap-4">
            <div className="text-xs font-medium text-slate-600 lg:w-72 lg:shrink-0">{row.label}</div>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <code
                className="min-w-0 flex-1 truncate rounded bg-slate-50 px-2 py-1.5 text-xs text-slate-700"
                title={row.url}
              >
                {row.url}
              </code>
              <CopyButton text={row.url} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  async function copy() {
    try {
      // navigator.clipboard exists only in a secure context (HTTPS or localhost).
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(text);
      showToast("success", "URL copied");
    } catch {
      showToast("error", "Couldn't copy -- select the URL and copy it by hand.");
    }
  }
  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={`Copy ${text}`}
      className="shrink-0 rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
    >
      Copy
    </button>
  );
}
