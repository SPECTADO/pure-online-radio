/**
 * Module-level owner of everything live-mic in the control panel: the local capture/broadcast lifecycle and the
 * encoder's session state as every tab sees it. It lives outside React so route changes never end or orphan a
 * broadcast; components only render from it (see DashboardPage's LiveMicControls and NavSidebar's on-air strip).
 *
 * Two independent pieces of state:
 *  - `server`: what the encoder says (who is on air, since when, music volume). Loaded from GET /live-mic/state and
 *    kept current by the NATS `live.state` subject and the heartbeat's embedded snapshot.
 *  - the local phase: whether *this tab* is capturing/broadcasting. Local phases are
 *    idle -> acquiring (mic + audio graph) -> connecting (session + websocket handshake) -> live <-> reconnecting
 *    -> stopping -> idle, plus `testing` (mic opening/open, meter only, no session -- never a broadcasting phase)
 *    and `error`.
 *
 * Go-live order: microphone and audio graph first (permission/device errors surface before any server state exists),
 * then POST /live-mic/session, then the websocket hello/ready. Every await in that chain is followed by a
 * cancellation check, so a stop issued mid-start can never leave a capture, socket or server session behind.
 */
import { create } from "zustand";
import {
  HEARTBEAT_STALE_MS,
  HeartbeatStatusSchema,
  LIVE_MIC_DEFAULT_MUSIC_VOLUME,
  LIVE_MIC_ENDING_REASONS,
  LIVE_MIC_LEVEL_FLOOR_DB,
  LIVE_MIC_WEAK_CONNECTION_CLEAR_MS,
  LiveMicConflictSchema,
  LiveStateStatusSchema,
  NATS_SUBJECTS,
  type LiveMicSessionDTO,
  type LiveMicStateDTO,
  type LiveMicStatsMessage,
} from "@spectado/shared-types";
import { ApiError, apiClient, apiUrl } from "./apiClient";
import { natsClient } from "./natsClient";
import { notifyAudioPermissionGranted } from "./useAudioInputDevices";
import {
  LiveMicLink,
  MIC_GAIN_MAX,
  MicCapture,
  describeCaptureError,
  liveMicSocketUrl,
  liveMicUnsupportedReason,
} from "./liveMicBroadcast";

export type LiveMicPhase =
  | "idle"
  | "testing"
  | "acquiring"
  | "connecting"
  | "live"
  | "reconnecting"
  | "stopping"
  | "error";

/** Phases in which this tab holds (or is acquiring) the encoder's mic slot. */
const BROADCASTING_PHASES: ReadonlySet<LiveMicPhase> = new Set(["acquiring", "connecting", "live", "reconnecting"]);

export function isBroadcastingPhase(phase: LiveMicPhase): boolean {
  return BROADCASTING_PHASES.has(phase);
}

interface LiveMicStoreState {
  phase: LiveMicPhase;
  /** Message of the last failure; cleared by the next action. */
  error: string | null;
  /** Encoder state as of the latest GET/NATS update; null until first loaded. */
  server: LiveMicStateDTO | null;
  /** Session this tab is broadcasting, if any. */
  localSessionId: string | null;
  /** The last session this tab broadcast (kept after it ends, so its `ending` phase still reads "you"). */
  lastLocalSessionId: string | null;
  /** Latest encoder-reported stats for the local session. */
  stats: LiveMicStatsMessage | null;
  /** Local input peak in dBFS (floored), updated ~15x per second while capturing. */
  levelDb: number;
  /** True for ~1.5 s after the input clipped. */
  clipping: boolean;
  /** The uplink recently failed to keep up: frames dropped client-side, or the encoder ran out of our audio. */
  weakConnection: boolean;
  /** The browser/OS muted the input track. */
  inputMuted: boolean;
  /** The AudioContext is not running (tab suspended/interrupted) so no audio is being captured. */
  captureSuspended: boolean;
  /** Persisted preferences. */
  deviceId: string | undefined;
  /** Linear mic gain, 0..MIC_GAIN_MAX. */
  micGain: number;
  voiceProcessing: boolean;
  /** Music level while the mic is on air (0..1); follows the server until the user moves the slider. */
  musicVolume: number;

