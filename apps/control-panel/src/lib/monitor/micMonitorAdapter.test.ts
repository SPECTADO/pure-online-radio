// Unit tests for the "Hear my mic" adapter against a fake engine (the engine itself, holds included, is covered by
// audio/broadcastAudioEngine.test.ts).
import { describe, expect, it, vi } from "vitest";
import type { BroadcastEngineEventMap, MonitorEnableResult } from "../audio/broadcastAudioEngine";
import { MIC_MONITOR_HOLDER, createMicMonitorAdapter, type MicMonitorEngine, type MicMonitorStatus } from "./micMonitorAdapter";

type Listener = (detail: never) => void;

function fakeEngine(opts: { enable?: () => Promise<MonitorEnableResult>; acquire?: () => Promise<boolean> } = {}) {
  const listeners = new Map<string, Set<Listener>>();
  const state = { monitorEnabled: false, outputDeviceId: "", volume: 0, holds: new Set<string>() };
  const calls: string[] = [];
  let outputOk = true;
  const engine = {
    inputError: null as Error | null,
    acquireInput: vi.fn(async (holder: string) => {
      calls.push(`acquire:${holder}`);
      state.holds.add(holder);
      return opts.acquire ? opts.acquire() : true;
    }),
    releaseHold: vi.fn((holder: string) => {
      calls.push(`release:${holder}`);
      state.holds.delete(holder);
    }),
    setMonitorEnabled: vi.fn(async (enabled: boolean) => {
      calls.push(`monitor:${enabled}`);
      state.monitorEnabled = enabled;
      if (!enabled) return "running";
      const result = opts.enable ? await opts.enable() : "running";
      if (result !== "running") state.monitorEnabled = false;
      return result;
    }),
    setMonitorVolume: vi.fn((v: number) => {
      state.volume = v;
    }),
    setOutputDevice: vi.fn(async (id: string) => {
      calls.push(`output:${id}`);
      state.outputDeviceId = id;
      if (!outputOk) {
        state.monitorEnabled = false;
        emit("monitor", { active: false, error: new Error("gone"), reason: "output" });
        throw new Error("gone");
      }
    }),
    on: vi.fn(<K extends keyof BroadcastEngineEventMap>(type: K, fn: (d: BroadcastEngineEventMap[K]) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn as Listener);
      listeners.set(type, set);
      return () => set.delete(fn as Listener);
    }),
    getSnapshot: () => ({ monitorEnabled: state.monitorEnabled, outputDeviceId: state.outputDeviceId }),
  };
  function emit<K extends keyof BroadcastEngineEventMap>(type: K, detail: BroadcastEngineEventMap[K]) {
    listeners.get(type)?.forEach((fn) => (fn as (d: BroadcastEngineEventMap[K]) => void)(detail));
  }
  return {
    engine: engine as unknown as MicMonitorEngine,
    state,
    calls,
    emit,
    failOutput: () => {
      outputOk = false;
    },
  };
}

function track(adapter: ReturnType<typeof createMicMonitorAdapter>) {
  const seen: MicMonitorStatus["state"][] = [];
  adapter.subscribe((s) => seen.push(s.state));
  return seen;
}

