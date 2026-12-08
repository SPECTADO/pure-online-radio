import { describe, expect, it } from "vitest";
import type {
  StreamOutputMode,
  StreamSettingsDTO,
} from "@spectado/shared-types";
import { silentLogger } from "../__tests__/helpers.js";
import {
  OutputHost,
  type OutputChoice,
  type OutputPipeline,
} from "./outputHost.js";
import { OutputReloader } from "./outputReloader.js";

class FakePipeline implements OutputPipeline {
  running = false;
  /** Whether start() makes it healthy (false = an Icecast push that never makes progress). */
  comesUp = true;
  /**
   * Set: healthy for this many health checks, then gone (an ffmpeg that is spawned and dies right away). Counted in
   * checks, not milliseconds, so a busy machine cannot make the poll loop miss the death.
   */
  diesAfterChecks: number | null = null;
  private checks = 0;
  private up = false;
  constructor(
    readonly outputMode: StreamOutputMode,
    private readonly events: string[],
    readonly name: string,
  ) {}
  start(): void {
    this.running = true;
    this.up = this.comesUp;
    this.checks = 0;
    this.events.push(`start ${this.name}`);
  }
  stop(): Promise<void> {
    if (this.running) this.events.push(`stop ${this.name}`);
    this.running = false;
    this.up = false;
    return Promise.resolve();
  }
  isHealthy(): boolean {
    if (
      this.running &&
      this.up &&
      this.diesAfterChecks !== null &&
      ++this.checks > this.diesAfterChecks
    )
      this.up = false;
    return this.running && this.up;
  }
}

const SAVED: StreamSettingsDTO = {
  outputMode: "HLS",
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 256,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
  updatedAt: "2026-12-08T12:00:00.000Z",
};

function setup(opts: {
  fetched: StreamSettingsDTO | null;
  hasSourcePassword?: boolean;
  newComesUp?: boolean;
  newDiesAfterChecks?: number;
  startThrows?: boolean;
  onSettled?: () => void;
}) {
  const events: string[] = [];
  const refusals: string[] = [];
  const old = new FakePipeline("HLS", events, "old");
  const host = new OutputHost(old, {
    updatedAt: SAVED.updatedAt,
    settings: SAVED,
    refusal: null,
  });
  host.start();
  let built: FakePipeline | null = null;
  const build = (settings: StreamSettingsDTO): OutputChoice => {
    const icecastOk =
      settings.outputMode === "ICECAST" && opts.hasSourcePassword !== false;
    const pipeline = new FakePipeline(
      icecastOk ? "ICECAST" : "HLS",
      events,
      "new",
    );
    pipeline.comesUp = opts.newComesUp ?? true;
    pipeline.diesAfterChecks = opts.newDiesAfterChecks ?? null;
    if (opts.startThrows) {
      pipeline.start = () => {
        throw new Error("spawn exploded");
      };
    }
    built = pipeline;
    const refused = settings.outputMode === "ICECAST" && !icecastOk;
    return {
      pipeline,
      refusal: refused
        ? "no ICECAST_SOURCE_PASSWORD; running HLS instead"
        : null,
    };
  };
  const reloader = new OutputReloader({
    host,
    fetchSettings: async () => opts.fetched,
    build,
    reportRefusal: (m) => refusals.push(m),
    logger: silentLogger(),
    onSettled: opts.onSettled,
    healthTimeoutMs: 60,
    healthStableMs: 20,
    healthPollMs: 5,
  });
  return { events, refusals, host, reloader, built: () => built };
}

const LATER = "2026-12-08T13:00:00.000Z";

