import {
  useLiveMicStore,
  isBroadcastingPhase,
  warmupCountdownSeconds,
  MIC_GAIN_MAX,
  type LiveMicPhase,
} from "../lib/liveMicStore";
import { useAudioInputDevices } from "../lib/useAudioInputDevices";
import { LIVE_MIC_MAX_SESSIONS, LIVE_MIC_TIMESLICE_MS, type LiveSessionInfo } from "@spectado/shared-types";
import { describeLiveMicFormat } from "../lib/liveMicBroadcast";
import { useTimeFormat } from "../lib/useTimeFormat";
import { formatTimeOfDay } from "../lib/format";
import { LevelMeter } from "./LevelMeter";
import { useState } from "react";
import { useAuthStore } from "../lib/authStore";
import { can, gateProps, liveSessionActionKey, useCan } from "../lib/permissions";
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

const NO_SESSIONS: LiveSessionInfo[] = [];

/**
 * Who is on air according to the encoder -- several presenters can be at once (v0.4.0) -- split into `mine` (this
 * tab's session, or any session of the logged-in user: another tab/device) and `others`. `capReached`: this tab
 * cannot go on air without replacing someone (LIVE_MIC_MAX_SESSIONS others are on air and none is the user's own --
 * your own is replaced automatically). `ending` sessions (draining their last audio) are listed but never count.
 * `session` is the first session on air (the old single-session view), kept for simple callers.
 */
export function useOnAir() {
  const phase = useLiveMicStore((s) => s.phase);
  const sessions = useLiveMicStore((s) => s.server?.sessions ?? NO_SESSIONS);
  const localSessionId = useLiveMicStore((s) => s.localSessionId);
  const lastLocalSessionId = useLiveMicStore((s) => s.lastLocalSessionId);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const isLocal = isBroadcastingPhase(phase) || phase === "stopping" || localSessionId !== null;
  const isMine = (s: Pick<LiveSessionInfo, "sessionId" | "userId">) =>
    s.sessionId === localSessionId || s.sessionId === lastLocalSessionId || (userId !== null && s.userId === userId);
  const mine = sessions.filter(isMine);
  const others = sessions.filter((s) => !isMine(s));
  const othersOnAir = others.filter((s) => s.state !== "ending");
  const capReached =
    !isLocal && !mine.some((s) => s.state !== "ending") && othersOnAir.length >= LIVE_MIC_MAX_SESSIONS;
  const session = sessions.find((s) => s.state !== "ending") ?? sessions[0] ?? null;
  /** The first session shown is (or was, while it drains) this user's own. */
  const isOwnSession = isLocal || (session !== null && isMine(session));
  /** Someone else is on air (not counting sessions that are only draining). */
  const onAirElsewhere = othersOnAir.length > 0;
  return { phase, sessions, mine, others, othersOnAir, isLocal, isMine, isOwnSession, onAirElsewhere, capReached, session };
}

/**
 * Whether this tab shows the mic itself (Mic ready / ON AIR buttons, level, settings, test). Normally that needs
 * live.broadcast, but a microphone this tab still holds -- Mic ready, a running test, its own broadcast -- keeps it
 * visible, so the user can always close the mic even if an admin removed the permission meanwhile (the
 * watchBroadcastPermission guard also releases Mic ready and a test on its own).
 */
export function useMicSectionVisible(): boolean {
  const canBroadcast = useCan("live.broadcast");
  const { phase, isLocal } = useOnAir();
  const micReady = useLiveMicStore((s) => s.micReady);
  return canBroadcast || isLocal || phase === "testing" || micReady !== "off";
}

/** The Mic ready + ON AIR pair next to the playback-mode button (see useMicSectionVisible). */
export function MicButtons() {
  if (!useMicSectionVisible()) return null;
  return (
    <>
      <MicReadyButton />
      <LiveMicButton />
    </>
  );
}

function buttonLabel(
  phase: LiveMicPhase,
  capReached: boolean,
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
      // Others on air do not block (several presenters); only a full mic does -- replacing someone is offered in
      // the on-air list (live.manageOthers).
      return capReached
        ? { text: "Mic full", red: false, disabled: true }
        : { text: "off air", red: false, disabled: false };
  }
}