describe("micMonitorAdapter", () => {
  it("enables the engine monitor in the click and holds the capture under its own name", async () => {
    const f = fakeEngine();
    const adapter = createMicMonitorAdapter(() => f.engine);
    const seen = track(adapter);
    adapter.setVolume(0.5);
    const pending = adapter.enable("");
    // Synchronous part of the click: monitor context and capture are both requested before any await.
    expect(f.calls).toEqual(["monitor:true", `acquire:${MIC_MONITOR_HOLDER}`]);
    expect(await pending).toEqual({ ok: true });
    expect(adapter.getStatus()).toEqual({ state: "on" });
    expect(seen).toEqual(["starting", "on"]);
    expect(f.state.volume).toBe(0.5);
    expect(f.state.holds.has(MIC_MONITOR_HOLDER)).toBe(true);
  });

  it("routes to the requested output before enabling", async () => {
    const f = fakeEngine();
    const adapter = createMicMonitorAdapter(() => f.engine);
    await adapter.enable("headphones");
    expect(f.calls[0]).toBe("output:headphones");
    expect(f.calls[1]).toBe("monitor:true");
  });

  it("disable() turns the monitor off and drops only its own hold", async () => {
    const f = fakeEngine();
    f.state.holds.add("live-mic");
    const adapter = createMicMonitorAdapter(() => f.engine);
    await adapter.enable("");
    adapter.disable();
    adapter.disable(); // idempotent
    expect(adapter.getStatus()).toEqual({ state: "off" });
    expect(f.state.monitorEnabled).toBe(false);
    expect([...f.state.holds]).toEqual(["live-mic"]);
  });

  it("a capture failure reports an error and releases the hold", async () => {
    const f = fakeEngine({ acquire: async () => false });
    const adapter = createMicMonitorAdapter(() => f.engine);
    const result = await adapter.enable("");
    expect(result.ok).toBe(false);
    expect(adapter.getStatus().state).toBe("error");
    expect(f.state.holds.size).toBe(0);
    expect(f.state.monitorEnabled).toBe(false);
  });

  it("a monitor that does not start (output failed, suspended) is off, never playing elsewhere", async () => {
    for (const outcome of ["output-failed", "suspended"] as const) {
      const f = fakeEngine({ enable: async () => outcome });
      const adapter = createMicMonitorAdapter(() => f.engine);
      const result = await adapter.enable("headphones");
      expect(result.ok).toBe(false);
      expect(adapter.getStatus().state).toBe("error");
      expect(f.state.holds.size).toBe(0);
      expect(f.state.monitorEnabled).toBe(false);
    }
  });

  it("no Web Audio: unavailable", async () => {
    const f = fakeEngine({ enable: async () => "unsupported" });
    const adapter = createMicMonitorAdapter(() => f.engine);
    await adapter.enable("");
    expect(adapter.getStatus().state).toBe("unavailable");
    expect(f.state.holds.size).toBe(0);
  });

  it("disable() while starting wins over the late enable", async () => {
    let resolveEnable!: (r: MonitorEnableResult) => void;
    const f = fakeEngine({ enable: () => new Promise((r) => (resolveEnable = r)) });
    const adapter = createMicMonitorAdapter(() => f.engine);
    const pending = adapter.enable("");
    adapter.disable();
    resolveEnable("running");
    expect((await pending).ok).toBe(false);
    expect(adapter.getStatus()).toEqual({ state: "off" });
    expect(f.state.holds.size).toBe(0);
  });

  it("an output switch that fails stops the monitor with an error", async () => {
    const f = fakeEngine();
    const adapter = createMicMonitorAdapter(() => f.engine);
    await adapter.enable("");
    f.failOutput();
    const result = await adapter.setOutputDevice("gone-device");
    expect(result.ok).toBe(false);
    expect(adapter.getStatus().state).toBe("error");
    expect(f.state.holds.size).toBe(0);
  });

  it("stops by itself when the engine stops the monitor or the microphone is unplugged", async () => {
    const f = fakeEngine();
    const adapter = createMicMonitorAdapter(() => f.engine);
    await adapter.enable("");
    f.emit("monitor", { active: true, latency: 0.3 }); // high-latency notice: keeps running
    expect(adapter.getStatus().state).toBe("on");
    f.emit("monitor", { active: false, error: new Error("x"), reason: "device" });
    expect(adapter.getStatus().state).toBe("error");
    expect(f.state.holds.size).toBe(0);

    await adapter.enable("");
    const ended = new Error("Microphone track ended");
    ended.name = "TrackEndedError";
    f.emit("input", { deviceId: "", active: false, muted: false, error: ended, settings: null, fellBack: false });
    expect(adapter.getStatus().state).toBe("error");
  });

  it("setOutputDevice while off does nothing (the next enable routes)", async () => {
    const f = fakeEngine();
    const adapter = createMicMonitorAdapter(() => f.engine);
    expect(await adapter.setOutputDevice("x")).toEqual({ ok: true });
    expect(f.calls).toEqual([]);
  });
});
