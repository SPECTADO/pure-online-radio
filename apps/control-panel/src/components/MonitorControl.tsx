import { useEffect, useRef, type KeyboardEvent } from "react";
import { isBroadcastingPhase, useLiveMicStore } from "../lib/liveMicStore";
import { useMonitorStore, prepareMonitor, monitorModeNeedsHeadphones, type MonitorMode, type MonitorStatus } from "../lib/monitor/monitorStore";
import { canSelectOutputDevice } from "../lib/audio/outputDevices";
import { useAudioOutputDevices } from "../lib/useAudioInputDevices";
import { usePopover } from "../lib/usePopover";

const MODES: { mode: MonitorMode; label: string; hint: string }[] = [
  { mode: "off", label: "Off", hint: "Nothing plays." },
  {
    mode: "stream",
    label: "Stream",
    hint: "The real broadcast, exactly as listeners hear it -- a few seconds behind.",
  },
  {
    mode: "realtime",
    label: "Realtime",
    hint: "Approximate: the browser replays the current mix (songs, crossfades, jingles, ducking) with no delay. Other presenters' voices are not included.",
  },
];

const DOT_CLASSES: Record<MonitorStatus, string> = {
  off: "bg-slate-400",
  starting: "bg-amber-500 animate-pulse",
  waiting: "bg-amber-500 animate-pulse",
  reconnecting: "bg-amber-500 animate-pulse",
  playing: "bg-emerald-500",
  stale: "bg-amber-500",
  error: "bg-red-500",
};

const STATUS_TEXT: Record<MonitorStatus, string> = {
  off: "Off",
  starting: "Starting…",
  waiting: "Waiting for the encoder…",
  reconnecting: "Reconnecting…",
  playing: "Playing",
  stale: "Encoder silent",
  error: "Error",
};

function pillLabel(mode: MonitorMode, latencySec: number | null): string {
  if (mode === "stream") return latencySec !== null ? `Stream · ~${Math.round(latencySec)} s behind` : "Stream · delayed";
  if (mode === "realtime") return "Realtime · approx.";
  return "Monitor off";
}

/**
 * Header Monitor: a pill in the TopBar's left slot with a popover holding the Off / Stream / Realtime switch,
 * volume, output device, the headphone confirmation and "Hear my mic". State and engines live in monitorStore.ts.
 */
