/**
 * Module-level owner of everything live-mic in the control panel: the local capture/broadcast lifecycle and the
 * encoder's session state as every tab sees it. It lives outside React so route changes never end or orphan a
 * broadcast; components only render from it (see DashboardPage's LiveMicControls and NavSidebar's on-air strip).
 *
 * Two independent pieces of state:
 *  - `server`: what the encoder says (every presenter on air -- several can be at once, v0.4.0 -- since when, music
 *    volume). Loaded from GET /live-mic/state and kept current by the NATS `live.state` subject and the heartbeat's
 *    embedded snapshot; `talking` (who is audibly talking) comes from the separate `live.levels` subject.
 *  - the local phase: whether *this tab* is capturing/broadcasting. Local phases are
 *    idle -> acquiring (mic + audio graph) -> connecting (session + websocket handshake) -> live <-> reconnecting
 *    -> stopping -> idle, plus `testing` (mic opening/open, meter only, no session -- never a broadcasting phase)
 *    and `error`.
 *
 * Go-live order: microphone and audio graph first (permission/device errors surface before any server state exists),
 * then -- in Safari, for a capture opened less than WEBKIT_CAPTURE_WARMUP_MS ago -- the capture's warm-up (its first
 * seconds are far too quiet; `warmingUp`), then POST /live-mic/session, then the websocket hello/ready (the link
 * starts its MediaRecorder only after `ready`).
 * Every await in that chain is followed by a cancellation check, so a stop issued mid-start can never leave a
 * capture hold, socket or server session behind.
 *
 * The microphone itself belongs to the shared BroadcastAudioEngine (audio/broadcastAudioEngine.ts). This store holds
 * it under the MIC_HOLDER name while testing or broadcasting; the header monitor may hold the same capture at the
 * same time, so releasing ours never closes a microphone the monitor still uses (and vice versa).
 *
 * "Mic ready" (`micReady`, ADR-0011 amendment): a second hold, READY_HOLDER, that keeps the capture open and warm
 * without going on air, so ON AIR is instant (Safari's warm-up is already over). The presenter takes it with the
 * Mic ready button; going OFF AIR (or cancelling a start whose mic was already open) takes it too, so the next ON
 * AIR is instant as well. It is released only by the presenter (Release), by leaving the page, by logging out or
 * when the microphone is lost -- there is no inactivity timeout. `warmupRemainingMs` counts down the warm-up of the
 * capture we hold (ON AIR's "Mic in 3…" and the Mic ready button's "ready in 3 s").
 */
