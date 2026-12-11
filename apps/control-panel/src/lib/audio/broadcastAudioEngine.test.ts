// Unit tests for BroadcastAudioEngine with fake Web Audio / getUserMedia (ported from LiveSport's
// BroadcastAudioEngine.test.mjs, plus the radio's insert, holds and snapshot).
import {
  WEBKIT_CAPTURE_WARMUP_MS,
  captureWarmupMsFor,
  isWebKitUserAgent,
  waitForCaptureWarmup,
} from "./captureConstraints";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BroadcastAudioEngine as Engine } from "./broadcastAudioEngine";

// ---------------------------------------------------------------- fakes
class FakeParam {
  targets: Array<{ value: number; time: number; tc: number }> = [];
  constructor(public value: number) {}
  setTargetAtTime(value: number, time: number, tc: number) {
    this.targets.push({ value, time, tc });
    this.value = value;
  }
  cancelScheduledValues() {}
}

class FakeNode {
  connections: unknown[] = [];
  gain?: FakeParam;
  stream?: FakeStream;
  channelCount = 2;
  channelCountMode = "max";
  channelInterpretation = "speakers";
  constructor(readonly ctx: FakeAudioContext) {}
  connect<T>(target: T): T {
    this.connections.push(target);
    return target;
  }
  disconnect(target?: unknown) {
    this.connections = target ? this.connections.filter((c) => c !== target) : [];
  }
}

class FakeTrack {
  kind = "audio";
  readyState = "live";
  muted = false;
  settings: Record<string, unknown>;
  applyConstraintsCalls: Array<Record<string, unknown>> = [];
  applyConstraintsEffective = false; // Chromium: processing does not change in place
  onended: (() => void) | null = null;
  onmute: (() => void) | null = null;
  onunmute: (() => void) | null = null;
  constructor(
    readonly label = "Mic",
    settings: Record<string, unknown> = {},
  ) {
    this.settings = {
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
      sampleRate: 48000,
      channelCount: 1,
      ...settings,
    };
  }
  getSettings() {
    return { ...this.settings };
  }
  async applyConstraints(c: Record<string, unknown>) {
    this.applyConstraintsCalls.push(c);
    const ns = c.noiseSuppression as { exact?: boolean } | boolean | undefined;
    if (this.applyConstraintsEffective && ns) {
      this.settings.noiseSuppression = typeof ns === "object" ? ns.exact : ns;
    }
  }
  stop() {
    this.readyState = "ended";
  }
}

class FakeStream {
  constructor(readonly track: FakeTrack) {}
  getAudioTracks() {
    return [this.track];
  }
  getTracks() {
    return [this.track];
  }
}

