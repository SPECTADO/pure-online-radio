import { create } from "zustand";
import {
  MonitorSnapshotResponseSchema,
  MonitorStateSchema,
  NATS_SUBJECTS,
  type ExternalStreamDTO,
  type MonitorState,
} from "@spectado/shared-types";
import { apiClient } from "../apiClient";
import { useAudioPreviewStore } from "../audioPreviewStore";
import { isBroadcastingPhase, useLiveMicStore } from "../liveMicStore";
import { natsClient } from "../natsClient";
import { showToast } from "../toastStore";
import { CLOCK_SYNC_INTERVAL_MS, measureOffset } from "./clockSync";
import { HlsLivePlayer, preloadHls } from "./hlsLivePlayer";
import { IcecastLivePlayer } from "./icecastLivePlayer";
import {
  MONITOR_NO_OUTPUT_MESSAGE,
  cachedMonitorStream,
  loadMonitorStream,
  sameMonitorStream,
  type MonitorStreamChoice,
} from "./monitorStream";
import { micMonitorAdapter, type MicMonitorStatus } from "./micMonitorAdapter";
import { isNewerState } from "./mixModel";
import { RealtimeEngine } from "./realtimeEngine";

/**
 * The header Monitor: one control, three modes, so the two playback engines can never run together.
 *  - stream: the real public output (what listeners hear, a few seconds behind) -- hlsLivePlayer.ts, or
 *    icecastLivePlayer.ts while only Icecast runs (chosen by GET /public/stream, monitorStream.ts); with no output
 *    running it shows "no output" and keeps looking, so sound starts by itself when an output is switched on.
 *  - realtime: an approximate browser-side re-creation of the encoder's mix -- realtimeEngine.ts.
 * Plus "Hear my mic", which goes through micMonitorAdapter.ts (the live-mic audio engine) and works in any mode.
 *
 * Rules (docs/adr/0008-control-panel-monitor.md):
 *  - the mode always starts Off after a reload (autoplay needs a click anyway); volume and output device persist;
 *  - a library preview mutes the monitor while it plays;
 *  - going on air while the monitor is audible and headphones were not confirmed switches it Off with a toast
 *    (the capture runs without echo cancellation, so speakers would feed the monitor straight back to air);
 *    the "I'm on headphones" confirmation is asked once per page session.
 */

export type MonitorMode = "off" | "stream" | "realtime";
export type MonitorStatus = "off" | "starting" | "playing" | "reconnecting" | "waiting" | "stale" | "error";

interface MonitorStoreState {
  mode: MonitorMode;
  status: MonitorStatus;
  /** Detail for the status (an error, a reconnect reason, a Realtime notice); null when there is nothing to say. */
  message: string | null;
  /** Stream mode: seconds behind the live edge per hls.js, null when unknown (always, on an Icecast output). */
  streamLatencySec: number | null;
  /** 0..1, remembered across reloads. */
  volume: number;
  /** "" = system default output; remembered across reloads. */
  outputDeviceId: string;
  /** Once per page session. Required to keep the monitor audible on air and to hear your own mic. */
  headphonesConfirmed: boolean;
  /** A library preview is playing: the monitor is muted meanwhile. */
  previewMuted: boolean;
  micMonitor: MicMonitorStatus;
  /** 0..1 level of your own mic in the monitor, remembered across reloads. */
  micMonitorVolume: number;

  /** Call from the click handler (an AudioContext / play() must start inside the user gesture). */
  setMode: (mode: MonitorMode) => void;
  setVolume: (volume: number) => void;
  setOutputDevice: (deviceId: string) => void;
  confirmHeadphones: () => void;
  /** Call from the click handler, like setMode. */
  setMicMonitor: (enabled: boolean) => void;
  setMicMonitorVolume: (volume: number) => void;
  /** Starts the store's subscriptions (preview, live-mic phase, mic monitor); returns the teardown. */
  init: () => () => void;
}

const STORAGE_KEYS = {
  volume: "spectado.monitor.volume",
  outputDeviceId: "spectado.monitor.outputDeviceId",
  micMonitorVolume: "spectado.monitor.micVolume",
} as const;

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode / quota: the setting just isn't remembered.
  }
}

