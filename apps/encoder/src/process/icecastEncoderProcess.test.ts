import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IcecastPipelineSettings } from "@spectado/shared-types";
import { capturingLogger } from "../__tests__/helpers.js";
import { loadConfig } from "../config.js";

/** Stands in for the spawned ffmpeg: the test drives its stdout/stderr/exit by hand. */
class FakeFfmpeg extends EventEmitter {
  static spawned: FakeFfmpeg[] = [];
  pid: number | undefined = undefined;
  constructor(
    readonly command: string,
    readonly args: string[],
  ) {
    super();
    FakeFfmpeg.spawned.push(this);
  }
  start(): void {
    this.pid = 4242;
  }
  kill(signal: NodeJS.Signals = "SIGTERM"): void {
    queueMicrotask(() => this.emit("exit", null, signal));
  }
}

vi.mock("./ffmpegProcess.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ffmpegProcess.js")>()),
  FfmpegProcess: FakeFfmpeg,
}));

const { IcecastEncoder, PROGRESS_STALE_MS } = await import("./icecastEncoder.js");

const PASSWORD = "s3cret-source";
const settings: IcecastPipelineSettings = { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192 };
const progress = (us: number) => Buffer.from(`out_time_us=${us}\nprogress=continue\n`);

describe("IcecastEncoder", () => {
  let dir: string;
  let hlsDir: string;
  let now: number;
  let errors: string[];
  let lines: string[];
  let encoder: InstanceType<typeof IcecastEncoder>;

  beforeEach(() => {
    FakeFfmpeg.spawned = [];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "icecast-encoder-"));
    hlsDir = path.join(dir, "hls");
    now = 1_000_000;
    errors = [];
    const captured = capturingLogger();
    lines = captured.lines;
    const config = loadConfig({ NATS_PASSWORD: "n", API_CALLBACK_TOKEN: "t", HLS_OUTPUT_DIR: hlsDir });
    encoder = new IcecastEncoder(
      config,
      settings,
      { host: "icecast", port: 8000, sourcePassword: PASSWORD },
      captured.logger,
      (message) => errors.push(message),
      () => now,
    );
  });

  afterEach(async () => {
    await encoder.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("leaves the HLS output alone on start (the HLS output runs next to it since 0.7.0)", () => {
    fs.mkdirSync(path.join(hlsDir, "low"), { recursive: true });
    fs.writeFileSync(path.join(hlsDir, "master.m3u8"), "#EXTM3U\n");
    fs.writeFileSync(path.join(hlsDir, "low", "playlist.m3u8"), "#EXTM3U\n");

    encoder.start();

    expect(fs.readdirSync(hlsDir).sort()).toEqual(["low", "master.m3u8"]);
    expect(fs.readdirSync(path.join(hlsDir, "low"))).toEqual(["playlist.m3u8"]);
    expect(FakeFfmpeg.spawned).toHaveLength(1);
    expect(FakeFfmpeg.spawned[0]!.command).toBe("ffmpeg");
  });

  it("is healthy only while ffmpeg's progress advances", () => {
    encoder.start();
    const proc = FakeFfmpeg.spawned[0]!;
    // Running but no progress block yet: not healthy.
    expect(encoder.isHealthy()).toBe(false);

    proc.emit("stdout", progress(2_000_000));
    expect(encoder.isHealthy()).toBe(true);

    // The process is still there, but the output time stopped moving (Icecast is not reading).
    now += PROGRESS_STALE_MS + 1;
    proc.emit("stdout", progress(2_000_000));
    expect(encoder.isHealthy()).toBe(false);

    proc.emit("stdout", progress(4_000_000));
    expect(encoder.isHealthy()).toBe(true);
  });

  it("reports a failed push once per reason, with the password scrubbed from log and report", () => {
    encoder.start();
    const first = FakeFfmpeg.spawned[0]!;
    first.emit("stderr", `icecast://source:${PASSWORD}@icecast:8000/low: Server returned 401 Unauthorized`);
    first.emit("exit", 1, null);
    expect(errors).toEqual(["Icecast push failed, retrying: icecast://source:***@icecast:8000/low: Server returned 401 Unauthorized"]);

    // The same reason again (the supervisor's next attempt) is not reported twice. Driven by hand here: the
    // supervisor's own respawn waits for its backoff timer.
    first.emit("exit", 1, null);
    expect(errors).toHaveLength(1);
    expect(lines.join("\n")).not.toContain(PASSWORD);
  });

  it("does not report an exit it asked for", async () => {
    encoder.start();
    await encoder.stop();
    expect(errors).toEqual([]);
  });

  it("does not report the exit code 255 ffmpeg answers a SIGTERM with (stop() during an output swap)", async () => {
    encoder.start();
    const proc = FakeFfmpeg.spawned[0]!;
    proc.emit("stderr", "Guessed Channel Layout for Input Stream #0.0 : stereo");
    // Real ffmpeg traps SIGTERM and exits on its own: a code, no signal.
    proc.kill = () => queueMicrotask(() => proc.emit("exit", 255, null));
    await encoder.stop();
    expect(errors).toEqual([]);
  });

  it("is not healthy after stop(), even if a late progress block arrives", async () => {
    encoder.start();
    const proc = FakeFfmpeg.spawned[0]!;
    proc.emit("stdout", progress(2_000_000));
    expect(encoder.isHealthy()).toBe(true);

    const stopped = encoder.stop();
    proc.emit("stdout", progress(9_000_000));
    await stopped;
    expect(encoder.isHealthy()).toBe(false);
  });
});
