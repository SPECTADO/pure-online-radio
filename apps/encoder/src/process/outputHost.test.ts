import { describe, expect, it } from "vitest";
import type { HlsPipelineSettings, IcecastPipelineSettings } from "@spectado/shared-types";
import { silentLogger } from "../__tests__/helpers.js";
import { loadConfig } from "../config.js";
import { IcecastEncoder } from "./icecastEncoder.js";
import { LowLatencyEncoder } from "./llHlsEncoder.js";
import { MasterEncoder } from "./masterEncoder.js";
import {
  OutputHost,
  createHlsPipeline,
  createIcecastPipeline,
  icecastRefusal,
  type OutputPipeline,
} from "./outputHost.js";

class FakePipeline implements OutputPipeline {
  running = false;
  healthy = true;
  private release: (() => void) | null = null;
  constructor(
    private readonly events: string[],
    private readonly name: string,
    private readonly slowStop = false,
  ) {}
  start(): void {
    this.running = true;
    this.healthy = true;
    this.events.push(`start ${this.name}`);
  }
  stop(): Promise<void> {
    // Like the real pipelines: unhealthy from the moment stop() is called.
    this.healthy = false;
    // Like the real pipelines: stopping one that has already exited settles at once.
    if (!this.running) return Promise.resolve();
    this.events.push(`stop ${this.name}`);
    if (!this.slowStop) {
      this.running = false;
      this.events.push(`stopped ${this.name}`);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.release = () => {
        this.running = false;
        this.events.push(`stopped ${this.name}`);
        resolve();
      };
    });
  }
  finishStop(): void {
    this.release?.();
  }
  isHealthy(): boolean {
    return this.running && this.healthy;
  }
}

const HLS: HlsPipelineSettings = {
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 256,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
};
const ICECAST: IcecastPipelineSettings = { codec: "MP3", lowBitrateKbps: 96, highBitrateKbps: 192 };

/** A host whose hooks log into `events` next to the pipelines' own events. */
function setup() {
  const events: string[] = [];
  const hook = (name: string) => () => void events.push(name);
  const host = new OutputHost({
    appliedSettingsUpdatedAt: null,
    hooks: {
      hls: { beforeStart: hook("fifo hls on"), afterStop: hook("fifo hls off"), afterOff: hook("hls files removed") },
      icecast: { beforeStart: hook("fifo icecast on"), afterStop: hook("fifo icecast off") },
    },
  });
  return { events, host };
}

