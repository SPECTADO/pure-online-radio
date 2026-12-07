import {
  useLiveMicStore,
  isBroadcastingPhase,
  warmupCountdownSeconds,
  MIC_GAIN_MAX,
  type LiveMicPhase,
} from "../lib/liveMicStore";
import { useAudioInputDevices } from "../lib/useAudioInputDevices";
import { LIVE_MIC_TIMESLICE_MS } from "@spectado/shared-types";
import { describeLiveMicFormat } from "../lib/liveMicBroadcast";
import { useTimeFormat } from "../lib/useTimeFormat";
import { formatTimeOfDay } from "../lib/format";
import { LevelMeter } from "./LevelMeter";
import { useState } from "react";
import {
  formatMicSettingsSummary,
  loadMicSettingsOpen,
  saveMicSettingsOpen,
  summarizeMicSettings,
} from "../lib/audio/micPreferences";

function MicIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={`${className} shrink-0`} aria-hidden="true">
      <path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3z" />
      <path d="M19 11a1 1 0 1 0-2 0 5 5 0 0 1-10 0 1 1 0 1 0-2 0 7 7 0 0 0 6 6.92V20H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-2.08A7 7 0 0 0 19 11z" />
    </svg>
  );
}

/**
 * Who is on air according to the encoder, and whether that is this tab. `onAirElsewhere` is true only for a session
 * that blocks a new one: a session that is already `ending` (draining its last audio) does not -- the encoder fades
 * it out when the next one starts -- so it is shown but offers no Stop/Take over.
 */
export function useOnAir() {
  const phase = useLiveMicStore((s) => s.phase);
  const session = useLiveMicStore((s) => s.server?.session ?? null);
  const localSessionId = useLiveMicStore((s) => s.localSessionId);
  const lastLocalSessionId = useLiveMicStore((s) => s.lastLocalSessionId);
  const isLocal = isBroadcastingPhase(phase) || phase === "stopping" || localSessionId !== null;
  const onAirElsewhere = session !== null && session.state !== "ending" && !isLocal;
  /** The shown session is (or was, while it drains) this tab's own broadcast. */
  const isOwnSession = isLocal || (session !== null && session.sessionId === lastLocalSessionId);
  return { phase, session, isLocal, isOwnSession, onAirElsewhere };
}

function buttonLabel(
  phase: LiveMicPhase,
  onAirElsewhere: boolean,
  warmupSeconds = 0,
): { text: string; red: boolean; disabled: boolean } {
  switch (phase) {
    case "acquiring":
      // Clickable: cancels a start stuck on the permission prompt or a slow device, or Safari's mic warm-up (counted
      // down; it goes on air by itself at 0).
      return { text: warmupSeconds > 0 ? `Mic in ${warmupSeconds}…` : "Opening mic…", red: false, disabled: false };
    case "connecting":
      return { text: "Connecting…", red: true, disabled: false };
    case "live":
      return { text: "ON AIR", red: true, disabled: false };
    case "reconnecting":
      return { text: "Reconnecting…", red: true, disabled: false };
    case "stopping":
      return { text: "Stopping…", red: false, disabled: true };
    default:
      return onAirElsewhere
        ? { text: "ON AIR", red: true, disabled: true }
        : { text: "off air", red: false, disabled: false };
  }
}

