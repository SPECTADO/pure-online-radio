import { describe, expect, it } from "vitest";
import type { StreamSettingsDTO } from "@spectado/shared-types";
import { silentLogger } from "../__tests__/helpers.js";
import { loadConfig } from "../config.js";
import { IcecastEncoder } from "./icecastEncoder.js";
import { LowLatencyEncoder } from "./llHlsEncoder.js";
import { MasterEncoder } from "./masterEncoder.js";
import { OutputHost, createOutputPipeline, type OutputPipeline } from "./outputHost.js";

class FakePipeline implements OutputPipeline {
  running = false;
  healthy = true;
  private release: (() => void) | null = null;
  constructor(
    readonly outputMode: "HLS" | "ICECAST",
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

const SETTINGS: StreamSettingsDTO = {
  outputMode: "HLS",
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 256,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
  updatedAt: "2026-12-08T12:00:00.000Z",
};

function applied(updatedAt: string | null, overrides: Partial<StreamSettingsDTO> = {}, refusal: string | null = null) {
  return { updatedAt, settings: { ...SETTINGS, ...overrides }, refusal };
}

describe("OutputHost", () => {
  it("reports the running pipeline's mode, health and applied settings", () => {
    const events: string[] = [];
    const hls = new FakePipeline("HLS", events, "hls");
    const host = new OutputHost(hls, applied("2026-12-08T12:00:00.000Z"));
    host.start();
    expect(host.outputMode).toBe("HLS");
    expect(host.isHealthy()).toBe(true);
    expect(host.appliedSettingsUpdatedAt).toBe("2026-12-08T12:00:00.000Z");
  });

  it("swap starts the new pipeline only after the old one has stopped", async () => {
    const events: string[] = [];
    const hls = new FakePipeline("HLS", events, "hls", true);
    const ice = new FakePipeline("ICECAST", events, "icecast");
    const host = new OutputHost(hls, applied(null));
    host.start();

    const swapped = host.swap(ice, applied("2026-12-08T13:00:00.000Z", { outputMode: "ICECAST" }));
    await Promise.resolve();
    expect(events).toEqual(["start hls", "stop hls"]);
    expect(host.isHealthy()).toBe(false); // in between: nothing reads the FIFO

    hls.finishStop();
    await swapped;
    expect(events).toEqual(["start hls", "stop hls", "stopped hls", "start icecast"]);
    expect(host.outputMode).toBe("ICECAST");
    expect(host.appliedSettingsUpdatedAt).toBe("2026-12-08T13:00:00.000Z");
    expect(host.isHealthy()).toBe(true);
  });

  it("serializes swaps and keeps going after a failed one", async () => {
    const events: string[] = [];
    const host = new OutputHost(new FakePipeline("HLS", events, "a"), applied(null));
    host.start();
    const broken = new FakePipeline("ICECAST", events, "b");
    broken.start = () => {
      throw new Error("boom");
    };
    const first = host.swap(broken, applied(null));
    const second = host.swap(new FakePipeline("HLS", events, "c"), applied(null));
    await expect(first).rejects.toThrow("boom");
    await second;
    // b's start threw: a is started again, then the next swap replaces a with c.
    expect(events).toEqual(["start a", "stop a", "stopped a", "start a", "stop a", "stopped a", "start c"]);
    expect(host.outputMode).toBe("HLS");
  });

  it("a failed start puts the previous pipeline and its applied settings back", async () => {
    const events: string[] = [];
    const host = new OutputHost(new FakePipeline("HLS", events, "a"), applied("2026-12-08T12:00:00.000Z"));
    host.start();
    const broken = new FakePipeline("ICECAST", events, "b");
    broken.start = () => {
      throw new Error("boom");
    };
    await expect(host.swap(broken, applied("2026-12-08T13:00:00.000Z", { codec: "MP3" }))).rejects.toThrow("boom");
    expect(events).toEqual(["start a", "stop a", "stopped a", "start a"]);
    expect(host.outputMode).toBe("HLS");
    expect(host.isHealthy()).toBe(true);
    expect(host.appliedSettingsUpdatedAt).toBe("2026-12-08T12:00:00.000Z");
    expect(host.runningSettings.codec).toBe("AAC");
  });

  it("reports the running settings under the running pipeline's mode, and the refusal as the output error", () => {
    const events: string[] = [];
    // Icecast was saved but refused: the HLS pipeline runs from the same settings.
    const host = new OutputHost(
      new FakePipeline("HLS", events, "a"),
      applied(SETTINGS.updatedAt, { outputMode: "ICECAST", codec: "MP3" }, "no source password"),
    );
    host.start();
    expect(host.runningSettings).toMatchObject({ outputMode: "HLS", codec: "MP3", lowBitrateKbps: 64 });
    expect(host.outputError).toBe("no source password");
  });

  it("reports a pipeline failure as the output error only while the output is unhealthy, and forgets it on a swap", async () => {
    const events: string[] = [];
    const a = new FakePipeline("ICECAST", events, "a");
    const host = new OutputHost(a, applied(null));
    host.start();
    host.noteError("Icecast push failed, retrying: 401");
    expect(host.outputError).toBeNull();
    a.healthy = false;
    expect(host.outputError).toBe("Icecast push failed, retrying: 401");
    await host.swap(new FakePipeline("ICECAST", events, "b"), applied(null));
    expect(host.outputError).toBeNull();
  });

  it("markApplied changes the bookkeeping without touching the pipeline", async () => {
    const events: string[] = [];
    const host = new OutputHost(new FakePipeline("HLS", events, "a"), applied(null));
    host.start();
    await host.markApplied(applied("2026-12-08T14:00:00.000Z"));
    expect(events).toEqual(["start a"]);
    expect(host.appliedSettingsUpdatedAt).toBe("2026-12-08T14:00:00.000Z");
  });

  it("stop() during a swap keeps the new pipeline from starting, and later swaps are refused", async () => {
    const events: string[] = [];
    const hls = new FakePipeline("HLS", events, "hls", true);
    const ice = new FakePipeline("ICECAST", events, "icecast");
    const host = new OutputHost(hls, applied(null));
    host.start();

    const swapped = host.swap(ice, applied(null));
    swapped.catch(() => {});
    await Promise.resolve();
    const stopped = host.stop();
    hls.finishStop();
    await expect(swapped).rejects.toThrow(/stopped/);
    await stopped;
    expect(events).not.toContain("start icecast");
    expect(ice.running).toBe(false);
    expect(host.isHealthy()).toBe(false);

    await expect(host.swap(new FakePipeline("HLS", events, "late"), applied(null))).rejects.toThrow(/stopped/);
    expect(events).not.toContain("start late");
  });

  it("stop() stops the current pipeline", async () => {
    const events: string[] = [];
    const host = new OutputHost(new FakePipeline("HLS", events, "a"), applied(null));
    host.start();
    await host.stop();
    expect(events).toEqual(["start a", "stop a", "stopped a"]);
  });
});

describe("createOutputPipeline", () => {
  const base: StreamSettingsDTO = {
    outputMode: "HLS",
    codec: "AAC",
    lowBitrateKbps: 64,
    highBitrateKbps: 256,
    segmentSeconds: 4,
    segmentCount: 8,
    lowLatencyEnabled: false,
    updatedAt: "2026-12-08T12:00:00.000Z",
  };
  const env = { NATS_PASSWORD: "n", API_CALLBACK_TOKEN: "t" };
  const noop = () => {};

  it("builds the HLS pipelines from the low-latency flag", () => {
    const config = loadConfig(env);
    expect(createOutputPipeline(config, base, silentLogger(), noop).pipeline).toBeInstanceOf(MasterEncoder);
    const ll = createOutputPipeline(config, { ...base, lowLatencyEnabled: true }, silentLogger(), noop);
    expect(ll.pipeline).toBeInstanceOf(LowLatencyEncoder);
    expect(ll.refusal).toBeNull();
  });

  it("builds the Icecast pipeline when the source password is set", () => {
    const config = loadConfig({ ...env, ICECAST_SOURCE_PASSWORD: "pw" });
    const choice = createOutputPipeline(config, { ...base, outputMode: "ICECAST" }, silentLogger(), noop);
    expect(choice.pipeline).toBeInstanceOf(IcecastEncoder);
    expect(choice.pipeline.outputMode).toBe("ICECAST");
    expect(choice.refusal).toBeNull();
  });

  it("refuses Icecast without the source password and runs HLS from the same settings", () => {
    const config = loadConfig({ ...env, ICECAST_SOURCE_PASSWORD: "" });
    const choice = createOutputPipeline(config, { ...base, outputMode: "ICECAST", lowLatencyEnabled: true }, silentLogger(), noop);
    expect(choice.pipeline).toBeInstanceOf(LowLatencyEncoder);
    expect(choice.pipeline.outputMode).toBe("HLS");
    expect(choice.refusal).toMatch(/ICECAST_SOURCE_PASSWORD/);
  });
});