describe("OutputSlot", () => {
  it("starts a pipeline with its FIFO turned on first, and reports its settings and health", async () => {
    const { events, host } = setup();
    await host.hls.apply({ pipeline: new FakePipeline(events, "hls"), settings: HLS });
    expect(events).toEqual(["fifo hls on", "start hls"]);
    expect(host.hls.running).toBe(true);
    expect(host.hls.runningSettings).toEqual(HLS);
    expect(host.hls.isHealthy()).toBe(true);
    expect(host.hls.startedAt).not.toBeNull();
    expect(host.icecast.running).toBe(false);
    expect(host.icecast.runningSettings).toBeNull();
  });

  it("a restart stops the old pipeline and its FIFO before the new one starts, and keeps the files", async () => {
    const { events, host } = setup();
    const old = new FakePipeline(events, "a", true);
    await host.hls.apply({ pipeline: old, settings: HLS });
    const restarted = host.hls.apply({ pipeline: new FakePipeline(events, "b"), settings: { ...HLS, highBitrateKbps: 192 } });
    await Promise.resolve();
    expect(events).toEqual(["fifo hls on", "start a", "stop a"]);
    expect(host.hls.isHealthy()).toBe(false); // in between: nothing reads the FIFO

    old.finishStop();
    await restarted;
    expect(events).toEqual(["fifo hls on", "start a", "stop a", "stopped a", "fifo hls off", "fifo hls on", "start b"]);
    expect(host.hls.runningSettings?.highBitrateKbps).toBe(192);
  });

  it("turning an output off stops it, its FIFO, and (HLS) removes its files", async () => {
    const { events, host } = setup();
    await host.hls.apply({ pipeline: new FakePipeline(events, "hls"), settings: HLS });
    await host.hls.apply(null);
    expect(events).toEqual(["fifo hls on", "start hls", "stop hls", "stopped hls", "fifo hls off", "hls files removed"]);
    expect(host.hls.running).toBe(false);
    expect(host.hls.runningSettings).toBeNull();
    expect(host.hls.startedAt).toBeNull();
  });

  it("off when it is already off only runs the off clean-up (stale HLS files at boot)", async () => {
    const { events, host } = setup();
    await host.hls.apply(null);
    expect(events).toEqual(["hls files removed"]);
  });

  it("changing one output does not touch the other", async () => {
    const { events, host } = setup();
    const hls = new FakePipeline(events, "hls");
    await host.hls.apply({ pipeline: hls, settings: HLS });
    await host.icecast.apply({ pipeline: new FakePipeline(events, "ice-a"), settings: ICECAST });
    await host.icecast.apply({ pipeline: new FakePipeline(events, "ice-b"), settings: { ...ICECAST, codec: "AAC" } });
    await host.icecast.apply(null);
    expect(events.filter((e) => e.includes("hls"))).toEqual(["fifo hls on", "start hls"]);
    expect(hls.running).toBe(true);
    expect(host.hls.isHealthy()).toBe(true);
  });

  it("serializes changes and keeps going after a failed one", async () => {
    const { events, host } = setup();
    await host.icecast.apply({ pipeline: new FakePipeline(events, "a"), settings: ICECAST });
    const broken = new FakePipeline(events, "b");
    broken.start = () => {
      throw new Error("boom");
    };
    const first = host.icecast.apply({ pipeline: broken, settings: ICECAST });
    const second = host.icecast.apply({ pipeline: new FakePipeline(events, "c"), settings: ICECAST });
    await expect(first).rejects.toThrow("boom");
    await second;
    // b's start threw: a is started again, then the next change replaces a with c.
    expect(events.filter((e) => !e.startsWith("fifo"))).toEqual([
      "start a",
      "stop a",
      "stopped a",
      "start a",
      "stop a",
      "stopped a",
      "start c",
    ]);
  });

  it("a failed start puts the previous pipeline and its settings back", async () => {
    const { events, host } = setup();
    await host.icecast.apply({ pipeline: new FakePipeline(events, "a"), settings: ICECAST });
    const broken = new FakePipeline(events, "b");
    broken.start = () => {
      throw new Error("boom");
    };
    await expect(host.icecast.apply({ pipeline: broken, settings: { ...ICECAST, codec: "AAC" } })).rejects.toThrow("boom");
    expect(host.icecast.running).toBe(true);
    expect(host.icecast.isHealthy()).toBe(true);
    expect(host.icecast.runningSettings?.codec).toBe("MP3");
  });

  it("a failed first start leaves the output off", async () => {
    const { events, host } = setup();
    const broken = new FakePipeline(events, "b");
    broken.start = () => {
      throw new Error("boom");
    };
    await expect(host.hls.apply({ pipeline: broken, settings: HLS })).rejects.toThrow("boom");
    expect(host.hls.running).toBe(false);
    expect(events).toContain("hls files removed");
  });

  it("a failed first start is kept as the output's error until the next change", async () => {
    const { events, host } = setup();
    const broken = new FakePipeline(events, "b");
    broken.start = () => {
      throw new Error("boom");
    };
    await expect(host.hls.apply({ pipeline: broken, settings: HLS })).rejects.toThrow("boom");
    expect(host.hls.startFailure).toBe("boom");
    expect(host.hls.error).toBe("the HLS output could not be started (boom); it is not running");
    // Started later: the failure is gone.
    await host.hls.apply({ pipeline: new FakePipeline(events, "c"), settings: HLS });
    expect(host.hls.startFailure).toBeNull();
    expect(host.hls.error).toBeNull();
    // A failed restart with a previous pipeline to fall back to is not a start failure: the output runs.
    const broken2 = new FakePipeline(events, "d");
    broken2.start = () => {
      throw new Error("boom");
    };
    await expect(host.hls.apply({ pipeline: broken2, settings: HLS })).rejects.toThrow("boom");
    expect(host.hls.running).toBe(true);
    expect(host.hls.startFailure).toBeNull();
    expect(host.hls.error).toBeNull();
  });

  it("reports a pipeline failure as the error only while the output is unhealthy, and forgets it on a change", async () => {
    const { events, host } = setup();
    const a = new FakePipeline(events, "a");
    await host.icecast.apply({ pipeline: a, settings: ICECAST });
    host.icecast.noteError("Icecast push failed, retrying: 401");
    expect(host.icecast.error).toBeNull();
    a.healthy = false;
    expect(host.icecast.error).toBe("Icecast push failed, retrying: 401");
    await host.icecast.apply({ pipeline: new FakePipeline(events, "b"), settings: ICECAST });
    expect(host.icecast.error).toBeNull();
  });

  it("reports a refusal as the error until the output is started or cleared", async () => {
    const { events, host } = setup();
    host.icecast.setRefusal("no source password");
    expect(host.icecast.error).toBe("no source password");
    expect(host.icecast.refusedBecause).toBe("no source password");
    await host.icecast.apply({ pipeline: new FakePipeline(events, "a"), settings: ICECAST });
    expect(host.icecast.error).toBeNull();
  });

  it("stop() during a restart keeps the new pipeline from starting, and later changes are refused", async () => {
    const { events, host } = setup();
    const old = new FakePipeline(events, "old", true);
    await host.hls.apply({ pipeline: old, settings: HLS });
    const next = new FakePipeline(events, "new");
    const restarted = host.hls.apply({ pipeline: next, settings: HLS });
    restarted.catch(() => {});
    await Promise.resolve();
    const stopped = host.stop();
    old.finishStop();
    await expect(restarted).rejects.toThrow(/stopped/);
    await stopped;
    expect(events).not.toContain("start new");
    expect(next.running).toBe(false);
    expect(host.hls.running).toBe(false);

    await expect(host.hls.apply({ pipeline: new FakePipeline(events, "late"), settings: HLS })).rejects.toThrow(/stopped/);
    expect(events).not.toContain("start late");
  });
});