/** The big ON AIR / off air toggle shown next to the playback-mode button. */
export function LiveMicButton() {
  const { phase, onAirElsewhere } = useOnAir();
  const goLive = useLiveMicStore((s) => s.goLive);
  const stopLocal = useLiveMicStore((s) => s.stopLocal);
  const warmingUp = useLiveMicStore((s) => s.warmingUp);
  const warmupSeconds = useLiveMicStore((s) => (s.warmingUp ? warmupCountdownSeconds(s.warmupRemainingMs) : 0));
  const { text, red, disabled } = buttonLabel(phase, onAirElsewhere, warmingUp ? Math.max(1, warmupSeconds) : 0);
  const local = isBroadcastingPhase(phase);

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => void (local ? stopLocal() : goLive())}
      title={phase === "acquiring" ? "Click to cancel" : undefined}
      className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-6 text-2xl font-bold tracking-wide transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 ${
        red ? "bg-red-700 text-white" : warmingUp ? "bg-amber-100 text-amber-800" : "bg-slate-200 text-slate-500"
      }`}
    >
      <MicIcon />
      <span className="flex flex-col items-start whitespace-nowrap leading-tight">
        <span className="tabular-nums">{text}</span>
        {warmingUp && <span className="text-xs font-medium tracking-normal">click to cancel</span>}
      </span>
    </button>
  );
}

/**
 * "Mic ready": opens the microphone and keeps it warm without going on air, so ON AIR is instant (Safari delivers a
 * fresh capture far too quiet for ~5 s). States: off -> opening -> warming (countdown) -> ready; click again to
 * release. It stays ready until released or the page is left; going off air also leaves the mic ready.
 */
export function MicReadyButton() {
  const phase = useLiveMicStore((s) => s.phase);
  const micReady = useLiveMicStore((s) => s.micReady);
  const warmupSeconds = useLiveMicStore((s) => warmupCountdownSeconds(s.warmupRemainingMs));
  const { startMicReady, releaseMicReady } = useLiveMicStore.getState();
  const goingOnAir = phase === "acquiring";
  const onAir = isBroadcastingPhase(phase) || phase === "stopping";

  let title: string;
  let detail: string;
  let style: string;
  if (goingOnAir) {
    // ON AIR was clicked: that button counts down (and cancels); the mic is held by the broadcast meanwhile.
    title = warmupSeconds > 0 ? "Warming up…" : "Opening mic…";
    detail = warmupSeconds > 0 ? `on air in ${warmupSeconds} s` : "going on air";
    style = "border border-amber-300 bg-amber-100 text-amber-800";
  } else if (onAir) {
    title = "Mic live";
    detail = "you are on air";
    style = "border border-red-200 bg-red-50 text-red-700";
  } else if (micReady === "opening") {
    title = "Opening mic…";
    detail = "click to cancel";
    style = "border border-slate-300 bg-white text-slate-600";
  } else if (micReady === "on" && warmupSeconds > 0) {
    title = "Warming up…";
    detail = `ready in ${warmupSeconds} s · click to release`;
    style = "border border-amber-300 bg-amber-100 text-amber-800";
  } else if (micReady === "on") {
    title = "Mic ready ✓";
    detail = "ON AIR is instant · click to release";
    style = "border-2 border-green-600 bg-green-50 text-green-800";
  } else {
    title = "Mic ready";
    detail = "warm up the mic first";
    style = "border border-slate-300 bg-white text-slate-600";
  }

  return (
    <button
      type="button"
      disabled={onAir}
      aria-pressed={micReady !== "off"}
      onClick={() => (micReady === "off" ? void startMicReady() : releaseMicReady())}
      className={`flex flex-col items-center justify-center gap-0.5 rounded-lg px-3 py-3 text-center transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 sm:w-40 ${style}`}
    >
      <span className="text-base font-bold tabular-nums">{title}</span>
      <span className="text-[11px] font-medium leading-tight tabular-nums opacity-80">{detail}</span>
    </button>
  );
}

function formatGainDb(gain: number): string {
  return gain <= 0 ? "-∞ dB" : `${gain >= 1 ? "+" : ""}${(20 * Math.log10(gain)).toFixed(1)} dB`;
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? "rotate-90" : ""}`}
    >
      <path d="M7 5l6 5-6 5V5z" />
    </svg>
  );
}

/**
 * Everything under the Status buttons: on-air banner, level meter, warnings and encoder stats always visible; the
 * mic settings (device, volumes, voice processing, Test microphone) in a block that is collapsed by default and shows
 * a one-line summary of them while closed. Open/closed is remembered in this browser.
 */