function storedUnit(key: string, fallback: number): number {
  const raw = readStored(key);
  const value = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

const clampUnit = (v: number) => Math.min(1, Math.max(0, v));

/** Whether this tab currently holds (or is acquiring) the encoder's mic slot. */
function isOnAir(): boolean {
  return isBroadcastingPhase(useLiveMicStore.getState().phase);
}

/** Whether ANY presenter (this tab, another tab, another user) is on air according to the encoder. */
function anyoneOnAir(): boolean {
  return (useLiveMicStore.getState().server?.sessions ?? []).some((s) => s.state !== "ending");
}

/**
 * The headphone rule (ADR-0008 dec. 5, extended for several presenters in v0.4.0): turning a monitor mode on needs
 * the "I'm on headphones" confirmation while this tab is on air (any mode), and the Stream monitor needs it while
 * ANY session is on air -- a presenter listening to the stream on speakers re-airs every voice ~1 s later.
 */
export function monitorModeNeedsHeadphones(mode: MonitorMode, thisTabOnAir: boolean, anySessionOnAir: boolean): boolean {
  if (mode === "off") return false;
  return thisTabOnAir || (mode === "stream" && anySessionOnAir);
}

const LATENCY_POLL_MS = 2_000;
/** Stream mode re-reads the station's output this often, so an operator's HLS <-> Icecast switch is followed. */
const STREAM_CHOICE_POLL_MS = 15_000;

// --- Running engines (module-level: at most one of the two exists) ---------------------------------------------

let streamPlayer: HlsLivePlayer | IcecastLivePlayer | null = null;
/** The output the running stream player plays. */
let streamChoice: MonitorStreamChoice | null = null;
/** Bumped by every teardown, so an answer of GET /public/stream that arrives late cannot start a stale player. */
let streamGeneration = 0;
let streamChoiceTimer: ReturnType<typeof setInterval> | null = null;
/** Re-reads GET /public/stream now (past the HTTP cache) and moves to another output if the played one is gone. */
let followOutputNow: (() => void) | null = null;
let latencyTimer: ReturnType<typeof setInterval> | null = null;
let realtime: { engine: RealtimeEngine; stop: () => void } | null = null;
/** True while the chosen output device is being applied: nothing may be audible on the wrong output meanwhile. */
let sinkPending = false;

export const useMonitorStore = create<MonitorStoreState>((set, get) => {
  function effectiveMuted(): boolean {
    return get().previewMuted || sinkPending;
  }

  function applyLevels(): void {
    const { volume } = get();
    streamPlayer?.setVolume(volume);
    streamPlayer?.setMuted(effectiveMuted());
    realtime?.engine.setVolume(volume);
    realtime?.engine.setMuted(effectiveMuted());
  }

  function stopStreamPlayer(): void {
    if (latencyTimer) clearInterval(latencyTimer);
    latencyTimer = null;
    streamPlayer?.stop();
    streamPlayer = null;
    streamChoice = null;
  }

  function teardown(): void {
    streamGeneration++;
    if (streamChoiceTimer) clearInterval(streamChoiceTimer);
    streamChoiceTimer = null;
    followOutputNow = null;
    stopStreamPlayer();
    realtime?.stop();
    realtime = null;
    sinkPending = false;
  }

  /** The monitor never falls back to another output: a failed device switch turns it off. */
  function failOutput(err: unknown): void {
    teardown();
    set({ mode: "off", status: "off", message: null, streamLatencySec: null });
    showToast(
      "error",
      `Monitor switched off: couldn't use the selected output device (${err instanceof Error ? err.message : "unknown error"}).`,
    );
  }

  /** Applies the output device to whatever is running, keeping it muted until the switch has succeeded. */
  function applySink(apply: (deviceId: string) => Promise<void>, deviceId: string, owner: unknown): Promise<boolean> {
    sinkPending = true;
    applyLevels();
    return apply(deviceId).then(
      () => {
        if (owner !== streamPlayer && owner !== realtime?.engine) return false;
        sinkPending = false;
        applyLevels();
        return true;
      },
      (err: unknown) => {
        if (owner === streamPlayer || owner === realtime?.engine) failOutput(err);
        return false;
      },
    );
  }

  function startStreamPlayer(choice: MonitorStreamChoice): void {
    if (choice.kind === "none") {
      // Nothing to play: the choice poll (followOutput) moves on as soon as an output runs.
      streamChoice = choice;
      set({ status: "waiting", message: MONITOR_NO_OUTPUT_MESSAGE, streamLatencySec: null });
      return;
    }
    const callbacks = {
      onStatus: (status: MonitorStatus, message: string | null) => {
        if (streamPlayer !== player) return;
        set({ status, message });
        // The stream failed (each reconnect attempt, so on the engine's own backoff): its output may have been
        // switched off while the other one runs -- check now instead of at the next poll.
        if (status === "reconnecting") followOutputNow?.();
      },
    };
    const player = choice.kind === "icecast" ? new IcecastLivePlayer(choice.url, callbacks) : new HlsLivePlayer(callbacks);
    streamPlayer = player;
    streamChoice = choice;
    applyLevels();
    const { outputDeviceId } = get();
    // The default output needs no switch: start right away, inside the click.
    if (outputDeviceId === "") void player.start();
    else
      void applySink((id) => player.setSinkId(id), outputDeviceId, player).then((ok) => {
        if (ok) void player.start();
      });
    latencyTimer = setInterval(() => {
      if (streamPlayer === player) set({ streamLatencySec: player.latencySec() });
    }, LATENCY_POLL_MS);
  }

  function startStream(): void {
    const generation = streamGeneration;
    // Follow an output switch by the operator: the old output stops (HLS playlists removed, or the mounts gone), so
    // move to the new one rather than retrying a dead URL.
    const followOutput = (fresh = false) =>
      void loadMonitorStream(fresh).then((choice) => {
        if (generation !== streamGeneration || !streamChoice || sameMonitorStream(choice, streamChoice)) return;
        stopStreamPlayer();
        set({ status: "starting", message: null, streamLatencySec: null });
        startStreamPlayer(choice);
      });
    // Known already (prepareMonitor() fetched it when the popover opened): start inside the click, as play() needs.
    const cached = cachedMonitorStream();
    if (cached) {
      startStreamPlayer(cached);
      // The cached answer can be from an earlier popover visit: check it now instead of at the first poll.
      followOutput();
    } else
      void loadMonitorStream().then((choice) => {
        if (generation === streamGeneration && !streamPlayer && !streamChoice) startStreamPlayer(choice);
      });
    streamChoiceTimer = setInterval(() => followOutput(), STREAM_CHOICE_POLL_MS);
    followOutputNow = () => followOutput(true);
  }

  function startRealtime(): boolean {
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) {
      set({ status: "error", message: "This browser has no Web Audio support." });
      return false;
    }
    // Created synchronously inside the click (autoplay policy), like the mic capture's context.
    const ctx = new Ctor({ latencyHint: "playback" });
    void ctx.resume().catch(() => {});

    let offsetMs = 0;
    let lastState: MonitorState | null = null;
    let stopped = false;

    const engine = new RealtimeEngine(ctx, {
      encoderNow: () => Date.now() + offsetMs,
      onStatus: (status, notice) => {
        if (realtime?.engine !== engine) return;
        set({ status, message: notice ?? (status === "stale" ? "Encoder silent -- no mix state for 15 s." : null) });
      },
      resolveRelayUrl: (relayId) =>
        apiClient.get<ExternalStreamDTO>(`/external-streams/${encodeURIComponent(relayId)}`).then((s) => s.url),
    });

    const accept = (state: MonitorState, receivedLocalMs: number) => {
      if (!isNewerState(lastState, state)) return;
      lastState = state;
      engine.apply(state, receivedLocalMs);
    };

    const unsubscribe = natsClient.onMessage(NATS_SUBJECTS.encoderStatus.monitor, (data) => {
      const parsed = MonitorStateSchema.safeParse(data);
      if (parsed.success) accept(parsed.data, Date.now());
    });

    /** Clock offset (NTP-style, best of three) from GET /status/monitor; the initial run also applies its snapshot. */
    async function sync(initial: boolean): Promise<void> {
      const result = await measureOffset(async () => {
        const t0 = Date.now();
        const body = await apiClient.get<unknown>("/status/monitor");
        const t1 = Date.now();
        const snapshot = MonitorSnapshotResponseSchema.parse(body);
        return { t0, t1, serverMs: Date.parse(snapshot.serverTime), extra: snapshot };
      });
      if (stopped) return;
      if (!result) {
        if (initial) set({ message: "Couldn't sync with the server clock -- Realtime may be out of step." });
        return;
      }
      offsetMs = result.best.offsetMs;
      const snapshot = result.latestExtra;
      if (initial && snapshot.state && snapshot.receivedAt) {
        // receivedAt is server clock; convert to local so the staleness check compares like with like.
        accept(snapshot.state, Date.parse(snapshot.receivedAt) - offsetMs);
      }
    }

    const handleVisibility = () => {
      if (document.visibilityState === "visible") void sync(false);
    };
    void sync(true);
    const syncTimer = setInterval(() => void sync(false), CLOCK_SYNC_INTERVAL_MS);
    document.addEventListener("visibilitychange", handleVisibility);

    realtime = {
      engine,
      stop: () => {
        stopped = true;
        unsubscribe();
        clearInterval(syncTimer);
        document.removeEventListener("visibilitychange", handleVisibility);
        engine.dispose();
      },
    };
    applyLevels();
    const { outputDeviceId } = get();
    if (outputDeviceId !== "") void applySink((id) => engine.setSinkId(id), outputDeviceId, engine);
    return true;
  }

  return {
    mode: "off",
    status: "off",
    message: null,
    streamLatencySec: null,
    volume: storedUnit(STORAGE_KEYS.volume, 0.8),
    outputDeviceId: readStored(STORAGE_KEYS.outputDeviceId) ?? "",
    headphonesConfirmed: false,
    previewMuted: useAudioPreviewStore.getState().playingId !== null,
    micMonitor: micMonitorAdapter.getStatus(),
    micMonitorVolume: storedUnit(STORAGE_KEYS.micMonitorVolume, 0.8),

    setMode: (mode) => {
      if (mode === get().mode) return;
      if (monitorModeNeedsHeadphones(mode, isOnAir(), anyoneOnAir()) && !get().headphonesConfirmed) {
        showToast(
          "error",
          isOnAir()
            ? "You're on air: confirm you're on headphones before turning the monitor on."
            : "Someone is on air: confirm you're on headphones before turning the Stream monitor on.",
        );
        return;
      }
      teardown();
      set({ mode, status: mode === "off" ? "off" : "starting", message: null, streamLatencySec: null });
      if (mode === "stream") startStream();
      else if (mode === "realtime") {
        if (!startRealtime()) set({ mode: "off" });
        else if (get().status === "starting") set({ status: "waiting" });
      }
    },

    setVolume: (volume) => {
      const v = clampUnit(volume);
      writeStored(STORAGE_KEYS.volume, String(v));
      set({ volume: v });
      applyLevels();
    },

    setOutputDevice: (deviceId) => {
      if (deviceId === get().outputDeviceId) return;
      writeStored(STORAGE_KEYS.outputDeviceId, deviceId);
      set({ outputDeviceId: deviceId });
      if (streamPlayer) {
        const player = streamPlayer;
        void applySink((id) => player.setSinkId(id), deviceId, player);
      }
      if (realtime) {
        const engine = realtime.engine;
        void applySink((id) => engine.setSinkId(id), deviceId, engine);
      }
      if (get().micMonitor.state === "on" || get().micMonitor.state === "starting") {
        // A failure stops the mic monitor; the adapter's status change carries the toast (see init()).
        void micMonitorAdapter.setOutputDevice(deviceId);
      }
    },

    confirmHeadphones: () => set({ headphonesConfirmed: true }),

    setMicMonitor: (enabled) => {
      if (!enabled) {
        micMonitorAdapter.disable();
        return;
      }
      if (!get().headphonesConfirmed) {
        showToast("error", "Confirm you're on headphones first -- your mic on speakers feeds back.");
        return;
      }
      micMonitorAdapter.setVolume(get().micMonitorVolume);
      // Failures surface through the adapter's status (toast in init()).
      void micMonitorAdapter.enable(get().outputDeviceId);
    },

    setMicMonitorVolume: (volume) => {
      const v = clampUnit(volume);
      writeStored(STORAGE_KEYS.micMonitorVolume, String(v));
      set({ micMonitorVolume: v });
      micMonitorAdapter.setVolume(v);
    },

    init: () => {
      const unsubPreview = useAudioPreviewStore.subscribe((s) => {
        const previewMuted = s.playingId !== null;
        if (previewMuted === get().previewMuted) return;
        set({ previewMuted });
        applyLevels();
      });
      const unsubMic = useLiveMicStore.subscribe((s, prev) => {
        const wentOnAir = isBroadcastingPhase(s.phase) && !isBroadcastingPhase(prev.phase);
        if (!wentOnAir || get().headphonesConfirmed) return;
        if (get().mode !== "off") {
          get().setMode("off");
          showToast(
            "error",
            "Monitor switched off: you went on air without confirming headphones (speakers would feed back into the mic).",
          );
        }
      });
      const unsubMicMonitor = micMonitorAdapter.subscribe((micMonitor) => {
        const prev = get().micMonitor;
        set({ micMonitor });
        // One toast per failure, whether it came from a click or the engine stopped the monitor by itself.
        if ((micMonitor.state === "error" || micMonitor.state === "unavailable") && prev.state !== micMonitor.state) {
          showToast("error", micMonitor.reason);
        }
      });
      set({ micMonitor: micMonitorAdapter.getStatus(), previewMuted: useAudioPreviewStore.getState().playingId !== null });
      return () => {
        unsubPreview();
        unsubMic();
        unsubMicMonitor();
        // Signed out / shell unmounted: nothing keeps playing behind the login page.
        teardown();
        micMonitorAdapter.disable();
        set({ mode: "off", status: "off", message: null, streamLatencySec: null });
      };
    },
  };
});

/**
 * Warm up (e.g. when the Monitor popover opens) so a Stream click can play() without waiting: the hls.js chunk, and
 * which output the station runs (HLS or Icecast).
 */
export function prepareMonitor(): void {
  void preloadHls().catch(() => {});
  void loadMonitorStream();
}