  init: () => () => void;
  startTest: () => Promise<void>;
  stopTest: () => void;
  goLive: (options?: { takeOver?: boolean }) => Promise<void>;
  /** Ends this tab's own broadcast gracefully. */
  stopLocal: () => Promise<void>;
  /** Ends whatever broadcast is on air: the local one, or another tab's/user's via POST /live-mic/stop. */
  stopAny: () => Promise<void>;
  setDeviceId: (deviceId: string | undefined) => void;
  setMicGain: (gain: number) => void;
  setVoiceProcessing: (enabled: boolean) => void;
  setMusicVolume: (volume: number) => void;
}

export { MIC_GAIN_MAX };

const STORAGE_KEYS = {
  deviceId: "spectado.liveMic.deviceId",
  micGain: "spectado.liveMic.micGain",
  voiceProcessing: "spectado.liveMic.voiceProcessing",
} as const;

const MUSIC_VOLUME_DEBOUNCE_MS = 300;
const MUSIC_VOLUME_ERROR = "Couldn't update the music volume.";
const LEVEL_COMMIT_INTERVAL_MS = 66;
const CLIP_HOLD_MS = 1500;
/** Pause between closing the capture graph and sending `bye`, so frames already in flight from the worklet are sent. */
const LAST_FRAME_FLUSH_MS = 60;

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | undefined): void {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Preferences just won't persist (private mode / storage disabled).
  }
}

function loadMicGain(): number {
  const stored = readStorage(STORAGE_KEYS.micGain);
  const raw = stored === null || stored === "" ? NaN : Number(stored);
  return Number.isFinite(raw) && raw >= 0 && raw <= MIC_GAIN_MAX ? raw : 1;
}

function peakToDb(peak: number): number {
  return peak <= 0 ? LIVE_MIC_LEVEL_FLOOR_DB : Math.max(LIVE_MIC_LEVEL_FLOOR_DB, 20 * Math.log10(peak));
}

// --- module state (not reactive) ---------------------------------------------------------------------------------

let capture: MicCapture | null = null;
let link: LiveMicLink | null = null;
/** Bumped by every start/stop; an async start that finds it changed has been cancelled. */
let runId = 0;
/** The most recent `ending.reason` the encoder sent for the local session. */
let endingReason: string | null = null;

let meterPeak = 0;
let meterLastCommit = 0;
let clipTimer: ReturnType<typeof setTimeout> | null = null;
let weakTimer: ReturnType<typeof setTimeout> | null = null;
let musicTimer: ReturnType<typeof setTimeout> | null = null;

/** Incremented when a NATS snapshot arrives; lets a slower GET response know it is already stale. */
let serverRevision = 0;
/** When `server` was last confirmed (NATS snapshot or GET). The encoder heartbeats every few seconds. */
let serverUpdatedAt = 0;
/** How often to check whether the encoder's state has gone quiet (see init()). */
const SERVER_STALE_CHECK_MS = 5_000;

