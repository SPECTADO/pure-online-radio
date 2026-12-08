import { describe, expect, it, vi } from "vitest";
import type { StreamOutputKey, StreamSettingsDTO } from "@spectado/shared-types";
import { silentLogger } from "../__tests__/helpers.js";
import { OutputHost, type OutputPipeline } from "./outputHost.js";
import { OutputReloader, reloadFailureMessage, type OutputBuilders } from "./outputReloader.js";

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
    if (this.running && this.up && this.diesAfterChecks !== null && ++this.checks > this.diesAfterChecks) this.up = false;
    return this.running && this.up;
  }
}

const UPDATED = "2026-12-08T12:00:00.000Z";
const LATER = "2026-12-08T13:00:00.000Z";

/** What runs before each test: HLS AAC 64/256 on, Icecast MP3 96/192 off. */
const SAVED: StreamSettingsDTO = {
  hls: { enabled: true, codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false },
  icecast: { enabled: false, codec: "MP3", lowBitrateKbps: 96, highBitrateKbps: 192 },
  updatedAt: UPDATED,
};

function saved(overrides: { hls?: Partial<StreamSettingsDTO["hls"]>; icecast?: Partial<StreamSettingsDTO["icecast"]> }): StreamSettingsDTO {
  return {
    hls: { ...SAVED.hls, ...overrides.hls },
    icecast: { ...SAVED.icecast, ...overrides.icecast },
    updatedAt: LATER,
  };
}

interface SetupOptions {
  fetched: StreamSettingsDTO | null;
  /** Which outputs run at the start (from SAVED's settings). Default: HLS only. */
  initial?: StreamOutputKey[];
  hasSourcePassword?: boolean;
  /** Per output: how the pipelines built by the reload behave. */
  newComesUp?: Partial<Record<StreamOutputKey, boolean>>;
  newDiesAfterChecks?: Partial<Record<StreamOutputKey, number>>;
  startThrows?: Partial<Record<StreamOutputKey, boolean>>;
  /** Per output: how many of the pipelines built by the reload throw on start() before one starts. */
  startThrowsTimes?: Partial<Record<StreamOutputKey, number>>;
  onSettled?: () => void;
}

async function setup(opts: SetupOptions) {
  const events: string[] = [];
  const refusals: string[] = [];
  const host = new OutputHost({
    appliedSettingsUpdatedAt: UPDATED,
    hooks: { hls: { afterOff: () => void events.push("hls files removed") } },
  });
  const initial: Partial<Record<StreamOutputKey, FakePipeline>> = {};
  for (const key of opts.initial ?? ["hls"]) {
    const pipeline = new FakePipeline(events, `old-${key}`);
    initial[key] = pipeline;
    if (key === "hls") {
      const { enabled: _e, ...settings } = SAVED.hls;
      await host.hls.apply({ pipeline, settings });
    } else {
      const { enabled: _e, ...settings } = SAVED.icecast;
      await host.icecast.apply({ pipeline, settings });
    }
  }
  const newPipeline = (key: StreamOutputKey) => {
    const pipeline = new FakePipeline(events, `new-${key}`);
    pipeline.comesUp = opts.newComesUp?.[key] ?? true;
    pipeline.diesAfterChecks = opts.newDiesAfterChecks?.[key] ?? null;
    const throwsLeft = opts.startThrowsTimes?.[key] ?? 0;
    if (throwsLeft > 0) opts.startThrowsTimes![key] = throwsLeft - 1;
    if (opts.startThrows?.[key] || throwsLeft > 0) {
      pipeline.start = () => {
        throw new Error("spawn exploded");
      };
    }
    return pipeline;
  };
  const build: OutputBuilders = {
    hls: ({ codec, lowBitrateKbps, highBitrateKbps, segmentSeconds, segmentCount, lowLatencyEnabled }) => ({
      pipeline: newPipeline("hls"),
      settings: { codec, lowBitrateKbps, highBitrateKbps, segmentSeconds, segmentCount, lowLatencyEnabled },
    }),
    icecast: ({ codec, lowBitrateKbps, highBitrateKbps }) =>
      opts.hasSourcePassword === false ? null : { pipeline: newPipeline("icecast"), settings: { codec, lowBitrateKbps, highBitrateKbps } },
  };
  const reloader = new OutputReloader({
    host,
    fetchSettings: async () => opts.fetched,
    build,
    refusal: (key) => (key === "icecast" && opts.hasSourcePassword === false ? "no ICECAST_SOURCE_PASSWORD" : null),
    reportRefusal: (m) => refusals.push(m),
    logger: silentLogger(),
    onSettled: opts.onSettled,
    healthTimeoutMs: 60,
    healthStableMs: 20,
    healthPollMs: 5,
    startRetryInitialMs: 30,
    startRetryMaxMs: 60,
  });
  events.length = 0;
  return { events, refusals, host, reloader, initial };
}