describe("OutputHost", () => {
  it("is healthy when every running output is healthy, and with none running", async () => {
    const { events, host } = setup();
    expect(host.isHealthy()).toBe(true);
    const hls = new FakePipeline(events, "hls");
    await host.hls.apply({ pipeline: hls, settings: HLS });
    const ice = new FakePipeline(events, "ice");
    await host.icecast.apply({ pipeline: ice, settings: ICECAST });
    expect(host.isHealthy()).toBe(true);
    ice.healthy = false;
    expect(host.isHealthy()).toBe(false);
  });

  it("stop() stops both outputs without the off clean-up (the HLS files stay over a restart)", async () => {
    const { events, host } = setup();
    await host.hls.apply({ pipeline: new FakePipeline(events, "hls"), settings: HLS });
    await host.icecast.apply({ pipeline: new FakePipeline(events, "ice"), settings: ICECAST });
    await host.stop();
    expect(events).toContain("stopped hls");
    expect(events).toContain("stopped ice");
    expect(events).not.toContain("hls files removed");
  });

  it("keeps the applied settings' updatedAt", () => {
    const { host } = setup();
    expect(host.appliedSettingsUpdatedAt).toBeNull();
    host.markApplied("2026-12-08T14:00:00.000Z");
    expect(host.appliedSettingsUpdatedAt).toBe("2026-12-08T14:00:00.000Z");
  });
});

describe("createHlsPipeline / createIcecastPipeline", () => {
  const env = { NATS_PASSWORD: "n", API_CALLBACK_TOKEN: "t" };
  const noop = () => {};

  it("builds the HLS pipelines from the low-latency flag, from the pipeline fields only", () => {
    const config = loadConfig(env);
    const standard = createHlsPipeline(config, { ...HLS, enabled: true } as HlsPipelineSettings, silentLogger());
    expect(standard.pipeline).toBeInstanceOf(MasterEncoder);
    expect(standard.settings).toEqual(HLS);
    expect(createHlsPipeline(config, { ...HLS, lowLatencyEnabled: true }, silentLogger()).pipeline).toBeInstanceOf(LowLatencyEncoder);
  });

  it("builds the Icecast push when the source password is set", () => {
    const config = loadConfig({ ...env, ICECAST_SOURCE_PASSWORD: "pw" });
    const built = createIcecastPipeline(config, ICECAST, silentLogger(), noop);
    expect(built?.pipeline).toBeInstanceOf(IcecastEncoder);
    expect(built?.settings).toEqual(ICECAST);
    expect(icecastRefusal(config)).toBeNull();
  });

  it("refuses the Icecast output without the source password", () => {
    const config = loadConfig({ ...env, ICECAST_SOURCE_PASSWORD: "" });
    expect(createIcecastPipeline(config, ICECAST, silentLogger(), noop)).toBeNull();
    expect(icecastRefusal(config)).toMatch(/ICECAST_SOURCE_PASSWORD/);
  });
});
