/**
 * SEAM between the header Monitor and the live-mic audio engine: "Hear my mic (headphones only)".
 *
 * The Monitor UI (components/MonitorControl.tsx, via monitorStore.ts) only ever talks to `micMonitorAdapter` below,
 * which drives the shared BroadcastAudioEngine (src/lib/audio/broadcastAudioEngine.ts):
 *  - the capture is held under MIC_MONITOR_HOLDER, so hearing your mic works without going on air, and going on air
 *    (or a mic test) joins the same capture -- the engine never calls getUserMedia twice -- and stopping either one
 *    never closes the microphone the other still uses;
 *  - the sound itself is the engine's headphone monitor: its own low-latency AudioContext routed with sinkId, a
 *    fresh MediaStreamSource on start / device switch / resume, and no fallback to another output (a failed routing
 *    stops it). The monitor context is separate from the ingest context, so nothing it plays can reach the
 *    broadcast except acoustically -- hence "headphones only".
 *
 * Semantics the Monitor relies on:
 *  - enable(outputDeviceId) is called synchronously from a click handler: the monitor AudioContext is created
 *    before the first await (autoplay policy). `outputDeviceId` "" means the system default output. Resolves with
 *    the outcome; on failure the monitor is (and stays) off and its hold is released.
 *  - disable() is idempotent and only drops this adapter's hold, never a capture a broadcast or mic test uses.
 *  - setVolume(0..1) applies the monitor level immediately (separate from the Monitor's program volume).
 *  - setOutputDevice(id) re-routes a running monitor; on failure the monitor stops and reports `error`.
 *  - subscribe() fires on every status change, including stops the engine decides on its own (output failed,
 *    microphone unplugged).
 */
import type { BroadcastAudioEngine, MonitorEnableResult } from "../audio/broadcastAudioEngine";
import { getBroadcastEngine } from "../audio/broadcastAudioEngine";
import { describeCaptureError } from "../liveMicBroadcast";

export type MicMonitorStatus =
  | { state: "off" }
  | { state: "starting" }
  | { state: "on" }
  /** The feature can't run here (no Web Audio / capture support). */
  | { state: "unavailable"; reason: string }
  /** It was on (or starting) and failed: permission denied, device gone, sink switch failed. */
  | { state: "error"; reason: string };

export type MicMonitorResult = { ok: true } | { ok: false; reason: string };

export interface MicMonitorAdapter {
  enable(outputDeviceId: string): Promise<MicMonitorResult>;
  disable(): void;
  setVolume(volume: number): void;
  setOutputDevice(outputDeviceId: string): Promise<MicMonitorResult>;
  getStatus(): MicMonitorStatus;
  subscribe(listener: (status: MicMonitorStatus) => void): () => void;
}

/** This adapter's hold on the engine's capture (the live-mic store uses MIC_HOLDER = "live-mic"). */
export const MIC_MONITOR_HOLDER = "monitor";

/** The part of BroadcastAudioEngine the adapter uses (narrow, so tests can fake it). */
export type MicMonitorEngine = Pick<
  BroadcastAudioEngine,
  "acquireInput" | "releaseHold" | "setMonitorEnabled" | "setMonitorVolume" | "setOutputDevice" | "on" | "getSnapshot"
> & { readonly inputError: Error | null };

const OUTPUT_FAILED = "Couldn't play on the selected output device.";
const CANCELLED = "Cancelled.";

function enableFailure(result: MonitorEnableResult): string {
  switch (result) {
    case "output-failed":
      return OUTPUT_FAILED;
    case "suspended":
      return "The browser didn't allow audio playback -- click the switch again.";
    default:
      return `The headphone monitor didn't start (${result}).`;
  }
}