export function LiveMicControls() {
  const timeFormat = useTimeFormat();
  const { devices, labelsAvailable } = useAudioInputDevices();
  const { phase, session, isLocal, isOwnSession, onAirElsewhere } = useOnAir();

  const error = useLiveMicStore((s) => s.error);
  const stats = useLiveMicStore((s) => s.stats);
  const weakConnection = useLiveMicStore((s) => s.weakConnection);
  const inputMuted = useLiveMicStore((s) => s.inputMuted);
  const captureSuspended = useLiveMicStore((s) => s.captureSuspended);
  const deviceId = useLiveMicStore((s) => s.deviceId);
  const micGain = useLiveMicStore((s) => s.micGain);
  const voiceProcessing = useLiveMicStore((s) => s.voiceProcessing);
  const musicVolume = useLiveMicStore((s) => s.musicVolume);
  const format = useLiveMicStore((s) => s.format);
  const { goLive, stopAny, startTest, stopTest, setDeviceId, setMicGain, setVoiceProcessing, setMusicVolume } =
    useLiveMicStore.getState();

  const broadcasting = isBroadcastingPhase(phase);
  const testing = phase === "testing";
  const micReady = useLiveMicStore((s) => s.micReady);
  const meterVisible = broadcasting || testing || micReady === "on";
  const deviceLocked = broadcasting || phase === "stopping";
  const canTest = phase === "idle" || phase === "error" || testing;
  const [settingsOpen, setSettingsOpen] = useState(loadMicSettingsOpen);
  const summary = summarizeMicSettings({ deviceId, devices, micGain, musicVolume, voiceProcessing });

  function toggleSettings(): void {
    const next = !settingsOpen;
    setSettingsOpen(next);
    saveMicSettingsOpen(next);
  }

  // An open mic (a running test, or the header monitor's "hear my mic") follows the new selection at once.
  function handleDeviceChange(next: string): void {
    setDeviceId(next || undefined);
  }

  return (
    <div className="mt-4 flex flex-col gap-3">
      {session && (
        <div className="flex flex-wrap items-center gap-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          <span className="min-w-0 flex-1">
            <strong>ON AIR</strong> by {isOwnSession ? "you" : session.userName} since{" "}
            {formatTimeOfDay(Date.parse(session.startedAt), timeFormat)}
            {session.state === "reconnecting" && " (reconnecting)"}
            {session.state === "ending" && " (ending)"}
          </span>
          {onAirElsewhere && (
            <span className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={() => void stopAny()}
                className="rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
              >
                Stop broadcast
              </button>
              <button
                type="button"
                onClick={() => void goLive({ takeOver: true })}
                className="rounded-md bg-red-700 px-3 py-1 text-xs font-semibold text-white hover:opacity-90"
              >
                Take over
              </button>
            </span>
          )}
        </div>
      )}

      {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

      <div className="flex items-center gap-3 text-sm text-slate-600">
        <span className="w-28 shrink-0 font-medium text-slate-500">Input level</span>
        <div className="min-w-0 flex-1">
          {meterVisible ? (
            <LevelMeter />
          ) : (
            <span className="text-xs text-slate-400">Click "Mic ready" or "Test microphone" to check your level.</span>
          )}
        </div>
      </div>

      <div className="rounded-md border border-slate-200">
        <button
          type="button"
          onClick={toggleSettings}
          aria-expanded={settingsOpen}
          aria-controls="live-mic-settings"
          title={settingsOpen ? "Hide mic settings" : `Mic settings: ${formatMicSettingsSummary(summary)}`}
          className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-slate-600 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400"
        >
          <ChevronIcon open={settingsOpen} />
          {settingsOpen ? (
            <span className="font-medium text-slate-500">Mic settings</span>
          ) : (
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <span className="sr-only">Mic settings: </span>
              <MicIcon className="h-4 w-4 text-slate-400" />
              <span className="min-w-0 truncate font-medium text-slate-700">{summary.device}</span>
              <span className="shrink-0 whitespace-nowrap tabular-nums text-slate-500">
                · {summary.mic} · {summary.music}
                <span className="hidden md:inline"> · {summary.voice}</span>
              </span>
            </span>
          )}
        </button>

        {settingsOpen && (
          <div id="live-mic-settings" className="flex flex-col gap-3 border-t border-slate-200 px-3 py-3">
            <label className="flex items-center gap-3 text-sm text-slate-600">
              <span className="w-32 shrink-0 whitespace-nowrap font-medium text-slate-500">Microphone</span>
              <select
                value={deviceId ?? ""}
                onChange={(e) => handleDeviceChange(e.target.value)}
                disabled={deviceLocked}
                className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-sm disabled:opacity-60"
              >
                <option value="">System default</option>
                {devices.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label}
                  </option>
                ))}
              </select>
            </label>
            {!labelsAvailable && devices.length > 0 && (
              <p className="-mt-2 pl-35 text-xs text-slate-400">Device names appear after the microphone has been used once.</p>
            )}

            <label className="flex items-center gap-3 text-sm text-slate-600">
              <span className="w-32 shrink-0 whitespace-nowrap font-medium text-slate-500">Mic volume</span>
              <input
                type="range"
                min={0}
                max={MIC_GAIN_MAX}
                step={0.05}
                value={micGain}
                onChange={(e) => setMicGain(Number(e.target.value))}
                className="min-w-0 flex-1"
              />
              <span className="w-28 shrink-0 whitespace-nowrap text-right tabular-nums text-slate-400">
                {Math.round(micGain * 100)}% ({formatGainDb(micGain)})
              </span>
            </label>

            <label className="flex items-center gap-3 text-sm text-slate-600">
              <span className="w-32 shrink-0 whitespace-nowrap font-medium text-slate-500">Voice processing</span>
              <input
                type="checkbox"
                checked={voiceProcessing}
                onChange={(e) => setVoiceProcessing(e.target.checked)}
                className="h-4 w-4"
              />
              <span className="text-xs text-slate-400">Cuts rumble below 80 Hz and evens out loud/quiet speech.</span>
            </label>

            <label className="flex items-center gap-3 text-sm text-slate-600">
              <span className="w-32 shrink-0 whitespace-nowrap font-medium text-slate-500">Music volume</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={musicVolume}
                onChange={(e) => setMusicVolume(Number(e.target.value))}
                className="min-w-0 flex-1"
              />
              <span className="w-28 shrink-0 whitespace-nowrap text-right tabular-nums text-slate-400">{Math.round(musicVolume * 100)}%</span>
            </label>
            <p className="-mt-2 text-xs text-slate-400">While the mic is on air, background music fades to this volume.</p>

            {canTest && (
              <div>
                <button
                  type="button"
                  onClick={() => (testing ? stopTest() : void startTest())}
                  className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
                >
                  {testing ? "Stop test" : "Test microphone"}
                </button>
                {testing && <span className="ml-3 text-xs text-slate-400">Not on air -- only the meter is live.</span>}
              </div>
            )}
          </div>
        )}
      </div>

      {inputMuted && (
        <div className="rounded-md bg-yellow-50 px-3 py-2 text-sm text-yellow-800">
          The microphone is muted by the browser or the system -- unmute it to be heard.
        </div>
      )}
      {captureSuspended && (
        <div className="rounded-md bg-yellow-50 px-3 py-2 text-sm text-yellow-800">
          Audio capture is paused by the browser. Keep this tab visible; trying to resume.
        </div>
      )}
      {weakConnection && (
        <div className="rounded-md bg-yellow-50 px-3 py-2 text-sm text-yellow-800">
          Weak connection: your audio isn't reaching the encoder steadily, so listeners may hear short gaps while it
          reconnects.
        </div>
      )}
      {broadcasting && (format || stats) && (
        <p className="text-xs tabular-nums text-slate-400">
          {format && (
            <>
              Sending {describeLiveMicFormat(format)} in {LIVE_MIC_TIMESLICE_MS} ms chunks -- your voice reaches the
              mix about 1 s later, plus the stream delay for listeners
            </>
          )}
          {format && stats && " · "}
          {stats && (
            <>
              Encoder buffer {Math.round(stats.bufferMs)} ms (hold {Math.round(stats.targetMs)} ms) · underruns{" "}
              {stats.underruns}
            </>
          )}
        </p>
      )}
    </div>
  );
}