describe("OutputReloader", () => {
  it("swaps to the saved Icecast output and resolves once it is healthy", async () => {
    const { events, host, reloader } = setup({
      fetched: { ...SAVED, outputMode: "ICECAST", updatedAt: LATER },
    });
    await reloader.reload();
    expect(events).toEqual(["start old", "stop old", "start new"]);
    expect(host.outputMode).toBe("ICECAST");
    expect(host.appliedSettingsUpdatedAt).toBe(LATER);
    expect(host.outputError).toBeNull();
  });

  it("applies a bitrate-only change by swapping the pipeline", async () => {
    const { events, host, reloader } = setup({
      fetched: { ...SAVED, highBitrateKbps: 192, updatedAt: LATER },
    });
    await reloader.reload();
    expect(events).toEqual(["start old", "stop old", "start new"]);
    expect(host.runningSettings.highBitrateKbps).toBe(192);
  });

  it("restarts nothing when the running pipeline already matches (only the bookkeeping changes)", async () => {
    const { events, host, reloader } = setup({
      fetched: { ...SAVED, updatedAt: LATER },
    });
    await reloader.reload();
    expect(events).toEqual(["start old"]);
    expect(host.appliedSettingsUpdatedAt).toBe(LATER);
  });

  it("fails without touching the output when the settings cannot be read", async () => {
    const { events, host, reloader } = setup({ fetched: null });
    await expect(reloader.reload()).rejects.toThrow(
      /could not read the saved stream settings/,
    );
    expect(events).toEqual(["start old"]);
    expect(host.appliedSettingsUpdatedAt).toBe(SAVED.updatedAt);
  });

  it("an Icecast refusal runs HLS from the new settings, reports it and fails the reload", async () => {
    const { events, refusals, host, reloader } = setup({
      fetched: {
        ...SAVED,
        outputMode: "ICECAST",
        codec: "MP3",
        updatedAt: LATER,
      },
      hasSourcePassword: false,
    });
    await expect(reloader.reload()).rejects.toThrow(/ICECAST_SOURCE_PASSWORD/);
    // The codec changed, so the HLS pipeline was swapped for one with MP3.
    expect(events).toEqual(["start old", "stop old", "start new"]);
    expect(host.runningSettings).toMatchObject({
      outputMode: "HLS",
      codec: "MP3",
    });
    expect(host.appliedSettingsUpdatedAt).toBe(LATER);
    expect(host.outputError).toMatch(/ICECAST_SOURCE_PASSWORD/);
    expect(refusals).toHaveLength(1);
  });

  it("an Icecast refusal with otherwise unchanged settings does not interrupt the running HLS output", async () => {
    const { events, host, reloader } = setup({
      fetched: { ...SAVED, outputMode: "ICECAST", updatedAt: LATER },
      hasSourcePassword: false,
    });
    await expect(reloader.reload()).rejects.toThrow(/ICECAST_SOURCE_PASSWORD/);
    expect(events).toEqual(["start old"]);
    expect(host.outputError).toMatch(/ICECAST_SOURCE_PASSWORD/);
  });

  it("a new output that does not become healthy fails the reload with the reason and stays in place", async () => {
    const { events, host, reloader } = setup({
      fetched: { ...SAVED, outputMode: "ICECAST", updatedAt: LATER },
      newComesUp: false,
    });
    const reloading = reloader.reload();
    // The pipeline reports why its push fails while the reload waits for health.
    setTimeout(
      () => host.noteError("Icecast push failed, retrying: 401 Unauthorized"),
      10,
    );
    await expect(reloading).rejects.toThrow(
      /not healthy after .*401 Unauthorized.*keeps retrying/,
    );
    expect(events).toEqual(["start old", "stop old", "start new"]);
    expect(host.outputMode).toBe("ICECAST");
    expect(host.outputError).toMatch(/401/);
  });

  it("a new output that is healthy at once but dies right away is not reported as applied", async () => {
    // HLS counts as healthy from the spawn: an ffmpeg that exits a moment later must not be acked as on air.
    const { host, reloader } = setup({
      fetched: { ...SAVED, highBitrateKbps: 192, updatedAt: LATER },
      newDiesAfterChecks: 1,
    });
    await expect(reloader.reload()).rejects.toThrow(
      /new HLS output is not healthy after .*keeps retrying/,
    );
    // Not rolled back: the saved settings are what (tries to) run.
    expect(host.runningSettings.highBitrateKbps).toBe(192);
  });

  it("waits for the new output to stay healthy before it answers", async () => {
    const { reloader } = setup({
      fetched: { ...SAVED, highBitrateKbps: 192, updatedAt: LATER },
    });
    const started = Date.now();
    await reloader.reload();
    // healthStableMs is 20 in these tests; timers may fire a hair early.
    expect(Date.now() - started).toBeGreaterThanOrEqual(18);
  });

  it("a new pipeline whose start throws leaves the previous output running with its settings", async () => {
    const { events, host, reloader } = setup({
      fetched: { ...SAVED, outputMode: "ICECAST", updatedAt: LATER },
      startThrows: true,
    });
    await expect(reloader.reload()).rejects.toThrow("spawn exploded");
    expect(events).toEqual(["start old", "stop old", "start old"]);
    expect(host.outputMode).toBe("HLS");
    expect(host.appliedSettingsUpdatedAt).toBe(SAVED.updatedAt);
    expect(host.isHealthy()).toBe(true);
  });

  it("calls onSettled after every reload, successful or not (the heartbeat goes out before the ack)", async () => {
    const settled: string[] = [];
    const onSettled = () => settled.push("settled");

    const ok = setup({
      fetched: { ...SAVED, outputMode: "ICECAST", updatedAt: LATER },
      onSettled,
    });
    await ok.reloader.reload();
    // By then the host already reports the new output, which is what the heartbeat sent from onSettled carries.
    expect(ok.host.outputMode).toBe("ICECAST");
    expect(settled).toEqual(["settled"]);

    const failing = setup({ fetched: null, onSettled });
    await expect(failing.reloader.reload()).rejects.toThrow();
    expect(settled).toEqual(["settled", "settled"]);
  });

  it("a throwing onSettled does not change the reload's outcome", async () => {
    const { reloader } = setup({
      fetched: { ...SAVED, outputMode: "ICECAST", updatedAt: LATER },
      onSettled: () => {
        throw new Error("nats is gone");
      },
    });
    await expect(reloader.reload()).resolves.toBeUndefined();
  });

  it("serializes reloads", async () => {
    const { events, reloader } = setup({
      fetched: { ...SAVED, outputMode: "ICECAST", updatedAt: LATER },
    });
    await Promise.all([reloader.reload(), reloader.reload()]);
    // The second finds the Icecast pipeline already running and swaps nothing.
    expect(events).toEqual(["start old", "stop old", "start new"]);
  });
});