export const useLiveMicStore = create<LiveMicStoreState>((set, get) => {
  // --- meter ---

  function resetMeter(): void {
    meterPeak = 0;
    if (clipTimer) clearTimeout(clipTimer);
    if (weakTimer) clearTimeout(weakTimer);
    clipTimer = weakTimer = null;
    set({ levelDb: LIVE_MIC_LEVEL_FLOOR_DB, clipping: false, weakConnection: false, inputMuted: false, captureSuspended: false });
  }

  function handleFrame(pcm: ArrayBuffer, peak: number): void {
    link?.pushFrame(new Int16Array(pcm));

    if (peak > meterPeak) meterPeak = peak;
    const now = performance.now();
    if (now - meterLastCommit < LEVEL_COMMIT_INTERVAL_MS) return;
    meterLastCommit = now;
    const clipped = meterPeak >= 0.999;
    set({ levelDb: peakToDb(meterPeak) });
    meterPeak = 0;
    if (clipped) {
      set({ clipping: true });
      if (clipTimer) clearTimeout(clipTimer);
      clipTimer = setTimeout(() => set({ clipping: false }), CLIP_HOLD_MS);
    }
  }

  function markWeakConnection(): void {
    if (!get().weakConnection) set({ weakConnection: true });
    if (weakTimer) clearTimeout(weakTimer);
    weakTimer = setTimeout(() => set({ weakConnection: false }), LIVE_MIC_WEAK_CONNECTION_CLEAR_MS);
  }

  // --- capture ---

  async function openCapture(): Promise<MicCapture> {
    const { deviceId, voiceProcessing, micGain } = get();
    const opened = await MicCapture.open({
      deviceId,
      voiceProcessing,
      gain: micGain,
      onFrame: handleFrame,
      onTrackEnded: () => handleCaptureLost("The microphone stopped delivering audio (disconnected?)."),
      onMuteChange: (muted) => set({ inputMuted: muted }),
      // MicCapture itself keeps trying to resume a suspended/interrupted context; this only drives the warning.
      onContextStateChange: (state) => set({ captureSuspended: state !== "running" }),
    });
    notifyAudioPermissionGranted();
    if (opened.deviceFellBack) {
      writeStorage(STORAGE_KEYS.deviceId, undefined);
      set({ deviceId: undefined });
    }
    return opened;
  }

  function releaseCapture(): void {
    capture?.close();
    capture = null;
  }

  /** The input vanished underneath an active capture/broadcast: end it and say why. */
  function handleCaptureLost(message: string): void {
    const phase = get().phase;
    if (phase === "testing") {
      releaseCapture();
      resetMeter();
      set({ phase: "error", error: message });
    } else if (isBroadcastingPhase(phase)) {
      void endLocalBroadcast({ error: message, notifyServer: true });
    }
  }

  // --- server state ---

  function applyServerState(next: LiveMicStateDTO): void {
    serverUpdatedAt = Date.now();
    const prev = get().server;
    if (prev && JSON.stringify(prev) === JSON.stringify(next)) return;
    set({ server: next });
    // The slider follows the server unless the user is mid-drag (a debounced write is pending).
    if (!musicTimer && (prev === null || prev.musicVolume !== next.musicVolume)) {
      set({ musicVolume: next.musicVolume });
    }
  }

  async function refreshServerState(): Promise<void> {
    const revision = serverRevision;
    try {
      const state = await apiClient.get<LiveMicStateDTO>("/live-mic/state");
      if (revision === serverRevision) applyServerState(state);
    } catch {
      // Left as-is; the next NATS update or reconnect refresh fixes it.
    }
  }

  // --- local teardown ---

  /**
   * Ends the local broadcast without any graceful handshake (capture lost, link gave up, encoder ended it).
   * `notifyServer` also asks the api to stop the session, for cases where the encoder doesn't know we're gone.
   */
  async function endLocalBroadcast(options: {
    error: string | null;
    notifyServer: boolean;
    /** Also drop this session from the mirrored server state (it is known to be ending; see onTerminal). */
    forgetServerSession?: boolean;
  }): Promise<void> {
    const sessionId = get().localSessionId;
    runId++;
    releaseCapture();
    link?.close();
    link = null;
    resetMeter();
    set({ phase: options.error ? "error" : "idle", error: options.error, localSessionId: null, stats: null });
    const server = get().server;
    if (options.forgetServerSession && sessionId && server?.session?.sessionId === sessionId) {
      set({ server: { ...server, session: null } });
    }
    if (options.notifyServer && sessionId) await stopSessionQuietly(sessionId);
    if (options.forgetServerSession) void refreshServerState();
  }

  async function stopSessionQuietly(sessionId: string): Promise<void> {
    try {
      await apiClient.post(`/live-mic/session/${sessionId}/stop`);
    } catch {
      // 404/409: the session already ended (or was replaced); that is the outcome we wanted.
    }
  }

  function describeTerminal(code: number | null): { message: string | null; notifyServer: boolean } {
    if (code === null) {
      return { message: "Lost the connection to the encoder; the broadcast was ended.", notifyServer: true };
    }
    if (code === 4001) {
      // Normally the encoder restarted and no longer knows this session (or its token).
      return {
        message: "The encoder no longer accepts this broadcast (it may have restarted). Go on air again.",
        notifyServer: true,
      };
    }
    if (code === 4009) {
      return { message: "The live-mic connection was replaced by a newer one.", notifyServer: false };
    }
    switch (endingReason) {
      case LIVE_MIC_ENDING_REASONS.takenOver:
        return { message: "Your broadcast was taken over by another user.", notifyServer: false };
      case LIVE_MIC_ENDING_REASONS.expired:
        return { message: "The broadcast reached its maximum length and was ended.", notifyServer: false };
      case LIVE_MIC_ENDING_REASONS.connectTimeout:
      case LIVE_MIC_ENDING_REASONS.reconnectTimeout:
        return { message: `The broadcast was ended by the encoder (${endingReason}).`, notifyServer: false };
      case LIVE_MIC_ENDING_REASONS.stopped:
        return { message: "The broadcast was stopped by someone else.", notifyServer: false };
      default:
        return { message: "The broadcast was ended by the encoder.", notifyServer: false };
    }
  }

  // --- actions ---

  async function startTest(): Promise<void> {
    const phase = get().phase;
    if (phase !== "idle" && phase !== "error") return;
    const run = ++runId;
    // `testing` from the start (not `acquiring`): a test never counts as being on air, even while the mic opens.
    set({ phase: "testing", error: null });
    try {
      const unsupported = liveMicUnsupportedReason();
      if (unsupported) throw new Error(unsupported);
      const opened = await openCapture();
      if (run !== runId) {
        opened.close();
        return;
      }
      capture = opened;
    } catch (err) {
      if (run !== runId) return;
      set({ phase: "error", error: describeCaptureError(err) });
    }
  }

  function stopTest(): void {
    if (get().phase !== "testing") return;
    runId++; // cancels a test whose mic is still opening
    releaseCapture();
    resetMeter();
    set({ phase: "idle" });
  }

  async function goLive(options?: { takeOver?: boolean }): Promise<void> {
    const phase = get().phase;
    if (phase !== "idle" && phase !== "error" && phase !== "testing") return;
    const run = ++runId;
    const cancelled = () => run !== runId;
    let session: LiveMicSessionDTO | null = null;
    endingReason = null;
    set({ phase: "acquiring", error: null, stats: null, localSessionId: null });

    try {
      const unsupported = liveMicUnsupportedReason();
      if (unsupported) throw new Error(unsupported);

      // Reuse the capture of a running mic test; otherwise open the mic now (before any server state exists).
      if (!capture) {
        const opened = await openCapture();
        if (cancelled()) {
          opened.close();
          return;
        }
        capture = opened;
      }
      const sampleRate = Math.round(capture.sampleRate);

      set({ phase: "connecting" });
      session = await apiClient.post<LiveMicSessionDTO>(
        "/live-mic/session",
        options?.takeOver ? { takeOver: true } : {},
      );
      if (cancelled()) {
        await stopSessionQuietly(session.sessionId);
        return;
      }

      set({ localSessionId: session.sessionId, lastLocalSessionId: session.sessionId });
      const newLink = new LiveMicLink({
        url: liveMicSocketUrl(session.wsPath),
        token: session.token,
        sampleRate,
        onReady: () => {
          if (link === newLink && isBroadcastingPhase(get().phase)) set({ phase: "live" });
        },
        onReconnecting: () => {
          if (link === newLink && get().phase === "live") set({ phase: "reconnecting" });
        },
        onStats: (stats) => {
          if (link !== newLink) return;
          // Chrome keeps bufferedAmount ~0 even while TCP is stalled, so client-side drops rarely flag a weak
          // uplink; the encoder running out of our audio (a new underrun) is the reliable signal.
          const prev = get().stats;
          if (prev && stats.underruns > prev.underruns) markWeakConnection();
          set({ stats });
        },
        onEnding: (message) => {
          if (link === newLink) endingReason = message.reason;
        },
        onBackpressure: markWeakConnection,
        onTerminal: (code) => {
          if (link !== newLink) return;
          const { message, notifyServer } = describeTerminal(code);
          // Gave up after the reconnect grace: the encoder's own grace (the same length) has ended or is ending
          // the session, but while offline this tab hears no update -- don't keep showing it as on air.
          void endLocalBroadcast({ error: message, notifyServer, forgetServerSession: code === null });
        },
      });
      link = newLink;
      newLink.connect();
    } catch (err) {
      if (cancelled()) {
        if (session) await stopSessionQuietly(session.sessionId);
        return;
      }
      releaseCapture();
      link?.close();
      link = null;
      resetMeter();
      set({ phase: "error", error: describeStartError(err), localSessionId: null });
      // A 409 means our picture of who is on air was stale: fetch it so the banner offers Stop/Take over now.
      if (err instanceof ApiError && err.status === 409) void refreshServerState();
      if (session) await stopSessionQuietly(session.sessionId);
    }
  }

  function describeStartError(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.status === 409) {
        const conflict = LiveMicConflictSchema.safeParse(err.body);
        if (conflict.success) {
          const { userName, startedAt } = conflict.data.active;
          return `${userName} has been on air since ${new Date(startedAt).toLocaleTimeString()}. Use "Take over" to replace them.`;
        }
        return "Someone else is already on air. Use \"Take over\" to replace them.";
      }
      if (err.status === 503) {
        // 503 is either a timeout (encoder unreachable) or the encoder's own refusal, whose text is worth showing.
        return /refused/.test(err.message)
          ? err.message
          : "The encoder didn't start the live session in time. Check that it is running and try again.";
      }
      return err.message;
    }
    return describeCaptureError(err);
  }

  async function stopLocal(): Promise<void> {
    const state = get();
    if (state.phase === "testing") return stopTest();
    if (!isBroadcastingPhase(state.phase)) return;

    const sessionId = state.localSessionId;
    const activeLink = link;
    runId++; // cancels a start that is still awaiting the mic or the session POST
    set({ phase: "stopping", error: null });

    // Keep capturing a moment longer so the words spoken up to the click (and the frame the worklet is filling)
    // reach the socket, then release the mic and say goodbye after the last frame.
    let closedCleanly = false;
    if (activeLink?.isReady) {
      await new Promise((resolve) => setTimeout(resolve, LAST_FRAME_FLUSH_MS));
      releaseCapture();
      closedCleanly = await activeLink.bye();
    }
    releaseCapture();
    activeLink?.close();
    if (link === activeLink) link = null;

    // A clean close after `bye` means the encoder is already draining the session; otherwise ask the api to end it.
    if (sessionId && !closedCleanly) await stopSessionQuietly(sessionId);

    resetMeter();
    set({ phase: "idle", localSessionId: null, stats: null });
    void refreshServerState();
  }

  async function stopAny(): Promise<void> {
    const state = get();
    if (state.localSessionId || isBroadcastingPhase(state.phase)) return stopLocal();
    set({ error: null });
    try {
      await apiClient.post("/live-mic/stop");
    } catch (err) {
      // 404: nothing is on air any more -- that is the outcome the manager wanted.
      if (!(err instanceof ApiError && err.status === 404)) {
        set({ error: err instanceof Error ? err.message : "Couldn't stop the broadcast." });
      }
    }
    void refreshServerState();
  }

  return {
    phase: "idle",
    error: null,
    server: null,
    localSessionId: null,
    lastLocalSessionId: null,
    stats: null,
    levelDb: LIVE_MIC_LEVEL_FLOOR_DB,
    clipping: false,
    weakConnection: false,
    inputMuted: false,
    captureSuspended: false,
    deviceId: readStorage(STORAGE_KEYS.deviceId) || undefined,
    micGain: loadMicGain(),
    voiceProcessing: readStorage(STORAGE_KEYS.voiceProcessing) !== "false",
    musicVolume: LIVE_MIC_DEFAULT_MUSIC_VOLUME,

    init: () => {
      void refreshServerState();

      const unsubState = natsClient.onMessage(NATS_SUBJECTS.encoderStatus.liveState, (data) => {
        const parsed = LiveStateStatusSchema.safeParse(data);
        if (!parsed.success) return;
        serverRevision++;
        applyServerState({ session: parsed.data.session, musicVolume: parsed.data.musicVolume });
      });
      const unsubHeartbeat = natsClient.onMessage(NATS_SUBJECTS.encoderStatus.heartbeat, (data) => {
        const parsed = HeartbeatStatusSchema.safeParse(data);
        if (!parsed.success) return;
        serverRevision++;
        applyServerState(parsed.data.live);
      });
      // After a NATS outage we may have missed changes.
      const unsubStatus = natsClient.onStatusChange((status) => {
        if (status === "connected") void refreshServerState();
      });

      const onBeforeUnload = (event: BeforeUnloadEvent) => {
        if (!isBroadcastingPhase(get().phase)) return;
        event.preventDefault();
        event.returnValue = "";
      };
      // The page is going away (or into the back/forward cache): end the broadcast now, synchronously. If the
      // `bye` could not be sent on a ready socket, a keepalive request still reaches the api after unload.
      const onPageHide = () => {
        const { phase, localSessionId } = get();
        if (phase === "testing") {
          stopTest();
          return;
        }
        if (!isBroadcastingPhase(phase)) return;
        const byeSent = link?.byeNow() ?? false;
        if (!byeSent && localSessionId) {
          void fetch(apiUrl(`/live-mic/session/${localSessionId}/stop`), {
            method: "POST",
            credentials: "include",
            keepalive: true,
          }).catch(() => {});
        }
        void endLocalBroadcast({ error: "The broadcast ended because the page was closed.", notifyServer: false });
      };
      const onPageShow = (event: PageTransitionEvent) => {
        if (event.persisted) void refreshServerState();
      };
      // No snapshot for a while while someone is shown on air: the encoder (or this tab's NATS link) may be gone.
      // Ask the api, which reports no session once the encoder has been silent for HEARTBEAT_STALE_MS, so the
      // "ON AIR" banner can't stick forever after an encoder crash.
      const staleTimer = setInterval(() => {
        if (get().server?.session && Date.now() - serverUpdatedAt > HEARTBEAT_STALE_MS) void refreshServerState();
      }, SERVER_STALE_CHECK_MS);
      window.addEventListener("beforeunload", onBeforeUnload);
      window.addEventListener("pagehide", onPageHide);
      window.addEventListener("pageshow", onPageShow);

      return () => {
        unsubState();
        unsubHeartbeat();
        unsubStatus();
        clearInterval(staleTimer);
        window.removeEventListener("beforeunload", onBeforeUnload);
        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("pageshow", onPageShow);
        // The shell unmounts on logout: don't leave a microphone or a session behind.
        if (get().phase === "testing") stopTest();
        else if (isBroadcastingPhase(get().phase)) void stopLocal();
      };
    },

    startTest,
    stopTest,
    goLive,
    stopLocal,
    stopAny,

    setDeviceId: (deviceId) => {
      writeStorage(STORAGE_KEYS.deviceId, deviceId);
      set({ deviceId });
    },
    setMicGain: (gain) => {
      writeStorage(STORAGE_KEYS.micGain, String(gain));
      capture?.setGain(gain);
      set({ micGain: gain });
    },
    setVoiceProcessing: (enabled) => {
      writeStorage(STORAGE_KEYS.voiceProcessing, String(enabled));
      capture?.setVoiceProcessing(enabled);
      set({ voiceProcessing: enabled });
    },
    setMusicVolume: (volume) => {
      set({ musicVolume: volume });
      if (musicTimer) clearTimeout(musicTimer);
      musicTimer = setTimeout(() => {
        musicTimer = null;
        apiClient.post("/live-mic/music-volume", { volume }).then(
          () => set((state) => (state.error === MUSIC_VOLUME_ERROR ? { error: null } : state)),
          () => set({ error: MUSIC_VOLUME_ERROR }),
        );
      }, MUSIC_VOLUME_DEBOUNCE_MS);
    },
  };
});