const UNCHANGED = { action: "unchanged", ok: true, error: null };

describe("OutputReloader", () => {
  it("starts Icecast next to HLS without touching HLS", async () => {
    const { events, host, reloader, initial } = await setup({ fetched: saved({ icecast: { enabled: true } }) });
    const results = await reloader.reload();
    expect(results).toEqual({ hls: UNCHANGED, icecast: { action: "started", ok: true, error: null } });
    expect(events).toEqual(["start new-icecast"]);
    expect(initial.hls!.running).toBe(true);
    expect(host.icecast.runningSettings).toEqual({ codec: "MP3", lowBitrateKbps: 96, highBitrateKbps: 192 });
    expect(host.appliedSettingsUpdatedAt).toBe(LATER);
  });

  it("restarts only the output whose settings changed", async () => {
    const { events, host, reloader, initial } = await setup({
      fetched: saved({ icecast: { enabled: true, highBitrateKbps: 128 } }),
      initial: ["hls", "icecast"],
    });
    const results = await reloader.reload();
    expect(results.hls).toEqual(UNCHANGED);
    expect(results.icecast).toEqual({ action: "restarted", ok: true, error: null });
    expect(events).toEqual(["stop old-icecast", "start new-icecast"]);
    expect(initial.hls!.running).toBe(true);
    expect(host.icecast.runningSettings?.highBitrateKbps).toBe(128);
  });

  it("restarts HLS for an HLS-only field and leaves Icecast running", async () => {
    const { events, reloader, initial } = await setup({
      fetched: saved({ hls: { segmentSeconds: 6 }, icecast: { enabled: true } }),
      initial: ["hls", "icecast"],
    });
    const results = await reloader.reload();
    expect(results).toEqual({ hls: { action: "restarted", ok: true, error: null }, icecast: UNCHANGED });
    expect(events).toEqual(["stop old-hls", "start new-hls"]);
    expect(initial.icecast!.running).toBe(true);
  });

  it("stops HLS (removing its files) and starts Icecast in one reload", async () => {
    const { events, host, reloader } = await setup({ fetched: saved({ hls: { enabled: false }, icecast: { enabled: true } }) });
    const results = await reloader.reload();
    expect(results).toEqual({ hls: { action: "stopped", ok: true, error: null }, icecast: { action: "started", ok: true, error: null } });
    expect(events).toContain("stop old-hls");
    expect(events).toContain("hls files removed");
    expect(events).toContain("start new-icecast");
    expect(host.hls.running).toBe(false);
  });

  it("stops every output when both are saved off; that is a success", async () => {
    const { host, reloader } = await setup({
      fetched: saved({ hls: { enabled: false }, icecast: { enabled: false } }),
      initial: ["hls", "icecast"],
    });
    const results = await reloader.reload();
    expect(results).toEqual({ hls: { action: "stopped", ok: true, error: null }, icecast: { action: "stopped", ok: true, error: null } });
    expect(reloadFailureMessage(results)).toBeNull();
    expect(host.hls.running || host.icecast.running).toBe(false);
  });

  it("restarts nothing when both outputs already match (only the bookkeeping changes)", async () => {
    const { events, host, reloader } = await setup({ fetched: saved({ icecast: { codec: "AAC" } }) });
    // Icecast is off and stays off: its kept settings changing restarts nothing.
    const results = await reloader.reload();
    expect(results).toEqual({ hls: UNCHANGED, icecast: UNCHANGED });
    expect(events).toEqual([]);
    expect(host.appliedSettingsUpdatedAt).toBe(LATER);
  });

  it("removes stale HLS files when HLS is off and stays off (boot)", async () => {
    const { events, reloader } = await setup({ fetched: null, initial: [] });
    await reloader.applyAtBoot(saved({ hls: { enabled: false } }), null);
    expect(events).toEqual(["hls files removed"]);
  });

  it("boot records null as the applied updatedAt for the built-in defaults", async () => {
    const { host, reloader } = await setup({ fetched: null, initial: [] });
    const results = await reloader.applyAtBoot(SAVED, null);
    expect(results.hls.action).toBe("started");
    expect(host.appliedSettingsUpdatedAt).toBeNull();
  });

  it("fails without touching the outputs when the settings cannot be read", async () => {
    const { events, host, reloader } = await setup({ fetched: null });
    await expect(reloader.reload()).rejects.toThrow(/could not read the saved stream settings/);
    expect(events).toEqual([]);
    expect(host.appliedSettingsUpdatedAt).toBe(UPDATED);
  });

  it("refuses Icecast without the source password, reports it and still applies HLS", async () => {
    const { events, refusals, host, reloader } = await setup({
      fetched: saved({ hls: { highBitrateKbps: 192 }, icecast: { enabled: true } }),
      hasSourcePassword: false,
    });
    const results = await reloader.reload();
    expect(results.hls).toEqual({ action: "restarted", ok: true, error: null });
    expect(results.icecast).toEqual({ action: "unchanged", ok: false, error: "no ICECAST_SOURCE_PASSWORD" });
    expect(reloadFailureMessage(results)).toBe("Icecast: no ICECAST_SOURCE_PASSWORD");
    expect(events).toEqual(["stop old-hls", "start new-hls"]);
    expect(host.icecast.running).toBe(false);
    expect(host.icecast.error).toBe("no ICECAST_SOURCE_PASSWORD");
    expect(refusals).toEqual(["no ICECAST_SOURCE_PASSWORD"]);

    // Saved off again: the refusal goes away.
    const off = await setup({ fetched: saved({}), hasSourcePassword: false });
    off.host.icecast.setRefusal("no ICECAST_SOURCE_PASSWORD");
    await off.reloader.reload();
    expect(off.host.icecast.error).toBeNull();
  });

  it("an output that does not become healthy fails with the reason and stays in place; the other is unaffected", async () => {
    const { host, reloader } = await setup({
      fetched: saved({ hls: { highBitrateKbps: 192 }, icecast: { enabled: true } }),
      newComesUp: { icecast: false },
    });
    const reloading = reloader.reload();
    // The pipeline reports why its push fails while the reload waits for health.
    setTimeout(() => host.icecast.noteError("Icecast push failed, retrying: 401 Unauthorized"), 10);
    const results = await reloading;
    expect(results.hls).toEqual({ action: "restarted", ok: true, error: null });
    expect(results.icecast.ok).toBe(false);
    expect(results.icecast.action).toBe("started");
    expect(results.icecast.error).toMatch(/new Icecast output is not healthy after .*401 Unauthorized.*keeps retrying/);
    expect(host.icecast.running).toBe(true);
    expect(host.icecast.error).toMatch(/401/);
  });

  it("an unchanged output that is not healthy is not reported as applied, and is not restarted", async () => {
    // Icecast runs the saved settings but its push keeps failing (Icecast is down): "applied" must not claim it is on air.
    const { events, host, reloader, initial } = await setup({
      fetched: { ...saved({ icecast: { enabled: true } }), updatedAt: UPDATED },
      initial: ["hls", "icecast"],
    });
    initial.icecast!.comesUp = false;
    initial.icecast!.stop = () => Promise.reject(new Error("must not be stopped"));
    initial.icecast!.start();
    events.length = 0;
    host.icecast.noteError("Icecast push failed, retrying: Connection refused");
    const results = await reloader.reload();
    expect(results.hls).toEqual(UNCHANGED);
    expect(results.icecast.action).toBe("unchanged");
    expect(results.icecast.ok).toBe(false);
    expect(results.icecast.error).toMatch(/^the Icecast output is not healthy after .*Connection refused.*keeps retrying/);
    expect(events).toEqual([]);
    expect(host.icecast.running).toBe(true);
  });

  it("a new output that is healthy at once but dies right away is not reported as applied", async () => {
    // HLS counts as healthy from the spawn: an ffmpeg that exits a moment later must not be acked as on air.
    const { host, reloader } = await setup({
      fetched: saved({ hls: { highBitrateKbps: 192 } }),
      newDiesAfterChecks: { hls: 1 },
    });
    const results = await reloader.reload();
    expect(results.hls.ok).toBe(false);
    expect(results.hls.error).toMatch(/new HLS output is not healthy after .*keeps retrying/);
    // Not rolled back: the saved settings are what (tries to) run.
    expect(host.hls.runningSettings?.highBitrateKbps).toBe(192);
  });

  it("waits for a started output to stay healthy before it answers", async () => {
    const { reloader } = await setup({ fetched: saved({ hls: { highBitrateKbps: 192 } }) });
    const started = Date.now();
    await reloader.reload();
    // healthStableMs is 20 in these tests; timers may fire a hair early.
    expect(Date.now() - started).toBeGreaterThanOrEqual(18);
  });

  it("a new pipeline whose start throws leaves the previous output running with its settings", async () => {
    const { events, host, reloader } = await setup({
      fetched: saved({ hls: { codec: "MP3" } }),
      startThrows: { hls: true },
    });
    const results = await reloader.reload();
    expect(results.hls).toEqual({
      action: "restarted",
      ok: false,
      error: "the HLS output could not be started (spawn exploded); it runs its previous settings again",
    });
    expect(events).toEqual(["stop old-hls", "start old-hls"]);
    expect(host.hls.runningSettings?.codec).toBe("AAC");
    expect(host.hls.isHealthy()).toBe(true);
  });

  it("an output whose first start throws at boot reports the error and is retried until it starts", async () => {
    const settled: string[] = [];
    const { events, host, reloader } = await setup({
      fetched: null,
      initial: [],
      startThrowsTimes: { icecast: 2 },
      onSettled: () => settled.push("settled"),
    });
    const boot = saved({ icecast: { enabled: true } });
    const results = await reloader.applyAtBoot(boot, boot.updatedAt);
    expect(results.icecast).toEqual({
      action: "started",
      ok: false,
      error: "the Icecast output could not be started (spawn exploded); it is not running",
    });
    // The heartbeat (sent from onSettled) carries the reason, not "no output".
    expect(host.icecast.running).toBe(false);
    expect(host.icecast.error).toBe("the Icecast output could not be started (spawn exploded); it is not running");
    expect(host.hls.running).toBe(true);
    // Retried (30 ms, then 60 ms) with the boot settings until a start succeeds.
    await vi.waitFor(() => expect(host.icecast.running).toBe(true), { timeout: 2_000 });
    expect(host.icecast.error).toBeNull();
    expect(host.icecast.runningSettings).toEqual({ codec: "MP3", lowBitrateKbps: 96, highBitrateKbps: 192 });
    expect(events.filter((e) => e === "start new-icecast")).toHaveLength(1);
    // HLS was not touched by the retries.
    expect(events.filter((e) => e.includes("hls"))).toEqual(["start new-hls"]);
    // A heartbeat after the boot and after each retry.
    await vi.waitFor(() => expect(settled).toHaveLength(3), { timeout: 2_000 });
    reloader.stop();
  });

  it("an output whose first start threw is started by a later reload", async () => {
    const { host, reloader } = await setup({
      fetched: saved({ icecast: { enabled: true } }),
      startThrowsTimes: { icecast: 1 },
    });
    const first = await reloader.reload();
    expect(first.icecast.ok).toBe(false);
    expect(host.icecast.startFailure).toBe("spawn exploded");
    reloader.stop();
    const second = await reloader.reload();
    expect(second.icecast).toEqual({ action: "started", ok: true, error: null });
    expect(host.icecast.error).toBeNull();
    reloader.stop();
  });

  it("calls onSettled after every reload, successful or not (the heartbeat goes out before the ack)", async () => {
    const settled: string[] = [];
    const onSettled = () => settled.push("settled");

    const ok = await setup({ fetched: saved({ icecast: { enabled: true } }), onSettled });
    await ok.reloader.reload();
    // By then the host already reports the new output, which is what the heartbeat sent from onSettled carries.
    expect(ok.host.icecast.running).toBe(true);
    expect(settled).toEqual(["settled"]);

    const failing = await setup({ fetched: null, onSettled });
    await expect(failing.reloader.reload()).rejects.toThrow();
    expect(settled).toEqual(["settled", "settled"]);
  });

  it("a throwing onSettled does not change the reload's outcome", async () => {
    const { reloader } = await setup({
      fetched: saved({ icecast: { enabled: true } }),
      onSettled: () => {
        throw new Error("nats is gone");
      },
    });
    await expect(reloader.reload()).resolves.toMatchObject({ icecast: { action: "started", ok: true } });
  });

  it("serializes reloads", async () => {
    const { events, reloader } = await setup({ fetched: saved({ icecast: { enabled: true } }) });
    const [first, second] = await Promise.all([reloader.reload(), reloader.reload()]);
    // The second finds Icecast already running and changes nothing.
    expect(events).toEqual(["start new-icecast"]);
    expect(first.icecast.action).toBe("started");
    expect(second.icecast).toEqual(UNCHANGED);
  });
});