export function MonitorControl() {
  const mode = useMonitorStore((s) => s.mode);
  const status = useMonitorStore((s) => s.status);
  const message = useMonitorStore((s) => s.message);
  const latencySec = useMonitorStore((s) => s.streamLatencySec);
  const volume = useMonitorStore((s) => s.volume);
  const outputDeviceId = useMonitorStore((s) => s.outputDeviceId);
  const headphonesConfirmed = useMonitorStore((s) => s.headphonesConfirmed);
  const previewMuted = useMonitorStore((s) => s.previewMuted);
  const micMonitor = useMonitorStore((s) => s.micMonitor);
  const micMonitorVolume = useMonitorStore((s) => s.micMonitorVolume);
  const setMode = useMonitorStore((s) => s.setMode);
  const setVolume = useMonitorStore((s) => s.setVolume);
  const setOutputDevice = useMonitorStore((s) => s.setOutputDevice);
  const confirmHeadphones = useMonitorStore((s) => s.confirmHeadphones);
  const setMicMonitor = useMonitorStore((s) => s.setMicMonitor);
  const setMicMonitorVolume = useMonitorStore((s) => s.setMicMonitorVolume);
  const onAir = useLiveMicStore((s) => isBroadcastingPhase(s.phase));
  const anyoneOnAir = useLiveMicStore((s) => (s.server?.sessions ?? []).some((x) => x.state !== "ending"));

  const { isOpen, setIsOpen, ref } = usePopover<HTMLDivElement>();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const radioRefs = useRef<Record<MonitorMode, HTMLButtonElement | null>>({ off: null, stream: null, realtime: null });
  const wasOpen = useRef(false);

  const outputSupported = canSelectOutputDevice();
  const { devices: outputs } = useAudioOutputDevices();

  useEffect(() => useMonitorStore.getState().init(), []);

  // Focus the selected mode on open; give focus back to the pill when the popover closes (Escape, outside click).
  useEffect(() => {
    if (isOpen) {
      prepareMonitor();
      radioRefs.current[useMonitorStore.getState().mode]?.focus();
    } else if (wasOpen.current) {
      // Only when focus was inside the popover (it is now on <body>); an outside click keeps its own target.
      const active = document.activeElement;
      if (!active || active === document.body || ref.current?.contains(active)) triggerRef.current?.focus();
    }
    wasOpen.current = isOpen;
  }, [isOpen, ref]);

  const micOn = micMonitor.state === "on" || micMonitor.state === "starting";
  const modeBlocked = (m: MonitorMode) => !headphonesConfirmed && monitorModeNeedsHeadphones(m, onAir, anyoneOnAir);

  function handleRadioKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const next = MODES[(index + delta + MODES.length) % MODES.length]!;
    // Arrow keys select as well as move (the WAI-ARIA radio-group pattern); a keydown is a user gesture too.
    setMode(next.mode);
    radioRefs.current[next.mode]?.focus();
  }

  const statusText = message ?? (mode === "off" ? null : STATUS_TEXT[status]);

  return (
    <div ref={ref} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={`Monitor: ${pillLabel(mode, latencySec)}${previewMuted && mode !== "off" ? ", muted while a preview plays" : ""}`}
        className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
      >
        <span className={`h-2 w-2 rounded-full ${DOT_CLASSES[mode === "off" ? "off" : status]}`} aria-hidden />
        {pillLabel(mode, latencySec)}
        {previewMuted && mode !== "off" && <span className="text-slate-400">(muted)</span>}
        {micOn && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">mic</span>}
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label="Monitor"
          className="absolute left-0 z-20 mt-2 w-96 space-y-4 rounded-md border border-slate-200 bg-white p-4 text-sm text-slate-600 shadow-lg"
        >
          <div>
            <div className="mb-2 font-medium text-slate-500" id="monitor-mode-label">
              Monitor
            </div>
            <div
              role="radiogroup"
              aria-labelledby="monitor-mode-label"
              className="inline-flex rounded-md border border-slate-300 p-0.5"
            >
              {MODES.map((m, i) => {
                const selected = mode === m.mode;
                const disabled = modeBlocked(m.mode);
                return (
                  <button
                    key={m.mode}
                    ref={(el) => {
                      radioRefs.current[m.mode] = el;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-disabled={disabled || undefined}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => !disabled && setMode(m.mode)}
                    onKeyDown={(e) => handleRadioKeyDown(e, i)}
                    className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                      selected ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-50"
                    } ${disabled ? "cursor-not-allowed opacity-40" : ""}`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-slate-400">{MODES.find((m) => m.mode === mode)?.hint}</p>
            {statusText && (
              <p
                role="status"
                className={`mt-1 text-xs ${status === "error" ? "text-red-700" : status === "stale" || status === "reconnecting" ? "text-yellow-800" : "text-slate-500"}`}
              >
                {statusText}
              </p>
            )}
            {previewMuted && mode !== "off" && (
              <p className="mt-1 text-xs text-slate-500">Muted while a library preview plays.</p>
            )}
          </div>

          <label className="flex items-center gap-3">
            <span className="w-20 shrink-0 font-medium text-slate-500">Volume</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="min-w-0 flex-1"
            />
            <span className="w-10 shrink-0 text-right tabular-nums text-slate-400">{Math.round(volume * 100)}%</span>
          </label>

          {outputSupported && (
            <label className="flex items-center gap-3">
              <span className="w-20 shrink-0 font-medium text-slate-500">Output</span>
              <select
                value={outputDeviceId}
                onChange={(e) => setOutputDevice(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              >
                <option value="">System default</option>
                {outputs.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
                {outputDeviceId !== "" && !outputs.some((d) => d.deviceId === outputDeviceId) && (
                  <option value={outputDeviceId}>Remembered device (not connected)</option>
                )}
              </select>
            </label>
          )}

          <div className="border-t border-slate-100 pt-3">
            {headphonesConfirmed ? (
              <p className="text-xs text-slate-500">✓ You confirmed you're on headphones (for this session).</p>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-slate-500">
                  On air, the microphone has no echo cancellation: a monitor on speakers goes straight back to air.
                  {onAir
                    ? " You're on air -- confirm headphones to turn the monitor on."
                    : anyoneOnAir && " Someone is on air -- confirm headphones to turn the Stream monitor on."}
                </p>
                <button
                  type="button"
                  onClick={confirmHeadphones}
                  className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
                >
                  I'm on headphones
                </button>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={micOn}
                aria-labelledby="monitor-mic-label"
                disabled={!headphonesConfirmed && !micOn}
                onClick={() => setMicMonitor(!micOn)}
                className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  micOn ? "bg-slate-900" : "bg-slate-300"
                }`}
              >
                <span
                  aria-hidden
                  className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${micOn ? "left-4.5" : "left-0.5"}`}
                />
              </button>
              <span id="monitor-mic-label" className="font-medium text-slate-500">
                Hear my mic (headphones only)
              </span>
            </div>
            {(micMonitor.state === "unavailable" || micMonitor.state === "error") && (
              <p role="status" className={`text-xs ${micMonitor.state === "error" ? "text-red-700" : "text-slate-400"}`}>
                {micMonitor.reason}
              </p>
            )}
            {micOn && mode === "stream" && (
              <p className="rounded-md bg-yellow-50 px-3 py-2 text-xs text-yellow-800">
                In Stream mode your voice also comes back a few seconds later, from the broadcast.
              </p>
            )}
            {micOn && (
              <label className="flex items-center gap-3">
                <span className="w-20 shrink-0 font-medium text-slate-500">Mic level</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={micMonitorVolume}
                  onChange={(e) => setMicMonitorVolume(Number(e.target.value))}
                  className="min-w-0 flex-1"
                />
                <span className="w-10 shrink-0 text-right tabular-nums text-slate-400">
                  {Math.round(micMonitorVolume * 100)}%
                </span>
              </label>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