class FakeWorkletNode extends FakeNode {
  static instances: FakeWorkletNode[] = [];
  port = { onmessage: null as ((event: { data: { peak: number } }) => void) | null };
  constructor(
    ctx: FakeAudioContext,
    readonly name: string,
    readonly options: unknown,
  ) {
    super(ctx);
    FakeWorkletNode.instances.push(this);
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  static initialState = "running";
  static resumeMode = "resolve";
  static sourceThrowsOnceFor: number | null = null;
  static outputLatency = 0.02;
  static setSinkIdGate: Promise<void> | null = null;
  static addModuleGate: Promise<void> | null = null;

  sampleRate: number;
  state: string;
  currentTime = 0;
  onstatechange: (() => void) | null = null;
  onerror: ((event: { error?: Error }) => void) | null = null;
  baseLatency = 0.01;
  outputLatency: number;
  resumeMode: string;
  closed = false;
  sourceCount = 0;
  destination: FakeNode;
  sinkId: string;
  sinkIds: string[] = [];
  modules: string[] = [];
  audioWorklet = {
    addModule: async (url: string) => {
      if (FakeAudioContext.addModuleGate) await FakeAudioContext.addModuleGate;
      this.modules.push(url);
    },
  };

  constructor(readonly options?: { sampleRate?: number; sinkId?: string; latencyHint?: string }) {
    FakeAudioContext.instances.push(this);
    this.sampleRate = options?.sampleRate || 44100;
    this.state = FakeAudioContext.initialState;
    this.outputLatency = FakeAudioContext.outputLatency;
    this.resumeMode = FakeAudioContext.resumeMode;
    this.destination = new FakeNode(this);
    if (options?.sinkId === "missing-output") {
      const err = new Error("no such device");
      err.name = "NotFoundError";
      throw err;
    }
    this.sinkId = options?.sinkId || "";
  }
  async setSinkId(id: string) {
    if (FakeAudioContext.setSinkIdGate) await FakeAudioContext.setSinkIdGate;
    if (id === "missing-output") {
      const err = new Error("no such device");
      err.name = "NotFoundError";
      throw err;
    }
    this.sinkId = id;
    this.sinkIds.push(id);
  }
  createGain() {
    const node = new FakeNode(this);
    node.gain = new FakeParam(1);
    return node;
  }
  createBiquadFilter() {
    const node = new FakeNode(this) as FakeNode & { type: string; frequency: FakeParam };
    node.type = "lowpass";
    node.frequency = new FakeParam(350);
    return node;
  }
  createDynamicsCompressor() {
    const node = new FakeNode(this) as FakeNode & Record<string, FakeParam>;
    for (const p of ["threshold", "knee", "ratio", "attack", "release"]) node[p] = new FakeParam(0);
    return node;
  }
  createMediaStreamSource(stream: FakeStream) {
    this.sourceCount++;
    if (FakeAudioContext.sourceThrowsOnceFor && this.sampleRate === FakeAudioContext.sourceThrowsOnceFor) {
      FakeAudioContext.sourceThrowsOnceFor = null;
      const err = new Error("different sample-rate");
      err.name = "NotSupportedError";
      throw err;
    }
    const node = new FakeNode(this);
    node.stream = stream;
    return node;
  }
  createMediaStreamDestination() {
    const node = new FakeNode(this);
    node.stream = new FakeStream(new FakeTrack("dest"));
    return node;
  }
  async resume() {
    if (this.resumeMode === "hang") return new Promise(() => {});
    this.state = "running";
    this.onstatechange?.();
  }
  async close() {
    this.closed = true;
    this.state = "closed";
  }
}

class FakeAudioElement {
  paused = true;
  srcObject: unknown = null;
  sinkIds: string[] = [];
  autoplay = true;
  playsInline = false;
  volume = 1;
  async play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
  async setSinkId(id: string) {
    if (id === "missing-output") {
      const err = new Error("no such device");
      err.name = "NotFoundError";
      throw err;
    }
    this.sinkIds.push(id);
  }
}

type GumHandler = (constraints: { audio: Record<string, unknown> }) => Promise<FakeStream>;
const gum = {
  calls: [] as Array<{ audio: Record<string, unknown> }>,
  queue: [] as GumHandler[],
  async getUserMedia(constraints: { audio: Record<string, unknown> }) {
    gum.calls.push(constraints);
    const next = gum.queue.shift();
    if (next) return next(constraints);
    return new FakeStream(new FakeTrack("Default mic"));
  },
};

const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const fakeWindow = { AudioContext: FakeAudioContext as unknown };

let BroadcastAudioEngine: typeof Engine;
let buildCaptureConstraints: typeof import("./broadcastAudioEngine").buildCaptureConstraints;

beforeAll(async () => {
  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("document", { createElement: () => new FakeAudioElement() });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: (c: { audio: Record<string, unknown> }) => gum.getUserMedia(c) } });
  vi.stubGlobal(
    "HTMLMediaElement",
    class {
      setSinkId() {}
    },
  );
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  ({ BroadcastAudioEngine, buildCaptureConstraints } = await import("./broadcastAudioEngine"));
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const events = <K extends "input" | "state" | "output" | "monitor" | "level">(engine: Engine, type: K) => {
  const list: Array<import("./broadcastAudioEngine").BroadcastEngineEventMap[K]> = [];
  engine.on(type, (detail) => list.push(detail));
  return list;
};
// The fakes stand in for the real nodes; the tests read their recorded state.
const fake = <T = FakeNode>(node: unknown) => node as T;
const make = () => new BroadcastAudioEngine({ limiterUrl: "limiter.js" });

beforeEach(() => {
  gum.calls = [];
  gum.queue = [];
  FakeAudioContext.instances = [];
  FakeAudioContext.initialState = "running";
  FakeAudioContext.resumeMode = "resolve";
  FakeAudioContext.sourceThrowsOnceFor = null;
  FakeAudioContext.outputLatency = 0.02;
  FakeAudioContext.setSinkIdGate = null;
  FakeAudioContext.addModuleGate = null;
  FakeWorkletNode.instances = [];
  fakeWindow.AudioContext = FakeAudioContext;
});