import { create } from "zustand";
import {
  HEARTBEAT_STALE_MS,
  HeartbeatStatusSchema,
  LIVE_MIC_DEFAULT_MUSIC_VOLUME,
  LIVE_MIC_ENDING_REASONS,
  LIVE_MIC_LEVEL_FLOOR_DB,
  LIVE_MIC_WEAK_CONNECTION_CLEAR_MS,
  LiveLevelsStatusSchema,
  LiveMicConflictSchema,
  LiveMicStateSchema,
  LiveStateStatusSchema,
  NATS_SUBJECTS,
  type LiveMicConflictDTO,
  type LiveMicFormat,
  type LiveMicSessionDTO,
  type LiveSessionInfo,
  type LiveMicStateDTO,
  type LiveMicStatsMessage,
  type PresenceMicReady,
} from "@spectado/shared-types";
import { ApiError, apiClient, apiUrl } from "./apiClient";
import { natsClient } from "./natsClient";
import { reportMicReady } from "./presenceStore";
import { notifyAudioPermissionGranted } from "./useAudioInputDevices";
import { getBroadcastEngine, type BroadcastAudioEngine } from "./audio/broadcastAudioEngine";
import { waitForCaptureWarmup } from "./audio/captureConstraints";
import {
  MIC_GAIN_MAX,
  loadMicPreferences,
  saveMicDeviceId,
  saveMicGain,
  saveVoiceProcessing,
} from "./audio/micPreferences";
import {
  LiveMicLink,
  describeCaptureError,
  liveMicSocketUrl,
  liveMicUnsupportedReason,
  pickLiveMicFormat,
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

/** "Mic ready" hold: off, opening (permission prompt / device), or on (open; warm once warmupRemainingMs is 0). */
export type MicReadyState = "off" | "opening" | "on";

/** Phases in which this tab holds (or is acquiring) the encoder's mic slot. */
const BROADCASTING_PHASES: ReadonlySet<LiveMicPhase> = new Set(["acquiring", "connecting", "live", "reconnecting"]);

export function isBroadcastingPhase(phase: LiveMicPhase): boolean {
  return BROADCASTING_PHASES.has(phase);
}

/** Whole seconds shown for a warm-up countdown ("Mic in 3…"): rounded up, so it never reads 0 while still warming. */
export function warmupCountdownSeconds(remainingMs: number): number {
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

interface LiveMicStoreState {
  phase: LiveMicPhase;
  /** Message of the last failure; cleared by the next action. */
  error: string | null;
  /** Encoder state as of the latest GET/NATS update (`sessions`: every presenter, oldest first); null until loaded. */
  server: LiveMicServerState | null;
  /** sessionId -> currently talking (from `live.levels`; display only). */
  talking: Record<string, boolean>;
  /** The last 409 of a go-live (cap reached): who is on air, so the controls can offer to replace one. */
  conflict: LiveMicConflictDTO | null;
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
  /** The uplink recently failed to keep up: a backpressure reconnect, or the encoder ran out of our audio. */
  weakConnection: boolean;
  /** The browser/OS muted the input track. */
  inputMuted: boolean;
  /** The AudioContext is not running (tab suspended/interrupted) so no audio is being captured. */
  captureSuspended: boolean;
  /** Going live waits for a fresh capture's warm-up (Safari; see waitForCaptureWarmup). */
  warmingUp: boolean;
  /** "Mic ready": the READY_HOLDER hold keeps the capture open (and warm) without going on air. */
  micReady: MicReadyState;
  /** How long until the capture this tab holds is past the browser's warm-up (0 when warm, or no capture). */
  warmupRemainingMs: number;
  /** Container/codec the local broadcast records (set while connecting/broadcasting). */
  format: LiveMicFormat | null;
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
  /**
   * Goes on air. Your own session in another tab is replaced by the encoder on its own (one session per user);
   * `replaceSessionId` ends someone else's session to make room when the cap is reached (needs live.manageOthers).
   */
  goLive: (options?: { replaceSessionId?: string }) => Promise<void>;
  /** Ends this tab's own broadcast gracefully. */
  stopLocal: () => Promise<void>;
  /**
   * "Stop mine" (brief amendment 6): this tab's broadcast if any, otherwise every session of `userId` on air (your
   * other tabs/devices). Needs only live.broadcast.
   */
  stopMine: (userId: string | null | undefined) => Promise<void>;
  /** "Stop others": ends one specific session (someone else's needs live.manageOthers; the api checks). */
  stopSession: (sessionId: string) => Promise<void>;
  /** Opens the microphone and keeps it warm without going on air ("Mic ready"). */
  startMicReady: () => Promise<void>;
  /** Drops the Mic ready hold; the microphone closes unless a test, broadcast or the monitor still holds it. */
  releaseMicReady: () => void;
  setDeviceId: (deviceId: string | undefined) => void;
  setMicGain: (gain: number) => void;
  setVoiceProcessing: (enabled: boolean) => void;
  setMusicVolume: (volume: number) => void;
}

export { MIC_GAIN_MAX };

/** The message for a go-live 409 (cap reached, or the session to replace is gone). */
export function describeConflict(body: unknown): string {
  const conflict = LiveMicConflictSchema.safeParse(body);
  if (!conflict.success) return "The live mic is busy. Try again in a moment.";
  const c = conflict.data;
  if (c.reason === "replaceGone") return "That presenter is no longer on air. Try ON AIR again.";
  const names = (c.sessions ?? (c.active ? [c.active] : [])).map((s) => s.userName);
  const max = c.max ?? names.length;
  return names.length > 0
    ? `The live mic is full: ${names.join(", ")} ${names.length === 1 ? "is" : "are"} on air (at most ${max} presenters at once). Someone has to stop first${max > 0 ? ", or replace one of them" : ""}.`
    : "The live mic is full. Someone has to stop first.";
}

/** What the store keeps of the encoder state: the sessions and the music volume (no deprecated `session`). */
export interface LiveMicServerState {
  sessions: LiveSessionInfo[];
  musicVolume: number;
}

/** Normalizes a GET /live-mic/state body, a `live.state` or a heartbeat's `live` into LiveMicServerState. */
export function toServerState(state: Pick<LiveMicStateDTO, "sessions" | "musicVolume">): LiveMicServerState {
  return { sessions: state.sessions, musicVolume: state.musicVolume };
}

/** Name of this store's hold on the shared engine's capture (see BroadcastAudioEngine.acquireInput). */
export const MIC_HOLDER = "live-mic";
/** Name of the "Mic ready" hold: keeps the capture open and warm between broadcasts (see startMicReady). */
export const READY_HOLDER = "mic-ready";
/** How often the warm-up countdown (`warmupRemainingMs`) updates. */
export const WARMUP_TICK_MS = 250;

const MUSIC_VOLUME_DEBOUNCE_MS = 300;
const MUSIC_VOLUME_ERROR = "Couldn't update the music volume.";
const CLIP_HOLD_MS = 1500;
const AUDIO_SUSPENDED_ERROR =
  "The browser has paused audio for this page, so nothing would be sent. Click anywhere on the page and go on air again.";

function peakToDb(peak: number): number {
  return peak <= 0 ? LIVE_MIC_LEVEL_FLOOR_DB : Math.max(LIVE_MIC_LEVEL_FLOOR_DB, 20 * Math.log10(peak));
}

// --- module state (not reactive) ---------------------------------------------------------------------------------

let link: LiveMicLink | null = null;
/** The engine's events are wired to this store once, on first use. */
let engineWired = false;
/** Bumped by every start/stop; an async start that finds it changed has been cancelled. */
let runId = 0;
/** The most recent `ending.reason` the encoder sent for the local session. */
let endingReason: string | null = null;

let clipTimer: ReturnType<typeof setTimeout> | null = null;
let weakTimer: ReturnType<typeof setTimeout> | null = null;
let musicTimer: ReturnType<typeof setTimeout> | null = null;
let warmupTimer: ReturnType<typeof setInterval> | null = null;
/** Bumped by every Mic ready start/release; an opening that finds it changed was released meanwhile. */
let readyRun = 0;

/** Incremented when a NATS snapshot arrives; lets a slower GET response know it is already stale. */
let serverRevision = 0;
/** When `server` was last confirmed (NATS snapshot or GET). The encoder heartbeats every few seconds. */
let serverUpdatedAt = 0;
/** How often to check whether the encoder's state has gone quiet (see init()). */
const SERVER_STALE_CHECK_MS = 5_000;

export const useLiveMicStore = create<LiveMicStoreState>((set, get) => {
  // --- meter ---

  function resetMeter(): void {
    if (clipTimer) clearTimeout(clipTimer);
    if (weakTimer) clearTimeout(weakTimer);
    clipTimer = weakTimer = null;
    set({
      levelDb: LIVE_MIC_LEVEL_FLOOR_DB,
      clipping: false,
      weakConnection: false,
      inputMuted: false,
      captureSuspended: false,
      warmingUp: false,
    });
  }

  /** The limiter worklet's pre-limit peak, ~15 times per second (it already does the meter's peak-hold). */
  function handleLevel(peak: number): void {
    const { phase, micReady } = get();
    if (phase !== "testing" && !isBroadcastingPhase(phase) && micReady !== "on") return;
    set({ levelDb: peakToDb(peak) });
    if (peak >= 0.999) {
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

  /** Whether this store holds the shared capture (testing/broadcasting, or Mic ready). */
  function holdsCapture(engine: BroadcastAudioEngine): boolean {
    return engine.hasHold(MIC_HOLDER) || engine.hasHold(READY_HOLDER);
  }

  /**
   * Re-reads the warm-up of the capture this store holds into `warmupRemainingMs`, and keeps re-reading it every
   * WARMUP_TICK_MS while it is above 0. Called whenever a hold or the capture changes (a device switch opens a new
   * capture, whose warm-up starts over).
   */
  function updateWarmup(): void {
    const engine = getBroadcastEngine();
    const remaining = holdsCapture(engine) ? engine.captureWarmupRemainingMs() : 0;
    if (get().warmupRemainingMs !== remaining) set({ warmupRemainingMs: remaining });
    if (remaining > 0 && !warmupTimer) {
      warmupTimer = setInterval(updateWarmup, WARMUP_TICK_MS);
    } else if (!(remaining > 0) && warmupTimer) {
      clearInterval(warmupTimer);
      warmupTimer = null;
    }
  }

  function wireEngine(engine: BroadcastAudioEngine): void {
    if (engineWired) return;
    engineWired = true;
    engine.on("level", ({ peak }) => {
      if (holdsCapture(engine)) handleLevel(peak);
    });
    engine.on("input", (detail) => {
      if (!holdsCapture(engine)) return;
      set({ inputMuted: detail.muted });
      updateWarmup();
      if (detail.error?.name === "TrackEndedError") {
        handleCaptureLost("The microphone stopped delivering audio (disconnected?).");
      } else if (detail.error && detail.active && (get().phase === "testing" || get().micReady !== "off")) {
        // A device switch failed; the previous microphone is still live.
        set({ error: describeCaptureError(detail.error) });
      }
    });
    engine.on("state", ({ state }) => {
      if (!holdsCapture(engine)) return;
      set({ captureSuspended: state !== "running" && state !== "closed" });
      // Browsers suspend/interrupt contexts (OS audio session taken by a call, device change); try to continue.
      if (state !== "running" && state !== "closed") void engine.resume();
    });
  }

  /**
   * Takes this store's hold on the shared capture (opening the microphone unless the monitor already has it open)
   * and waits for the limiter insert. Throws the capture error; the caller's cancellation check decides whether it
   * still matters.
   */
  async function openCapture(holder: string = MIC_HOLDER): Promise<void> {
    const engine = getBroadcastEngine();
    wireEngine(engine);
    // An open capture (the header monitor's, or Mic ready's) is joined as it is: the device picker switches it live,
    // so it already is the selected device -- or the system default the engine fell back to, which must not trigger
    // a re-open.
    const ok = await engine.acquireInput(holder, engine.hasInput ? engine.deviceId : (get().deviceId ?? ""));
    if (!ok) throw engine.inputError ?? new Error("Couldn't open the microphone.");
    notifyAudioPermissionGranted();
    if (engine.deviceFellBack && get().deviceId !== undefined) {
      saveMicDeviceId(undefined);
      set({ deviceId: undefined });
    }
    if (!(await engine.ensureInsertReady())) {
      throw engine.insertError ?? new Error("Couldn't set up the microphone's audio processing.");
    }
    set({ inputMuted: engine.inputMuted, captureSuspended: engine.contextState !== "running" });
    // Best effort for a mic test (the click's user activation usually still holds); going live insists on it.
    void engine.resume().then((state) => {
      if (engine.hasHold(holder)) set({ captureSuspended: state !== "running" });
    });
    updateWarmup();
  }

  /**
   * Drops this store's test/broadcast hold; the engine closes the microphone unless Mic ready or the header monitor
   * still holds it.
   */
  function releaseCapture(): void {
    getBroadcastEngine().releaseHold(MIC_HOLDER);
    updateWarmup();
  }

  /**
   * Going off air (or cancelling a start whose mic is already open): keep the capture open and warm under the Mic
   * ready hold, so the next ON AIR is instant. Call it before releasing MIC_HOLDER, so the capture never closes in
   * between. Does nothing when the capture is not open (it failed, or is still opening).
   */
  function keepCaptureWarm(): void {
    const engine = getBroadcastEngine();
    if (!engine.hasInput || !engine.hasHold(MIC_HOLDER)) return;
    if (!engine.hasHold(READY_HOLDER)) {
      readyRun++; // supersedes a Mic ready that is still opening
      // Joins the open capture (same device: no getUserMedia); the hold itself is taken synchronously.
      void engine.acquireInput(READY_HOLDER, engine.deviceId);
    }
    set({ micReady: "on" });
  }

  /** Drops the Mic ready hold (the capture closes unless another hold remains). */
  function dropMicReady(): void {
    readyRun++;
    getBroadcastEngine().releaseHold(READY_HOLDER);
    if (get().micReady !== "off") set({ micReady: "off" });
    updateWarmup();
  }

  /** The input vanished underneath an active capture/broadcast/Mic ready: end it and say why. */
  function handleCaptureLost(message: string): void {
    const phase = get().phase;
    const wasReady = get().micReady !== "off";
    dropMicReady();
    if (phase === "testing") {
      releaseCapture();
      resetMeter();
      set({ phase: "error", error: message });
    } else if (isBroadcastingPhase(phase)) {
      void endLocalBroadcast({ error: message, notifyServer: true });
    } else if (wasReady) {
      resetMeter();
      set({ error: message });
    }
  }

  // --- server state ---

  function applyServerState(raw: Pick<LiveMicStateDTO, "sessions" | "musicVolume">): void {
    serverUpdatedAt = Date.now();
    const next = toServerState(raw);
    const prev = get().server;
    if (prev && JSON.stringify(prev) === JSON.stringify(next)) return;
    set({ server: next });
    // Talking flags of sessions that are gone are dropped (live.levels only re-sends on change).
    const talking = get().talking;
    const ids = new Set(next.sessions.map((s) => s.sessionId));
    if (Object.keys(talking).some((id) => !ids.has(id))) {
      set({ talking: Object.fromEntries(Object.entries(talking).filter(([id]) => ids.has(id))) });
    }
    // The slider follows the server unless the user is mid-drag (a debounced write is pending).
    if (!musicTimer && (prev === null || prev.musicVolume !== next.musicVolume)) {
      set({ musicVolume: next.musicVolume });
    }
  }

  async function refreshServerState(): Promise<void> {
    const revision = serverRevision;
    try {
      // Parsed with the shared schema, which also upgrades a pre-0.4.0 api's single `session` to `sessions`.
      const parsed = LiveMicStateSchema.safeParse(await apiClient.get<unknown>("/live-mic/state"));
      if (parsed.success && revision === serverRevision) applyServerState(parsed.data);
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
    /** Keep the (still working) capture warm under Mic ready, as after OFF AIR. */
    keepWarm?: boolean;
  }): Promise<void> {
    const sessionId = get().localSessionId;
    runId++;
    if (options.keepWarm) keepCaptureWarm();
    releaseCapture();
    link?.close();
    link = null;
    resetMeter();
    set({
      phase: options.error ? "error" : "idle",
      error: options.error,
      localSessionId: null,
      stats: null,
      format: null,
    });
    const server = get().server;
    if (options.forgetServerSession && sessionId && server?.sessions.some((s) => s.sessionId === sessionId)) {
      set({ server: { ...server, sessions: server.sessions.filter((s) => s.sessionId !== sessionId) } });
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

  function describeTerminal(code: number | null, error?: Error): { message: string | null; notifyServer: boolean } {
    if (error) {
      return { message: `Couldn't start recording the microphone: ${error.message}`, notifyServer: true };
    }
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
    if (code === 4400 || code === 4500) {
      // 4400: not a container the encoder accepts. 4500 here: its decoder kept failing until the link gave up.
      return {
        message: "The encoder couldn't decode the audio this browser recorded. Try going on air again, or use another browser.",
        notifyServer: true,
      };
    }
    switch (endingReason) {
      case LIVE_MIC_ENDING_REASONS.takenOver:
        return { message: "Your broadcast was taken over by another user.", notifyServer: false };
      case LIVE_MIC_ENDING_REASONS.expired:
        return { message: "The broadcast reached its maximum length and was ended.", notifyServer: false };
      case LIVE_MIC_ENDING_REASONS.connectTimeout:
      case LIVE_MIC_ENDING_REASONS.reconnectTimeout:
        return { message: `The broadcast was ended by the encoder (${endingReason}).`, notifyServer: false };
      case LIVE_MIC_ENDING_REASONS.replaced:
        return { message: "Your broadcast continues in your other tab or device.", notifyServer: false };
      case LIVE_MIC_ENDING_REASONS.stopped:
        // Also what ending your own session from another tab or device produces.
        return { message: "The broadcast was stopped elsewhere (another user, or your other tab or device).", notifyServer: false };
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
      // A stop (or a go-live that takes this capture over) meanwhile bumped runId; whoever did that owns the hold.
      await openCapture();
    } catch (err) {
      if (run !== runId) return;
      releaseCapture();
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

  async function goLive(options?: { replaceSessionId?: string }): Promise<void> {
    const phase = get().phase;
    if (phase !== "idle" && phase !== "error" && phase !== "testing") return;
    const run = ++runId;
    const cancelled = () => run !== runId;
    let session: LiveMicSessionDTO | null = null;
    let captureOpen = false;
    endingReason = null;
    set({ phase: "acquiring", error: null, stats: null, localSessionId: null, conflict: null });

    try {
      const unsupported = liveMicUnsupportedReason();
      if (unsupported) throw new Error(unsupported);

      const picked = pickLiveMicFormat();
      if (!picked) throw new Error("This browser can't record Opus audio, which live mic needs.");

      // Reuses the capture of a running mic test or of the header monitor; otherwise opens the mic now (before any
      // server state exists).
      await openCapture();
      if (cancelled()) return;
      // A suspended context would record silence while the panel shows ON AIR.
      const engine = getBroadcastEngine();
      if (!(await engine.ensureRunning())) {
        if (cancelled()) return;
        throw new Error(AUDIO_SUSPENDED_ERROR);
      }
      if (cancelled()) return;
      // From here on a failure keeps the open microphone warm (Mic ready), so a retry or a take-over is instant.
      captureOpen = true;
      // Safari: a capture opened just now is ~25-30 dB too quiet for its first ~4.9 s. Waiting here (before any
      // session exists) keeps that quiet start -- and the AudioContext stalls that come with its end -- off the air.
      // A warm capture (Mic ready, an earlier broadcast, the mic test or the monitor) goes on at once; otherwise the
      // button counts down `warmupRemainingMs`. Short sleeps so a cancel (stopLocal) ends the wait promptly.
      const waited = await waitForCaptureWarmup(
        engine,
        cancelled,
        (warmingUp) => {
          set({ warmingUp });
          updateWarmup();
        },
        (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, WARMUP_TICK_MS))),
      );
      if (!waited) return;

      set({ phase: "connecting", format: picked.format });
      session = await apiClient.post<LiveMicSessionDTO>(
        "/live-mic/session",
        options?.replaceSessionId ? { replaceSessionId: options.replaceSessionId } : {},
      );
      if (cancelled()) {
        await stopSessionQuietly(session.sessionId);
        return;
      }

      set({ localSessionId: session.sessionId, lastLocalSessionId: session.sessionId });
      const newLink = new LiveMicLink({
        url: liveMicSocketUrl(session.wsPath),
        token: session.token,
        format: picked.format,
        createTap: () => engine.createIngestTap(),
        onReady: () => {
          if (link === newLink && isBroadcastingPhase(get().phase)) set({ phase: "live" });
        },
        onReconnecting: () => {
          if (link === newLink && get().phase === "live") set({ phase: "reconnecting" });
        },
        onStats: (stats) => {
          if (link !== newLink) return;
          // Chrome keeps bufferedAmount ~0 even while TCP is stalled, so backpressure reconnects rarely flag a weak
          // uplink; the encoder running out of our audio (a new underrun) is the reliable signal.
          const prev = get().stats;
          if (prev && stats.underruns > prev.underruns) markWeakConnection();
          set({ stats });
        },
        onEnding: (message) => {
          if (link === newLink) endingReason = message.reason;
        },
        onBackpressure: markWeakConnection,
        onTerminal: (code, error) => {
          if (link !== newLink) return;
          const { message, notifyServer } = describeTerminal(code, error);
          // Gave up after the reconnect grace: the encoder's own grace (the same length) has ended or is ending
          // the session, but while offline this tab hears no update -- don't keep showing it as on air.
          // The microphone itself is fine: keep it warm, as after OFF AIR.
          void endLocalBroadcast({ error: message, notifyServer, forgetServerSession: code === null, keepWarm: true });
        },
      });
      link = newLink;
      newLink.connect();
    } catch (err) {
      if (cancelled()) {
        if (session) await stopSessionQuietly(session.sessionId);
        return;
      }
      if (captureOpen) keepCaptureWarm();
      releaseCapture();
      link?.close();
      link = null;
      resetMeter();
      const conflict = err instanceof ApiError && err.status === 409 ? LiveMicConflictSchema.safeParse(err.body) : null;
      set({
        phase: "error",
        error: describeStartError(err),
        localSessionId: null,
        format: null,
        conflict: conflict?.success ? conflict.data : null,
      });
      // A 409 means our picture of who is on air was stale: fetch it so the banner offers Stop/Replace now.
      if (err instanceof ApiError && err.status === 409) void refreshServerState();
      if (session) await stopSessionQuietly(session.sessionId);
    }
  }

  function describeStartError(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.status === 409) {
        return describeConflict(err.body);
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

    // `bye` first flushes the recorder's last chunk (the words spoken up to the click), so the capture stays open
    // until it resolves.
    let closedCleanly = false;
    if (activeLink?.isReady) closedCleanly = await activeLink.bye();
    // OFF AIR (or a cancelled start whose mic is open): the capture stays warm, so the next ON AIR is instant.
    keepCaptureWarm();
    releaseCapture();
    activeLink?.close();
    if (link === activeLink) link = null;

    // A clean close after `bye` means the encoder is already draining the session; otherwise ask the api to end it.
    if (sessionId && !closedCleanly) await stopSessionQuietly(sessionId);

    resetMeter();
    set({ phase: "idle", localSessionId: null, stats: null, format: null });
    void refreshServerState();
  }

  async function startMicReady(): Promise<void> {
    if (get().micReady !== "off") return;
    const run = ++readyRun;
    set({ micReady: "opening", error: null });
    try {
      const unsupported = liveMicUnsupportedReason();
      if (unsupported) throw new Error(unsupported);
      await openCapture(READY_HOLDER);
      if (run !== readyRun) return; // released (or taken over by keepCaptureWarm) meanwhile
      set({ micReady: "on" });
      updateWarmup();
    } catch (err) {
      if (run !== readyRun) return;
      dropMicReady();
      set({ error: describeCaptureError(err) });
    }
  }

  function releaseMicReady(): void {
    if (get().micReady === "off") return;
    dropMicReady();
    const phase = get().phase;
    if (phase !== "testing" && !isBroadcastingPhase(phase)) resetMeter();
  }

  async function stopMine(userId: string | null | undefined): Promise<void> {
    const state = get();
    if (state.localSessionId || isBroadcastingPhase(state.phase)) return stopLocal();
    const mine = (state.server?.sessions ?? []).filter(
      (s) => s.state !== "ending" && ((userId && s.userId === userId) || s.sessionId === state.lastLocalSessionId),
    );
    for (const s of mine) await stopSession(s.sessionId);
  }

  async function stopSession(sessionId: string): Promise<void> {
    if (sessionId === get().localSessionId) return stopLocal();
    set({ error: null, conflict: null });
    try {
      await apiClient.post(`/live-mic/session/${sessionId}/stop`);
    } catch (err) {
      // 404: that session is not on air any more -- the outcome that was wanted.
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
    talking: {},
    conflict: null,
    localSessionId: null,
    lastLocalSessionId: null,
    stats: null,
    levelDb: LIVE_MIC_LEVEL_FLOOR_DB,
    clipping: false,
    weakConnection: false,
    inputMuted: false,
    captureSuspended: false,
    warmingUp: false,
    micReady: "off",
    warmupRemainingMs: 0,
    format: null,
    ...loadMicPreferences(),
    musicVolume: LIVE_MIC_DEFAULT_MUSIC_VOLUME,

    init: () => {
      void refreshServerState();

      const unsubState = natsClient.onMessage(NATS_SUBJECTS.encoderStatus.liveState, (data) => {
        const parsed = LiveStateStatusSchema.safeParse(data);
        if (!parsed.success) return;
        serverRevision++;
        applyServerState(parsed.data);
      });
      const unsubLevels = natsClient.onMessage(NATS_SUBJECTS.encoderStatus.liveLevels, (data) => {
        const parsed = LiveLevelsStatusSchema.safeParse(data);
        if (!parsed.success) return;
        const next = Object.fromEntries(parsed.data.sessions.map((l) => [l.sessionId, l.talking]));
        if (JSON.stringify(next) !== JSON.stringify(get().talking)) set({ talking: next });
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
        // Leaving the page ends Mic ready (the only way besides Release and logout).
        releaseMicReady();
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
        if (get().server?.sessions.length && Date.now() - serverUpdatedAt > HEARTBEAT_STALE_MS) void refreshServerState();
      }, SERVER_STALE_CHECK_MS);
      window.addEventListener("beforeunload", onBeforeUnload);
      window.addEventListener("pagehide", onPageHide);
      window.addEventListener("pageshow", onPageShow);

      return () => {
        unsubState();
        unsubLevels();
        unsubHeartbeat();
        unsubStatus();
        clearInterval(staleTimer);
        window.removeEventListener("beforeunload", onBeforeUnload);
        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("pageshow", onPageShow);
        // The shell unmounts on logout: don't leave a microphone or a session behind.
        releaseMicReady();
        if (get().phase === "testing") stopTest();
        else if (isBroadcastingPhase(get().phase)) void stopLocal();
      };
    },

    startTest,
    stopTest,
    goLive,
    stopLocal,
    stopMine,
    stopSession,
    startMicReady,
    releaseMicReady,

    setDeviceId: (deviceId) => {
      saveMicDeviceId(deviceId);
      set({ deviceId, error: null });
      const engine = getBroadcastEngine();
      // An open capture (mic test, Mic ready or header monitor) follows the selection at once, crossfaded; otherwise the next
      // open uses it. The controls don't offer a change while broadcasting.
      if (engine.hasInput) {
        void engine.setInputDevice(deviceId ?? "").then((ok) => {
          // A failed switch keeps the previous microphone live, and the engine's selection went back to it: the
          // picker and the saved choice follow, so they show the microphone that is actually open (and the next
          // go-live or "hear my mic" joins it instead of retrying the device that could not be opened).
          if (ok || !engine.hasInput || get().deviceId !== deviceId) return;
          const live = engine.deviceId || undefined;
          if (live === deviceId) return;
          saveMicDeviceId(live);
          set({ deviceId: live, error: engine.inputError ? describeCaptureError(engine.inputError) : get().error });
        });
      } else engine.deviceId = deviceId ?? "";
    },
    setMicGain: (gain) => {
      saveMicGain(gain);
      getBroadcastEngine().setMicVolume(gain);
      set({ micGain: gain });
    },
    setVoiceProcessing: (enabled) => {
      saveVoiceProcessing(enabled);
      getBroadcastEngine().setVoiceProcessing(enabled);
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

/** This tab's Mic ready hold as presence reports it (brief §4.4): opening, or open but still inside the browser's
 * capture warm-up, is "warming"; open and warm is "ready". */
export function presenceMicReadyOf(state: Pick<LiveMicStoreState, "micReady" | "warmupRemainingMs">): PresenceMicReady {
  if (state.micReady === "opening") return "warming";
  if (state.micReady === "on") return state.warmupRemainingMs > 0 ? "warming" : "ready";
  return "off";
}

// Report Mic ready changes to presence (it heartbeats at once on a real change and ignores repeats).
useLiveMicStore.subscribe((state) => reportMicReady(presenceMicReadyOf(state)));
