import { type FormEvent, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  buildPublicStream,
  type ApplyStreamSettingsResponseDTO,
  type StreamCodec,
  type StreamOutputMode,
  type StreamSettingsResponseDTO,
  type UpdateStreamSettingsRequestDTO,
} from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { showToast } from "../lib/toastStore";
import { formatDateTime, formatUptime } from "../lib/format";
import { useTimeFormat } from "../lib/useTimeFormat";
import { Modal } from "../components/Modal";
import { gateProps, useCan } from "../lib/permissions";
import { applyModeSwitch, describeDifferences, describeRunning, outputModeLabel } from "../lib/streamApply";

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";
const labelClass = "mb-1 block text-sm font-medium text-slate-700";

const STREAM_SETTINGS_KEY = ["settings", "stream"];

const CODECS: StreamCodec[] = ["AAC", "MP3"];

const OUTPUT_MODES: { value: StreamOutputMode; label: string }[] = [
  { value: "HLS", label: "HLS" },
  { value: "ICECAST", label: "Icecast" },
];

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

  const [outputMode, setOutputMode] = useState<StreamOutputMode>("HLS");
  const [codec, setCodec] = useState<StreamCodec>("AAC");
  const [lowBitrateKbps, setLowBitrateKbps] = useState(64);
  const [highBitrateKbps, setHighBitrateKbps] = useState(256);
  const [segmentSeconds, setSegmentSeconds] = useState(4);
  const [segmentCount, setSegmentCount] = useState(8);
  const [lowLatencyEnabled, setLowLatencyEnabled] = useState(false);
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
    // `?? "HLS"`: an api older than 0.6 (mid-upgrade) answers without the field, and it only knows HLS.
    setOutputMode(query.data.outputMode ?? "HLS");
    setCodec(query.data.codec);
    setLowBitrateKbps(query.data.lowBitrateKbps);
    setHighBitrateKbps(query.data.highBitrateKbps);
    setSegmentSeconds(query.data.segmentSeconds);
    setSegmentCount(query.data.segmentCount);
    setLowLatencyEnabled(query.data.lowLatencyEnabled);
  }, [query.data]);

  const updateMutation = useMutation({
    mutationFn: (payload: UpdateStreamSettingsRequestDTO) =>
      apiClient.patch<StreamSettingsResponseDTO>("/settings/stream", payload),
    onSuccess: (saved) => {
      queryClient.setQueryData(STREAM_SETTINGS_KEY, saved);
      showToast(
        "success",
        saved.apply?.state === "notApplied" ? "Stream settings saved -- use Apply and Restart to put them on air" : "Stream settings saved",
      );
    },
    onError: (err) => {
      const message = err instanceof ApiError ? err.message : "Update failed";
      setError(message);
      showToast("error", `Couldn't save stream settings: ${message}`);
    },
  });

  const applyMutation = useMutation({
    mutationFn: () => apiClient.post<ApplyStreamSettingsResponseDTO>("/settings/stream/apply"),
    onSuccess: (result) => {
      setConfirmApply(false);
      showToast("success", result.result === "pending" ? result.message : "Stream settings applied -- they are on air");
    },
    onError: (err) => {
      setConfirmApply(false);
      const message = err instanceof ApiError ? err.message : "Apply failed";
      showToast("error", `Couldn't apply the stream settings: ${message}`);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: STREAM_SETTINGS_KEY }),
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    // The HLS-only values are always sent as they are: Icecast mode keeps them so switching back restores them.
    updateMutation.mutate({
      outputMode,
      codec,
      lowBitrateKbps,
      highBitrateKbps,
      segmentSeconds,
      segmentCount,
      lowLatencyEnabled,
    });
  }

  const timeShiftWindowSeconds = segmentSeconds * segmentCount;
  const isHls = outputMode === "HLS";
  const icecastAvailable = query.data?.icecastAvailable ?? false;
  const apply = query.data?.apply;
  // The form differs from what is saved: Apply and Restart applies the SAVED settings, not these edits.
  const dirty =
    !!query.data &&
    (outputMode !== (query.data.outputMode ?? "HLS") ||
      codec !== query.data.codec ||
      lowBitrateKbps !== query.data.lowBitrateKbps ||
      highBitrateKbps !== query.data.highBitrateKbps ||
      segmentSeconds !== query.data.segmentSeconds ||
      segmentCount !== query.data.segmentCount ||
      lowLatencyEnabled !== query.data.lowLatencyEnabled);
  const modeSwitch = query.data ? applyModeSwitch(query.data.outputMode ?? "HLS", apply?.running ?? null) : null;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold text-slate-900">Stream Settings</h1>

      {query.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {query.isError && (
        <div className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          Couldn't load stream settings: {(query.error as Error).message}
        </div>
      )}

      {query.data && (
        <form onSubmit={handleSubmit} className="flex max-w-md flex-col gap-6">
          <ApplyBanner
            apply={apply}
            dirty={dirty}
            canApply={canApply}
            applying={applyMutation.isPending}
            onApply={() => setConfirmApply(true)}
          />

          <div className="rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-400">Output</h2>
            <p className="mb-4 text-xs text-slate-500">
              One output at a time. HLS: the web player's adaptive stream at <code>/master.m3u8</code>, with
              time-shift and optional low latency. Icecast: two plain streams any player opens, at{" "}
              <code>/stream/low</code> and <code>/stream/high</code>. Switching changes the listener URL, so links to
              the other one stop working.
            </p>

            <div className="flex gap-2">
              {OUTPUT_MODES.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  disabled={value === "ICECAST" && !icecastAvailable}
                  onClick={() => setOutputMode(value)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                    outputMode === value
                      ? "bg-slate-900 text-white"
                      : "border border-slate-300 text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {!icecastAvailable && (
              <p className="mt-2 text-xs text-slate-400">
                Icecast is not configured: set <code>ICECAST_SOURCE_PASSWORD</code> and{" "}
                <code>ICECAST_ADMIN_PASSWORD</code> in <code>.env</code> and recreate the stack to use it.
              </p>
            )}
          </div>

          <ListenerUrlsCard settings={query.data} />

          <div className="rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">
              Codec &amp; Bitrate
            </h2>

            <div className="flex flex-col gap-4">
              <label>
                <span className={labelClass}>Codec</span>
                <select
                  value={codec}
                  onChange={(e) => setCodec(e.target.value as StreamCodec)}
                  className={inputClass}
                >
                  {CODECS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-slate-400">
                  Used by both stream variants below.
                  {!isHls && " MP3 is the most compatible choice for Icecast: every browser and player plays it."}
                </p>
              </label>

              <div className="grid grid-cols-2 gap-4">
                <label>
                  <span className={labelClass}>Low bitrate (kbps)</span>
                  <input
                    type="number"
                    min={32}
                    max={320}
                    value={lowBitrateKbps}
                    onChange={(e) => setLowBitrateKbps(Number(e.target.value))}
                    className={inputClass}
                  />
                </label>
                <label>
                  <span className={labelClass}>High bitrate (kbps)</span>
                  <input
                    type="number"
                    min={32}
                    max={320}
                    value={highBitrateKbps}
                    onChange={(e) => setHighBitrateKbps(Number(e.target.value))}
                    className={inputClass}
                  />
                </label>
              </div>
              <p className="text-xs text-slate-400">
                The low variant is mixed down to mono/44.1kHz, the high variant kept
                stereo/48kHz -- listeners' players pick whichever fits their connection.
              </p>
            </div>
          </div>

          {/* HLS-only settings: hidden (but kept and saved unchanged) in Icecast mode. */}
          {isHls && (
            <>
              <div className="rounded-lg border border-slate-200 bg-white p-6">
                <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-400">
                  Segments &amp; Time-Shift
                </h2>
                <p className="mb-4 text-xs text-slate-500">
                  Segment length trades off start-up/seek latency against request overhead; segment
                  count controls how far back a listener can rewind (the live-edge/time-shift window).
                </p>

                <div className="grid grid-cols-2 gap-4">
                  <label>
                    <span className={labelClass}>Segment length (seconds)</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={segmentSeconds}
                      onChange={(e) => setSegmentSeconds(Number(e.target.value))}
                      className={inputClass}
                    />
                  </label>
                  <label>
                    <span className={labelClass}>Segment count</span>
                    <input
                      type="number"
                      min={3}
                      max={30}
                      value={segmentCount}
                      onChange={(e) => setSegmentCount(Number(e.target.value))}
                      className={inputClass}
                    />
                  </label>
                </div>

                <p className="mt-2 text-xs text-slate-400">
                  ~{formatUptime(timeShiftWindowSeconds)} time-shift/DVR window at these values
                  {lowLatencyEnabled ? " (also sets the LL-HLS part size, below)" : ""}.
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-6">
                <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-400">
                  Low Latency HLS
                </h2>
                <p className="mb-4 text-xs text-slate-500">
                  Real LL-HLS: fragmented MP4 (CMAF) with genuine EXT-X-PART/PRELOAD-HINT byte-range
                  parts, packaged by GPAC alongside ffmpeg (ffmpeg's own HLS muxer has no
                  partial-segment support at all). Cuts glass-to-glass latency from ~16-32s down to
                  roughly 1-2s. Requires the AAC codec above -- MP3-in-fMP4 isn't a supported HLS
                  combination.
                </p>

                <div className="flex gap-2">
                  {([false, true] as const).map((value) => (
                    <button
                      key={String(value)}
                      type="button"
                      disabled={value && codec === "MP3"}
                      onClick={() => setLowLatencyEnabled(value)}
                      className={`rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                        lowLatencyEnabled === value
                          ? "bg-slate-900 text-white"
                          : "border border-slate-300 text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {value ? "On" : "Off"}
                    </button>
                  ))}
                </div>
                {codec === "MP3" && (
                  <p className="mt-2 text-xs text-slate-400">Switch the codec to AAC above to enable this.</p>
                )}
              </div>
            </>
          )}

          <div className="flex items-center justify-between border-t border-slate-100 pt-4">
            <span className="text-xs text-slate-400">Last updated {formatDateTime(query.data.updatedAt, timeFormat)}</span>
            <button
              type="submit"
              disabled={updateMutation.isPending}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {updateMutation.isPending ? "Saving…" : "Save changes"}
            </button>
          </div>

          {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
        </form>
      )}

      {confirmApply && query.data && (
        <Modal title="Apply stream settings now?" onClose={() => !applyMutation.isPending && setConfirmApply(false)}>
          <div className="flex flex-col gap-3 text-sm text-slate-600">
            <p>
              The encoder restarts its output with the saved settings. <strong>Listeners drop for a few seconds</strong>{" "}
              and their players reconnect by themselves. The music, queue, live mic and relays keep running.
            </p>
            {modeSwitch && (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
                This switches the output from {outputModeLabel(modeSwitch.from)} to {outputModeLabel(modeSwitch.to)}:{" "}
                <strong>the listener URL changes</strong> (
                {modeSwitch.to === "ICECAST" ? (
                  <>
                    <code>/stream/low</code> and <code>/stream/high</code> instead of <code>/master.m3u8</code>
                  </>
                ) : (
                  <>
                    <code>/master.m3u8</code> instead of <code>/stream/low</code> and <code>/stream/high</code>
                  </>
                )}
                ), so apps and links that use the old one stop working. The web player follows by itself.
              </p>
            )}
            {dirty && <p className="text-amber-700">Your unsaved changes on this page are not part of it -- save them first.</p>}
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
              {...gateProps(canApply, "settings.stream", { disabled: applyMutation.isPending })}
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

/**
 * Whether the saved settings are on air (`apply` in GET /settings/stream, from the encoder's heartbeat): a "not
 * applied" banner with the Apply and Restart button, an "encoder offline" note, and the encoder's own output error (e.g. it
 * refused Icecast mode for a missing source password) when it reports one.
 */
function ApplyBanner({
  apply,
  dirty,
  canApply,
  applying,
  onApply,
}: {
  apply: StreamSettingsResponseDTO["apply"];
  dirty: boolean;
  canApply: boolean;
  applying: boolean;
  onApply: () => void;
}) {
  // An api older than "Apply and Restart" sends no apply status: nothing to say.
  if (!apply) return null;
  return (
    <>
      {apply.state === "notApplied" && (
        <div className="flex items-start justify-between gap-4 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <div>
            <p className="font-medium">The saved settings are not applied.</p>
            <p className="mt-1 text-xs">
              Not on air yet: {describeDifferences(apply.differences)}.
              {apply.running && <> The encoder runs {describeRunning(apply.running)}.</>}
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
      {apply.outputError && (
        <div className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          <span className="font-medium">The encoder reports:</span> {apply.outputError}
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
  // An api older than 0.6 sends no publicBaseUrl (nor outputMode); the panel's own origin is the best guess then.
  const stream = buildPublicStream(settings.outputMode ?? "HLS", settings, settings.publicBaseUrl ?? window.location.origin);
  const rows =
    stream.mode === "HLS"
      ? [{ label: "HLS (adaptive, low + high)", url: stream.hls.absoluteUrl }]
      : [
          {
            label: `Low -- ${stream.icecast.low.codec}, ${stream.icecast.low.bitrateKbps} kbps, mono`,
            url: stream.icecast.low.absoluteUrl,
          },
          {
            label: `High -- ${stream.icecast.high.codec}, ${stream.icecast.high.bitrateKbps} kbps, stereo`,
            url: stream.icecast.high.absoluteUrl,
          },
        ];

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-400">Listener URLs</h2>
      <p className="mb-4 text-xs text-slate-500">
        For apps, players and directories, for the saved output ({stream.mode === "HLS" ? "HLS" : "Icecast"}). They
        work once these settings are applied. The web player finds the right one by itself.
      </p>
      <ul className="flex flex-col gap-3">
        {rows.map((row) => (
          <li key={row.url}>
            <div className="mb-1 text-xs font-medium text-slate-600">{row.label}</div>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-slate-50 px-2 py-1.5 text-xs text-slate-700" title={row.url}>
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