export function createMicMonitorAdapter(getEngine: () => MicMonitorEngine): MicMonitorAdapter {
  let status: MicMonitorStatus = { state: "off" };
  let volume = 0.8;
  /** Bumped by every enable/disable/stop: an older enable() that resolves late must not touch the newer state. */
  let token = 0;
  /** Why the engine stopped the monitor by itself, for an enable() that it superseded. */
  let lastStopReason: string | null = null;
  let wired: MicMonitorEngine | null = null;
  const listeners = new Set<(status: MicMonitorStatus) => void>();

  const setStatus = (next: MicMonitorStatus) => {
    status = next;
    listeners.forEach((l) => l(next));
  };
  const active = () => status.state === "on" || status.state === "starting";

  /** Monitor off, hold dropped. Safe to call repeatedly. */
  function release(engine: MicMonitorEngine): void {
    token++;
    if (engine.getSnapshot().monitorEnabled) void engine.setMonitorEnabled(false);
    engine.releaseHold(MIC_MONITOR_HOLDER);
  }

  function fail(engine: MicMonitorEngine, reason: string): void {
    release(engine);
    setStatus({ state: "error", reason });
  }

  /** Stops the engine decides on its own: output lost, microphone unplugged, the monitor can't play this input. */
  function wire(engine: MicMonitorEngine): void {
    if (wired === engine) return;
    wired = engine;
    engine.on("monitor", (detail) => {
      if (detail.active) return; // a high-latency (Bluetooth) notice: nothing to stop
      const reason =
        detail.reason === "output"
          ? OUTPUT_FAILED
          : detail.reason === "device"
            ? "The output device stopped working."
            : detail.error.message;
      lastStopReason = reason;
      if (active()) fail(engine, `Stopped hearing your mic: ${reason}`);
    });
    engine.on("input", (detail) => {
      if (detail.error?.name === "TrackEndedError" && active()) {
        fail(engine, "Stopped hearing your mic: the microphone stopped delivering audio (disconnected?).");
      }
    });
  }

  return {
    async enable(outputDeviceId) {
      if (active()) return { ok: true };
      let engine: MicMonitorEngine;
      try {
        engine = getEngine();
      } catch (err) {
        const reason = err instanceof Error ? err.message : "This browser can't play your microphone.";
        setStatus({ state: "unavailable", reason });
        return { ok: false, reason };
      }
      wire(engine);
      const mine = ++token;
      lastStopReason = null;
      setStatus({ state: "starting" });

      engine.setMonitorVolume(volume);
      // Sets the output the monitor context is created on; setMonitorEnabled applies (and reports) the routing.
      if (engine.getSnapshot().outputDeviceId !== outputDeviceId) void engine.setOutputDevice(outputDeviceId).catch(() => {});
      // Both start inside the click: the monitor context is created synchronously, and the capture is opened -- or
      // joined, when a mic test or broadcast already has it -- under this adapter's own hold.
      const [result, inputOk] = await Promise.all([
        engine.setMonitorEnabled(true),
        engine.acquireInput(MIC_MONITOR_HOLDER),
      ]);
      if (mine !== token) {
        // disable() (or an engine stop, which already reported itself) won meanwhile.
        return status.state === "error" ? { ok: false, reason: status.reason } : { ok: false, reason: CANCELLED };
      }
      if (!inputOk) {
        const reason = describeCaptureError(engine.inputError);
        fail(engine, reason);
        return { ok: false, reason };
      }
      if (result !== "running") {
        if (result === "unsupported") {
          const reason = "This browser can't play your microphone back.";
          release(engine);
          setStatus({ state: "unavailable", reason });
          return { ok: false, reason };
        }
        const reason = result === "superseded" && lastStopReason ? lastStopReason : enableFailure(result);
        fail(engine, reason);
        return { ok: false, reason };
      }
      setStatus({ state: "on" });
      return { ok: true };
    },

    disable() {
      if (wired) release(wired);
      if (status.state !== "off") setStatus({ state: "off" });
    },

    setVolume(v) {
      volume = Math.min(1, Math.max(0, v));
      wired?.setMonitorVolume(volume);
    },

    async setOutputDevice(outputDeviceId) {
      // Off: the next enable() routes to the device it is given.
      if (!wired || !active()) return { ok: true };
      const engine = wired;
      const mine = token;
      try {
        await engine.setOutputDevice(outputDeviceId);
        return { ok: true };
      } catch {
        // The engine has stopped the monitor and said so with a "monitor" event (handled in wire()).
        if (mine === token && active()) fail(engine, `Stopped hearing your mic: ${OUTPUT_FAILED}`);
        return { ok: false, reason: OUTPUT_FAILED };
      }
    },

    getStatus: () => status,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const micMonitorAdapter: MicMonitorAdapter = createMicMonitorAdapter(getBroadcastEngine);
