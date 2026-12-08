import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamSettingsDTO } from "@spectado/shared-types";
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
const settings: StreamSettingsDTO = {
  outputMode: "ICECAST",
  codec: "MP3",
  lowBitrateKbps: 64,
  highBitrateKbps: 192,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
  updatedAt: "2026-12-08T12:00:00.000Z",
};
const progress = (us: number) => Buffer.from(`out_time_us=${us}\nprogress=continue\n`);

describe("IcecastEncoder", () => {
  let dir: string;
  let hlsDir: string;
  let progressFile: string;
  let now: number;
  let errors: string[];
  let lines: string[];
  let encoder: InstanceType<typeof IcecastEncoder>;

  beforeEach(() => {
    FakeFfmpeg.spawned = [];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "icecast-encoder-"));
    hlsDir = path.join(dir, "hls");
    progressFile = path.join(dir, "icecast.progress");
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
      progressFile,
      () => now,
    );
  });

  afterEach(async () => {
    await encoder.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("removes the stale HLS output on start and leaves other files alone", () => {
    fs.mkdirSync(path.join(hlsDir, "low"), { recursive: true });
    fs.mkdirSync(path.join(hlsDir, "high"), { recursive: true });
    fs.writeFileSync(path.join(hlsDir, "master.m3u8"), "#EXTM3U\n");
    fs.writeFileSync(path.join(hlsDir, "low", "playlist.m3u8"), "#EXTM3U\n");
    fs.writeFileSync(path.join(hlsDir, "high", "segment_00000001.ts"), "x");
    fs.writeFileSync(path.join(hlsDir, "keep.txt"), "x");

    encoder.start();

    expect(fs.readdirSync(hlsDir)).toEqual(["keep.txt"]);
    expect(FakeFfmpeg.spawned).toHaveLength(1);
    expect(FakeFfmpeg.spawned[0]!.command).toBe("ffmpeg");
  });

  it("is healthy only while ffmpeg's progress advances, and touches the progress file meanwhile", () => {
    // Left behind by a killed process: must not vouch for the new push.
    fs.writeFileSync(progressFile, "stale\n");
    encoder.start();
    const proc = FakeFfmpeg.spawned[0]!;
    // Running but no progress block yet: not healthy, no file.
    expect(encoder.isHealthy()).toBe(false);
    expect(fs.existsSync(progressFile)).toBe(false);

    proc.emit("stdout", progress(2_000_000));
    expect(encoder.isHealthy()).toBe(true);
    expect(fs.existsSync(progressFile)).toBe(true);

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

  it("stop() removes the progress file, and a late progress block does not bring it back", async () => {
    encoder.start();
    const proc = FakeFfmpeg.spawned[0]!;
    proc.emit("stdout", progress(2_000_000));
    expect(fs.existsSync(progressFile)).toBe(true);

    const stopped = encoder.stop();
    expect(fs.existsSync(progressFile)).toBe(false);
    now += 60_000;
    proc.emit("stdout", progress(9_000_000));
    await stopped;
    expect(fs.existsSync(progressFile)).toBe(false);
    expect(encoder.isHealthy()).toBe(false);
  });
});