/** The big ON AIR / off air toggle shown next to the playback-mode button. */
export function LiveMicButton() {
  const { phase, capReached } = useOnAir();
  const goLive = useLiveMicStore((s) => s.goLive);
  const stopLocal = useLiveMicStore((s) => s.stopLocal);
  const warmingUp = useLiveMicStore((s) => s.warmingUp);
  const warmupSeconds = useLiveMicStore((s) => (s.warmingUp ? warmupCountdownSeconds(s.warmupRemainingMs) : 0));
  const { text, red, disabled } = buttonLabel(phase, capReached, warmingUp ? Math.max(1, warmupSeconds) : 0);
  const local = isBroadcastingPhase(phase);
  // Without live.broadcast only "go on air" is blocked; a running local broadcast can always be stopped.
  const canBroadcast = useCan("live.broadcast") || local;

  return (
    <button
      type="button"
      {...gateProps(canBroadcast, "live.broadcast", {
        disabled,
        title:
          phase === "acquiring"
            ? "Click to cancel"
            : disabled && capReached
              ? `${LIVE_MIC_MAX_SESSIONS} presenters are on air -- the most at once`
              : undefined,
      })}
      onClick={() => void (local ? stopLocal() : goLive())}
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
  // Releasing an already-ready mic stays possible; only opening one needs live.broadcast.
  const canBroadcast = useCan("live.broadcast") || micReady !== "off";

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
      {...gateProps(canBroadcast, "live.broadcast", { disabled: onAir })}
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

/** A small red dot that lights up (pulsing) while that presenter is audibly talking (`live.levels`). */
function TalkingDot({ talking }: { talking: boolean }) {
  return (
    <span
      data-talking={talking || undefined}
      title={talking ? "Talking" : undefined}
      className={`mr-1.5 inline-block h-2 w-2 rounded-full align-middle ${talking ? "animate-pulse bg-red-600" : "bg-red-200"}`}
      aria-hidden="true"
    />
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
  const { phase, sessions, othersOnAir, isLocal, isMine, capReached } = useOnAir();

  const error = useLiveMicStore((s) => s.error);
  const talking = useLiveMicStore((s) => s.talking);
  const stats = useLiveMicStore((s) => s.stats);
  const weakConnection = useLiveMicStore((s) => s.weakConnection);
  const inputMuted = useLiveMicStore((s) => s.inputMuted);
  const captureSuspended = useLiveMicStore((s) => s.captureSuspended);
  const deviceId = useLiveMicStore((s) => s.deviceId);
  const micGain = useLiveMicStore((s) => s.micGain);
  const voiceProcessing = useLiveMicStore((s) => s.voiceProcessing);
  const musicVolume = useLiveMicStore((s) => s.musicVolume);
  const format = useLiveMicStore((s) => s.format);
  const localSessionId = useLiveMicStore((s) => s.localSessionId);
  const { goLive, stopSession, startTest, stopTest, setDeviceId, setMicGain, setVoiceProcessing, setMusicVolume } =
    useLiveMicStore.getState();

  const user = useAuthStore((s) => s.user);
  const micSectionVisible = useMicSectionVisible();

  const broadcasting = isBroadcastingPhase(phase);
  const testing = phase === "testing";
  const micReady = useLiveMicStore((s) => s.micReady);
  const meterVisible = broadcasting || testing || micReady === "on";
  const deviceLocked = broadcasting || phase === "stopping";
  const canTest = phase === "idle" || phase === "error" || testing;
  const [settingsOpen, setSettingsOpen] = useState(loadMicSettingsOpen);
  const summary = summarizeMicSettings({ deviceId, devices, micGain, musicVolume, voiceProcessing });
  // Echo and latency (brief §4.3): with others on air, a presenter on speakers re-airs everyone ~1 s later.
  const coPresenters = (broadcasting || micReady !== "off") && othersOnAir.length > 0;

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
      {sessions.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800" aria-label="On air">
          {sessions.map((session) => {
            const own = isMine(session);
            const thisTab = session.sessionId === localSessionId;
            // Stop: your own session (another tab) needs live.broadcast, anyone else's live.manageOthers; replacing
            // someone always also means going on air yourself (live.broadcast).
            const sessionKey = own ? "live.broadcast" : liveSessionActionKey(user, session);
            const canStopSession = can(user, sessionKey);
            const canReplace = can(user, [sessionKey, "live.broadcast"]);
            const ending = session.state === "ending";
            return (
              <li key={session.sessionId} className="flex flex-wrap items-center gap-3" data-session={session.sessionId}>
                <span className="min-w-0 flex-1">
                  <TalkingDot talking={!!talking[session.sessionId] && !ending} />
                  <strong>ON AIR</strong> by {own ? "you" : session.userName} since{" "}
                  {formatTimeOfDay(Date.parse(session.startedAt), timeFormat)}
                  {own && !thisTab && !ending && " (another tab)"}
                  {session.state === "reconnecting" && " (reconnecting)"}
                  {ending && " (ending)"}
                </span>
                {!ending && !thisTab && (
                  <span className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      {...gateProps(canStopSession, sessionKey)}
                      onClick={() => void stopSession(session.sessionId)}
                      className="rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Stop
                    </button>
                    {capReached && !own && (
                      <button
                        type="button"
                        {...gateProps(canReplace, [sessionKey, "live.broadcast"])}
                        onClick={() => void goLive({ replaceSessionId: session.sessionId })}
                        className="rounded-md bg-red-700 px-3 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Replace
                      </button>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {coPresenters && (
        <div role="note" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Several presenters on air: wear headphones and don't play the stream on speakers (it would re-air everyone ~1 s
          later). You hear each other only through the delayed stream, so take turns.
        </div>
      )}

      {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

      {/* The mic itself (level, settings, test) is a whole section a user without live.broadcast can't use --
          unless this tab still holds the microphone, which must stay closable (see useMicSectionVisible). */}
      {micSectionVisible && (
      <>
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

      </>
      )}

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