// ---------------------------------------------------------------- tests (LiveSport port)
describe("BroadcastAudioEngine: capture", () => {
  it("capture constraints: AEC and AGC off, exact device, NS off by default and as asked, default device for ''", () => {
    expect(buildCaptureConstraints("dev-1").audio.noiseSuppression).toBe(false);
    const c = buildCaptureConstraints("dev-1", { noiseSuppression: false }).audio;
    expect(c.echoCancellation).toBe(false);
    expect(c.autoGainControl).toBe(false);
    expect(c.noiseSuppression).toBe(false);
    expect(c.deviceId).toEqual({ exact: "dev-1" });
    expect(buildCaptureConstraints("").audio.deviceId).toBeUndefined();
  });

  it("setInputDevice opens the microphone once and reports it active", async () => {
    const engine = make();
    const inputs = events(engine, "input");
    const ok = await engine.setInputDevice("dev-1");
    expect(ok).toBe(true);
    expect(gum.calls).toHaveLength(1);
    expect(engine.hasInput).toBe(true);
    expect(inputs.at(-1)!.active).toBe(true);
    expect(inputs.at(-1)!.settings!.echoCancellation).toBe(false);
    expect(engine.getInputSettings()!.noiseSuppression).toBe(false);
  });

  it("a device switch that fails keeps the previous microphone running", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    const first = engine.capture!.track;
    gum.queue.push(async () => {
      const err = new Error("busy");
      err.name = "NotReadableError";
      throw err;
    });
    const inputs = events(engine, "input");
    const ok = await engine.setInputDevice("dev-2");
    expect(ok).toBe(false);
    expect(engine.hasInput).toBe(true);
    expect(engine.capture!.track).toBe(first);
    expect(first.readyState).toBe("live");
    expect(inputs.at(-1)!.error!.name).toBe("NotReadableError");
    expect(inputs.at(-1)!.active).toBe(true);
  });

  it("a failed switch goes back to the live microphone: joining the capture afterwards never retries the failed device", async () => {
    const engine = make();
    expect(await engine.acquireInput("test", "dev-1")).toBe(true);
    const first = engine.capture!.track;
    const busy = async () => {
      const err = new Error("busy");
      err.name = "NotReadableError";
      throw err;
    };
    gum.queue.push(busy);
    expect(await engine.setInputDevice("dev-2")).toBe(false);
    expect(engine.deviceId).toBe("dev-1");
    // Going on air / "hear my mic" join the open capture; dev-2 is still busy and must not be asked for again.
    const callsBefore = gum.calls.length;
    gum.queue.push(busy);
    expect(await engine.acquireInput("on-air")).toBe(true);
    expect(await engine.acquireInput("monitor", engine.deviceId)).toBe(true);
    expect(gum.calls.length).toBe(callsBefore);
    expect(engine.capture!.track).toBe(first);
    expect(first.readyState).toBe("live");
  });

  it("generation guard: a late result of a superseded request is discarded", async () => {
    const engine = make();
    const a = deferred<FakeStream>();
    const trackA = new FakeTrack("A");
    const trackB = new FakeTrack("B");
    gum.queue.push(() => a.promise);
    gum.queue.push(async () => new FakeStream(trackB));
    const pa = engine.setInputDevice("dev-a");
    const pb = engine.setInputDevice("dev-b");
    await pb;
    a.resolve(new FakeStream(trackA));
    expect(await pa).toBe(false);
    await tick();
    expect(fake<FakeTrack>(engine.capture!.track)).toBe(trackB);
    expect(trackA.readyState).toBe("ended");
    expect(trackB.readyState).toBe("live");
  });

  it("switching devices crossfades and releases the old capture afterwards", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    const old = engine.capture!;
    await engine.setInputDevice("dev-2");
    expect(engine.capture).not.toBe(old);
    expect(fake(engine.capture!.fader).gain!.targets.at(-1)!.value).toBe(1);
    expect(fake(old.fader).gain!.targets.at(-1)!.value).toBe(0);
    expect(old.track.readyState).toBe("live");
    await wait(120);
    expect(old.track.readyState).toBe("ended");
  });

  it("a track that ends makes the input inactive with a TrackEndedError", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    const inputs = events(engine, "input");
    const track = fake<FakeTrack>(engine.capture!.track);
    track.readyState = "ended";
    track.onended!();
    expect(engine.hasInput).toBe(false);
    expect(inputs.at(-1)!.active).toBe(false);
    expect(inputs.at(-1)!.error!.name).toBe("TrackEndedError");
  });

  it("volume (0..4) and mute are ramped on the shared mic gain", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    const gain = fake(engine.micGain).gain!;
    engine.setMicVolume(0.5);
    expect(gain.targets.at(-1)!.value).toBe(0.5);
    engine.setMuted(true);
    expect(gain.targets.at(-1)!.value).toBe(0);
    engine.setMuted(false);
    expect(gain.targets.at(-1)!.value).toBe(0.5);
    engine.setMicVolume(3);
    expect(gain.targets.at(-1)!.value).toBe(3);
    engine.setMicVolume(7); // clamped
    expect(gain.targets.at(-1)!.value).toBe(4);
  });

  it("noise suppression: verified after applyConstraints and the device is re-opened when it did not change", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    const first = fake<FakeTrack>(engine.capture!.track);
    gum.queue.push(async (c) => {
      expect(first.readyState).toBe("ended");
      return new FakeStream(new FakeTrack("Mic", { noiseSuppression: c.audio.noiseSuppression }));
    });
    await engine.setNoiseSuppression(true);
    expect(first.applyConstraintsCalls).toHaveLength(1);
    const applied = first.applyConstraintsCalls[0]!;
    expect(applied.noiseSuppression).toEqual({ exact: true });
    expect(applied.echoCancellation).toBe(false);
    expect(applied.autoGainControl).toBe(false);
    expect(gum.calls).toHaveLength(2);
    expect(gum.calls[1]!.audio.noiseSuppression).toBe(true);
    expect(engine.getInputSettings()!.noiseSuppression).toBe(true);
    expect(engine.hasInput).toBe(true);
  });

  it("noise suppression: a device switch during the re-open wins", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    const reopen = deferred<FakeStream>();
    gum.queue.push(() => reopen.promise);
    const trackB = new FakeTrack("B", { noiseSuppression: true });
    gum.queue.push(async () => new FakeStream(trackB));
    const ns = engine.setNoiseSuppression(true);
    await tick();
    await engine.setInputDevice("dev-2");
    const late = new FakeTrack("late");
    reopen.resolve(new FakeStream(late));
    await ns;
    expect(fake<FakeTrack>(engine.capture!.track)).toBe(trackB);
    expect(late.readyState).toBe("ended");
  });

  it("noise suppression: no re-open when the browser applies it in place", async () => {
    const engine = make();
    const track = new FakeTrack("Mic");
    track.applyConstraintsEffective = true;
    gum.queue.push(async () => new FakeStream(track));
    await engine.setInputDevice("dev-1");
    await engine.setNoiseSuppression(true);
    expect(gum.calls).toHaveLength(1);
    expect(engine.getInputSettings()!.noiseSuppression).toBe(true);
  });

  it("noise suppression: a toggle back while an in-place apply is pending settles on the latest value", async () => {
    const engine = make();
    const track = new FakeTrack("Mic");
    track.applyConstraintsEffective = true;
    const gate = deferred();
    const original = track.applyConstraints.bind(track);
    track.applyConstraints = async (c) => {
      await gate.promise;
      return original(c);
    };
    gum.queue.push(async () => new FakeStream(track));
    await engine.setInputDevice("dev-1");
    const first = engine.setNoiseSuppression(true);
    await tick();
    engine.noiseSuppression = false; // toggled back while the first apply is pending
    gate.resolve();
    await first;
    await tick();
    expect(engine.getInputSettings()!.noiseSuppression).toBe(false);
    expect(gum.calls).toHaveLength(1);
  });

  it("Firefox: a sample-rate mismatch rebuilds the context at the device rate", async () => {
    FakeAudioContext.sourceThrowsOnceFor = 48000;
    const engine = make();
    const ok = await engine.setInputDevice("dev-1");
    expect(ok).toBe(true);
    expect(FakeAudioContext.instances).toHaveLength(2);
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
    expect(fake<FakeAudioContext>(engine.context).options!.sampleRate).toBeUndefined();
    expect(engine.hasInput).toBe(true);
    expect(await engine.ensureInsertReady()).toBe(true);
  });

  it("setInputDevice on the live device is a no-op (also when the browser reports no NS setting)", async () => {
    const engine = make();
    const track = new FakeTrack("Mic", { noiseSuppression: undefined });
    gum.queue.push(async () => new FakeStream(track));
    await engine.setInputDevice("dev-1");
    expect(await engine.setInputDevice("dev-1")).toBe(true);
    expect(gum.calls).toHaveLength(1);
    expect(fake<FakeTrack>(engine.capture!.track)).toBe(track);
  });

  it("close() releases everything and the engine can be used again", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    const track = engine.capture!.track;
    const tap = engine.createIngestTap();
    const ctx = fake<FakeAudioContext>(engine.context);
    await engine.setMonitorEnabled(true);
    const monitor = fake<FakeAudioContext>(engine.monitorCtx);
    await engine.close();
    expect(track.readyState).toBe("ended");
    expect(ctx.closed).toBe(true);
    expect(monitor.closed).toBe(true);
    expect(engine.monitorCtx).toBeNull();
    expect(engine.taps.size).toBe(0);
    expect(engine.contextState).toBe("closed");
    tap.release(); // already released: must not throw
    expect(await engine.setInputDevice("dev-2")).toBe(true);
    expect(fake(engine.context)).not.toBe(ctx);
    expect(engine.hasInput).toBe(true);
  });

  it("close() while a getUserMedia request is pending stops the late stream", async () => {
    const engine = make();
    const d = deferred<FakeStream>();
    gum.queue.push(() => d.promise);
    const p = engine.setInputDevice("dev-1");
    await engine.close();
    const late = new FakeTrack("late");
    d.resolve(new FakeStream(late));
    expect(await p).toBe(false);
    expect(late.readyState).toBe("ended");
    expect(engine.hasInput).toBe(false);
  });
});

describe("BroadcastAudioEngine: monitor", () => {
  it("its own context plays straight to the destination; the ingest context is never re-routed", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    const ingest = fake<FakeAudioContext>(engine.context);
    engine.setMonitorVolume(0.4);
    expect(engine.monitorCtx).toBeNull();
    expect(await engine.setMonitorEnabled(true)).toBe("running");
    const monitor = fake<FakeAudioContext>(engine.monitorCtx);
    expect(monitor).not.toBe(ingest);
    expect(monitor.options!.sampleRate).toBeUndefined();
    expect(monitor.options!.latencyHint).toBe("interactive");
    expect(fake(engine.monitorGain).connections).toContain(monitor.destination);
    expect(engine.monitorElement).toBeNull();
    expect(fake(engine.capture!.monitor!.source).stream).toBe(engine.capture!.stream);
    expect(gum.calls).toHaveLength(1);
    expect(fake(engine.monitorGain).gain!.targets.at(-1)!.value).toBe(0.4);

    const firstSource = engine.capture!.monitor!.source;
    await engine.setOutputDevice("headphones-1");
    expect(monitor.sinkIds.at(-1)).toBe("headphones-1");
    expect(ingest.sinkIds).toEqual([]);
    expect(engine.capture!.monitor!.source).not.toBe(firstSource);
    expect(fake(firstSource).connections).toEqual([]);

    await engine.setMonitorEnabled(false);
    expect(fake(engine.monitorGain).gain!.targets.at(-1)!.value).toBe(0);
    expect(fake(engine.monitorCtx)).toBe(monitor);
  });

  it("a failed output switch while monitoring stops the monitor instead of keeping the old output", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    await engine.setMonitorEnabled(true);
    const monitor = fake<FakeAudioContext>(engine.monitorCtx);
    const monitorEvents = events(engine, "monitor");
    await expect(engine.setOutputDevice("missing-output")).rejects.toThrow();
    expect(engine.monitorEnabled).toBe(false);
    expect(engine.monitorCtx).toBeNull();
    expect(monitor.closed).toBe(true);
    expect(monitorEvents.at(-1)).toMatchObject({ active: false, reason: "output" });
  });

  it("an output change while the monitor is off drops the context; the next one opens on the new output", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    await engine.setMonitorEnabled(true);
    await engine.setMonitorEnabled(false);
    const old = fake<FakeAudioContext>(engine.monitorCtx);
    await engine.setOutputDevice("headphones-1");
    expect(engine.monitorCtx).toBeNull();
    expect(old.closed).toBe(true);
    expect(await engine.setMonitorEnabled(true)).toBe("running");
    expect(fake<FakeAudioContext>(engine.monitorCtx).options!.sinkId).toBe("headphones-1");
    expect(fake<FakeAudioContext>(engine.monitorCtx).sinkIds).toEqual([]);
  });

  it("the gain opens only once the selected output is applied", async () => {
    // A browser with AudioContext.setSinkId but without the constructor option.
    class NoCtorSinkContext extends FakeAudioContext {
      constructor(options: { sampleRate?: number; sinkId?: string; latencyHint?: string } = {}) {
        const { sinkId: _ignored, ...rest } = options;
        super(rest);
      }
    }
    fakeWindow.AudioContext = NoCtorSinkContext;
    const engine = make();
    await engine.setInputDevice("dev-1");
    await engine.setOutputDevice("headphones-1"); // stored until the monitor exists
    const gate = deferred();
    FakeAudioContext.setSinkIdGate = gate.promise;
    const pending = engine.setMonitorEnabled(true);
    await tick();
    engine.setMonitorVolume(0.8); // a slider move while the routing is pending
    expect(fake(engine.monitorGain).gain!.value).toBe(0);
    gate.resolve();
    expect(await pending).toBe("running");
    expect(fake<FakeAudioContext>(engine.monitorCtx).sinkIds.at(-1)).toBe("headphones-1");
    expect(fake(engine.monitorGain).gain!.value).toBe(0.8);
  });

  it("an output that cannot be applied is never replaced by the default output", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    await engine.setOutputDevice("missing-output");
    const monitorEvents = events(engine, "monitor");
    const state = await engine.setMonitorEnabled(true);
    expect(state).not.toBe("running");
    expect(engine.monitorEnabled).toBe(false);
    expect(engine.monitorCtx).toBeNull();
    expect(monitorEvents.at(-1)).toMatchObject({ active: false, reason: "output" });
    expect(FakeAudioContext.instances.at(-1)!.sinkId).toBe("");
    engine.setMonitorVolume(0.9);
    expect(engine.monitorGain).toBeNull();
  });

  it("mirrors volume, mute and voice processing, and crossfades a device switch", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    await engine.setMonitorEnabled(true);
    engine.setMicVolume(0.5);
    expect(fake(engine.monitorMicGain).gain!.targets.at(-1)!.value).toBe(0.5);
    engine.setMuted(true);
    expect(fake(engine.monitorMicGain).gain!.targets.at(-1)!.value).toBe(0);
    engine.setMuted(false);
    engine.setVoiceProcessing(false);
    expect(fake(engine.monitorVoice!.wet).gain!.targets.at(-1)!.value).toBe(0);
    expect(fake(engine.monitorVoice!.dry).gain!.targets.at(-1)!.value).toBe(1);

    const old = engine.capture!;
    const oldMonitor = old.monitor!;
    await engine.setInputDevice("dev-2");
    expect(fake(engine.capture!.monitor!.fader).gain!.targets.at(-1)!.value).toBe(1);
    expect(fake(oldMonitor.fader).gain!.targets.at(-1)!.value).toBe(0);
    expect(engine.capture!.monitor!.fader.channelCount).toBe(1);
    await wait(120);
    expect(old.monitor).toBeNull();
    expect(fake(oldMonitor.source).connections).toEqual([]);
  });

  it("without AudioContext.setSinkId a selected output uses a routed media element", async () => {
    class NoSinkContext extends FakeAudioContext {}
    (NoSinkContext.prototype as unknown as { setSinkId: unknown }).setSinkId = undefined;
    fakeWindow.AudioContext = NoSinkContext;
    const engine = make();
    await engine.setInputDevice("dev-1");
    engine.setMonitorVolume(0.5);
    expect(await engine.setMonitorEnabled(true)).toBe("running");
    expect(engine.monitorRoute).toBe("context");
    await engine.setOutputDevice("headphones-1");
    expect(engine.monitorRoute).toBe("element");
    const el = fake<FakeAudioElement>(engine.monitorElement);
    expect(el.sinkIds.at(-1)).toBe("headphones-1");
    expect(el.paused).toBe(false);
    expect(fake(engine.monitorGain).connections).not.toContain(fake<FakeAudioContext>(engine.monitorCtx).destination);
    expect(fake(engine.monitorGain).gain!.value).toBe(0.5);
    await engine.setOutputDevice("");
    expect(engine.monitorRoute).toBe("context");
    expect(engine.monitorElement).toBeNull();
  });

  it("a failing output device stops the monitor and leaves the ingest alone", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    await engine.setMonitorEnabled(true);
    const monitorEvents = events(engine, "monitor");
    const monitor = fake<FakeAudioContext>(engine.monitorCtx);
    monitor.onerror!({ error: new Error("device lost") });
    expect(engine.monitorCtx).toBeNull();
    expect(monitor.closed).toBe(true);
    expect(engine.monitorEnabled).toBe(false);
    expect(monitorEvents.at(-1)).toMatchObject({ active: false, reason: "device" });
    expect(fake<FakeAudioContext>(engine.context).closed).toBe(false);
    expect(engine.hasInput).toBe(true);
    expect(await engine.setMonitorEnabled(true)).toBe("running");
    expect(fake(engine.monitorCtx)).not.toBe(monitor);
  });

  it("Firefox sample-rate mismatch rebuilds the monitor context at the device rate", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1"); // ingest context at 48 kHz, track at 48 kHz
    FakeAudioContext.sourceThrowsOnceFor = 44100; // the monitor context's default rate
    expect(await engine.setMonitorEnabled(true)).toBe("running");
    expect(fake<FakeAudioContext>(engine.monitorCtx).options!.sampleRate).toBe(48000);
    expect(FakeAudioContext.instances[1]!.closed).toBe(true);
    expect(engine.capture!.monitor).toBeTruthy();
  });

  it("a high output latency (Bluetooth) is reported once the output settled", async () => {
    vi.useFakeTimers();
    try {
      FakeAudioContext.outputLatency = 0.25;
      const engine = make();
      await engine.setInputDevice("dev-1");
      const monitorEvents = events(engine, "monitor");
      await engine.setMonitorEnabled(true);
      await vi.advanceTimersByTimeAsync(1600);
      expect(monitorEvents).toHaveLength(1);
      expect(monitorEvents[0]).toMatchObject({ active: true });
      expect((monitorEvents[0] as { latency: number }).latency).toBeGreaterThan(0.15);
      expect(engine.getLatencyInfo().monitorOutputLatency).toBe(0.25);
      await engine.setMonitorEnabled(false);
      await engine.setMonitorEnabled(true);
      await vi.advanceTimersByTimeAsync(1600);
      expect(monitorEvents).toHaveLength(1);
      await engine.setOutputDevice("bt-headphones");
      await vi.advanceTimersByTimeAsync(1600);
      expect(monitorEvents).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("monitor on a suspended context that cannot resume reports 'suspended' instead of hanging", async () => {
    vi.useFakeTimers();
    try {
      FakeAudioContext.initialState = "suspended";
      FakeAudioContext.resumeMode = "hang";
      const engine = make();
      await engine.setInputDevice("dev-1");
      const pending = engine.setMonitorEnabled(true);
      await vi.advanceTimersByTimeAsync(1600);
      expect(await pending).toBe("suspended");
      expect(engine.monitorEnabled).toBe(false);
      expect(fake(engine.monitorGain).gain!.value).toBe(0);
      const running = engine.ensureRunning();
      await vi.advanceTimersByTimeAsync(1600);
      expect(await running).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("BroadcastAudioEngine: ingest", () => {
  it("ingest taps are independent per session and never stop the microphone", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    const tap1 = engine.createIngestTap();
    const tap2 = engine.createIngestTap();
    expect(tap1.stream).not.toBe(tap2.stream);
    expect(engine.taps.size).toBe(2);
    tap1.release();
    expect(engine.taps.size).toBe(1);
    expect(fake<FakeStream>(tap1.stream).track.readyState).toBe("ended");
    expect(engine.capture!.track.readyState).toBe("live");
    tap2.release();
    tap2.release(); // idempotent
    expect(engine.taps.size).toBe(0);
  });

  it("inserts the limiter between the mic gain and the taps once its module loaded, and forwards its peaks", async () => {
    const gate = deferred();
    FakeAudioContext.addModuleGate = gate.promise;
    const engine = make();
    await engine.setInputDevice("dev-1");
    const micGain = fake(engine.micGain);
    expect(micGain.connections).toContain(engine.ingestOut); // unlimited until the worklet is there
    const ready = engine.ensureInsertReady();
    gate.resolve();
    expect(await ready).toBe(true);
    const limiter = FakeWorkletNode.instances[0]!;
    expect(limiter.name).toBe("mic-limiter");
    expect(fake<FakeAudioContext>(engine.context).modules).toEqual(["limiter.js"]);
    expect(micGain.connections).toEqual([limiter]);
    expect(limiter.connections).toEqual([engine.ingestOut]);
    // The voice chain feeds the mic gain: fader -> bus -> (highpass -> compressor -> wet | dry) -> micGain.
    expect(fake(engine.capture!.fader).connections).toEqual([engine.voice!.input]);
    expect(fake(engine.voice!.wet).connections).toEqual([engine.micGain]);
    expect(fake(engine.voice!.dry).connections).toEqual([engine.micGain]);
    // Taps read the limited signal.
    engine.createIngestTap();
    expect(fake(engine.ingestOut).connections).toHaveLength(2); // the silent sink + the tap
    const levels = events(engine, "level");
    limiter.port.onmessage!({ data: { peak: 0.5 } });
    expect(levels).toEqual([{ peak: 0.5 }]);
  });

  it("voice processing crossfades the wet and dry paths", async () => {
    const engine = make();
    await engine.setInputDevice("dev-1");
    expect(fake(engine.voice!.wet).gain!.value).toBe(1);
    engine.setVoiceProcessing(false);
    expect(fake(engine.voice!.wet).gain!.targets.at(-1)!.value).toBe(0);
    expect(fake(engine.voice!.dry).gain!.targets.at(-1)!.value).toBe(1);
  });
});

describe("BroadcastAudioEngine: holds and fallback", () => {
  it("one capture for every holder; the last release closes it", async () => {
    const engine = make();
    const [a, b] = await Promise.all([engine.acquireInput("monitor"), engine.acquireInput("live-mic")]);
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(gum.calls).toHaveLength(1); // the second holder joined the pending open
    const track = engine.capture!.track;
    expect(engine.getSnapshot().holders).toEqual(["monitor", "live-mic"]);

    engine.releaseHold("live-mic"); // e.g. the broadcast stopped: the monitor still needs the mic
    expect(track.readyState).toBe("live");
    expect(await engine.acquireInput("live-mic")).toBe(true); // going on air again reuses the capture
    expect(gum.calls).toHaveLength(1);

    engine.releaseHold("monitor");
    expect(track.readyState).toBe("live");
    engine.releaseHold("live-mic");
    await tick();
    expect(track.readyState).toBe("ended");
    expect(engine.contextState).toBe("closed");
    expect(engine.getSnapshot().holders).toEqual([]);
  });

  it("Mic ready, the broadcast and the monitor share one capture; it closes only after the last of them", async () => {
    const engine = make();
    expect(await engine.acquireInput("mic-ready")).toBe(true);
    const track = engine.capture!.track;
    expect(await engine.acquireInput("live-mic", engine.deviceId)).toBe(true); // ON AIR joins the warm capture
    expect(await engine.acquireInput("monitor")).toBe(true);
    expect(gum.calls).toHaveLength(1);
    engine.releaseHold("live-mic"); // OFF AIR
    engine.releaseHold("monitor");
    expect(track.readyState).toBe("live"); // still ready
    engine.releaseHold("mic-ready"); // Release
    await tick();
    expect(track.readyState).toBe("ended");
    expect(engine.getSnapshot().holders).toEqual([]);
  });

  it("a release while the open is pending cancels it and stops the late stream", async () => {
    const engine = make();
    const d = deferred<FakeStream>();
    gum.queue.push(() => d.promise);
    const p = engine.acquireInput("monitor");
    engine.releaseHold("monitor");
    const late = new FakeTrack("late");
    d.resolve(new FakeStream(late));
    expect(await p).toBe(false);
    expect(late.readyState).toBe("ended");
  });

  it("a device change while a holder's open is pending: the holder gets the newer capture", async () => {
    const engine = make();
    const slow = deferred<FakeStream>();
    gum.queue.push(() => slow.promise);
    const trackB = new FakeTrack("B");
    gum.queue.push(async () => new FakeStream(trackB));
    const acquired = engine.acquireInput("monitor", "dev-a");
    const switched = engine.setInputDevice("dev-b");
    slow.resolve(new FakeStream(new FakeTrack("A")));
    expect(await switched).toBe(true);
    expect(await acquired).toBe(true);
    expect(fake<FakeTrack>(engine.capture!.track)).toBe(trackB);
  });

  it("a vanished remembered device falls back to the system default and says so", async () => {
    const engine = new BroadcastAudioEngine({ limiterUrl: "limiter.js", preferences: { deviceId: "gone" } });
    gum.queue.push(async () => {
      const err = new Error("gone");
      err.name = "OverconstrainedError";
      throw err;
    });
    const inputs = events(engine, "input");
    expect(await engine.acquireInput("live-mic")).toBe(true);
    expect(gum.calls[1]!.audio.deviceId).toBeUndefined();
    expect(engine.deviceFellBack).toBe(true);
    expect(engine.deviceId).toBe("");
    expect(inputs.at(-1)).toMatchObject({ active: true, fellBack: true });
  });

  it("subscribe() fires on state changes with a new immutable snapshot, not on level updates", async () => {
    const engine = make();
    const listener = vi.fn();
    const unsubscribe = engine.subscribe(listener);
    const before = engine.getSnapshot();
    engine.setMonitorVolume(0.6);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot()).not.toBe(before);
    expect(engine.getSnapshot().monitorVolume).toBe(0.6);
    engine.setMonitorVolume(0.6); // unchanged: no notification
    expect(listener).toHaveBeenCalledTimes(1);
    await engine.acquireInput("monitor");
    await engine.ensureInsertReady();
    expect(engine.getSnapshot()).toMatchObject({ hasInput: true, contextState: "running", holders: ["monitor"] });
    const calls = listener.mock.calls.length;
    FakeWorkletNode.instances[0]!.port.onmessage!({ data: { peak: 0.1 } });
    expect(listener).toHaveBeenCalledTimes(calls);
    unsubscribe();
    engine.setMonitorVolume(0.1);
    expect(listener).toHaveBeenCalledTimes(calls);
  });
});

// ---------------------------------------------------------------- Safari capture warm-up
describe("BroadcastAudioEngine: capture warm-up (Safari)", () => {
  const SAFARI =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15";
  const CHROME =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
  const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:150.0) Gecko/20100101 Firefox/150.0";
  const IOS_CHROME =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0 Mobile/15E148 Safari/604.1";

  it("only WebKit browsers (Safari, any iOS browser) get a warm-up", () => {
    expect(isWebKitUserAgent(SAFARI)).toBe(true);
    expect(isWebKitUserAgent(IOS_CHROME)).toBe(true);
    expect(isWebKitUserAgent(CHROME)).toBe(false);
    expect(isWebKitUserAgent(FIREFOX)).toBe(false);
    expect(captureWarmupMsFor(SAFARI)).toBe(WEBKIT_CAPTURE_WARMUP_MS);
    expect(captureWarmupMsFor(CHROME)).toBe(0);
    expect(WEBKIT_CAPTURE_WARMUP_MS).toBeGreaterThan(4_990); // last measured switch: gUM + 4.99 s
  });

  it("counts from each capture's own getUserMedia; 0 without a capture or without a warm-up", async () => {
    const engine = new BroadcastAudioEngine({ limiterUrl: "limiter.js", captureWarmupMs: 5_500 });
    expect(engine.captureWarmupRemainingMs()).toBe(0);
    await engine.setInputDevice("dev-1");
    const openedAt = engine.capture!.openedAt;
    expect(engine.captureWarmupRemainingMs(openedAt)).toBeCloseTo(5_500, 3); // openedAt is a fractional performance.now(): no exact equality
    expect(engine.captureWarmupRemainingMs(openedAt + 2_000)).toBeCloseTo(3_500, 3);
    expect(engine.captureWarmupRemainingMs(openedAt + 6_000)).toBe(0);
    // A device switch opens a new capture: its warm-up starts over.
    await wait(5);
    await engine.setInputDevice("dev-2");
    expect(engine.capture!.openedAt).toBeGreaterThan(openedAt);
    expect(engine.captureWarmupRemainingMs(openedAt + 5_500)).toBeGreaterThan(0);

    const chrome = new BroadcastAudioEngine({ limiterUrl: "limiter.js", captureWarmupMs: 0 });
    await chrome.setInputDevice("dev-1");
    expect(chrome.captureWarmupRemainingMs(chrome.capture!.openedAt)).toBe(0);
  });

  it("waitForCaptureWarmup waits out the remaining warm-up (re-checking after a device switch) and can be cancelled", async () => {
    const slept: number[] = [];
    let remaining = [3_000, 1_200, 0];
    const flags: boolean[] = [];
    const engine = { captureWarmupRemainingMs: () => remaining.shift() ?? 0 };
    const sleep = async (ms: number) => void slept.push(ms);
    expect(await waitForCaptureWarmup(engine, () => false, (w) => flags.push(w), sleep)).toBe(true);
    expect(slept).toEqual([3_000, 1_200]);
    expect(flags).toEqual([true, false]);

    // Warm already: no wait, no "warming up" flag.
    slept.length = 0;
    flags.length = 0;
    remaining = [0];
    expect(await waitForCaptureWarmup(engine, () => false, (w) => flags.push(w), sleep)).toBe(true);
    expect(slept).toEqual([]);
    expect(flags).toEqual([]);

    // Cancelled (Stop clicked) while waiting.
    remaining = [3_000, 3_000];
    let cancelled = false;
    const cancelSleep = async (ms: number) => {
      slept.push(ms);
      cancelled = true;
    };
    expect(await waitForCaptureWarmup(engine, () => cancelled, () => {}, cancelSleep)).toBe(false);
  });
});
