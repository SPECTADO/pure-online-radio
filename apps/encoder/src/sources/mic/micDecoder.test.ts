import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { LiveMicFormat } from "@spectado/shared-types";
import { FfmpegProcess } from "../../process/ffmpegProcess.js";
import { LIVE_MIC_RECONNECT_GRACE_MS, LIVE_MIC_TIMESLICE_MS } from "@spectado/shared-types";
import {
  DEFAULT_MIC_DECODER_STALL_MS,
  MicDecoder,
  micDecoderArgs,
  type DecoderProcess,
  type MicDecoderOptions,
} from "./micDecoder.js";
import { rms, seededRandom, silentLogger, toDb } from "../../__tests__/helpers.js";

/** A child process stand-in: stdin is a Writable whose callbacks the test controls. */
class FakeProcess extends EventEmitter implements DecoderProcess {
  started = false;
  killed: (NodeJS.Signals | undefined)[] = [];
  written: Buffer[] = [];
  /** When false, writes never complete (ffmpeg not reading): writableLength grows. */
  consuming = true;
  readonly stdin: Writable;

  constructor() {
    super();
    this.stdin = new Writable({
      highWaterMark: 16 * 1024,
      write: (chunk: Buffer, _enc, callback) => {
        this.written.push(chunk);
        if (this.consuming) callback();
      },
    });
  }

  start(): void {
    this.started = true;
  }

  kill(signal?: NodeJS.Signals): void {
    this.killed.push(signal);
  }
}

function makeDecoder(overrides: Partial<MicDecoderOptions> = {}) {
  const proc = new FakeProcess();
  const pcm: Float32Array[] = [];
  const closed: boolean[] = [];
  const decoder = new MicDecoder({
    format: "opus-webm",
    sessionId: "s",
    line: 1,
    logger: silentLogger(),
    onPcm: (s) => pcm.push(s),
    onClosed: (expected) => closed.push(expected),
    spawnProcess: () => proc,
    ...overrides,
  });
  return { proc, decoder, pcm, closed };
}

describe("micDecoderArgs", () => {
  it("uses LiveSport's input flags, a pinned Opus decoder, a level-keeping mono downmix, and mono f32le 48 kHz on stdout", () => {
    expect(micDecoderArgs("opus-webm").join(" ")).toBe(
      "-hide_banner -loglevel warning -protocol_whitelist pipe -fflags +genpts+igndts -use_wallclock_as_timestamps 1 " +
        "-f webm -c:a libopus -i pipe:0 -map 0:a:0 -vn " +
        "-af aresample=rematrix_maxval=1,aformat=channel_layouts=mono,asetpts=N/SR/TB " +
        "-fflags +nobuffer -flags low_delay -flush_packets 1 -f f32le -ar 48000 -ac 1 pipe:1",
    );
    expect(micDecoderArgs("opus-ogg").join(" ")).toBe(
      "-hide_banner -loglevel warning -protocol_whitelist pipe -fflags +genpts -use_wallclock_as_timestamps 1 " +
        "-f ogg -c:a libopus -i pipe:0 -map 0:a:0 -vn " +
        "-af aresample=rematrix_maxval=1,aformat=channel_layouts=mono,asetpts=N/SR/TB " +
        "-fflags +nobuffer -flags low_delay -flush_packets 1 -f f32le -ar 48000 -ac 1 pipe:1",
    );
  });
});

describe("MicDecoder (fake process)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reassembles f32 samples split across stdout chunks at any byte offset", () => {
    const { proc, pcm } = makeDecoder();
    const samples = Float32Array.from([0.5, -0.25, 1, -1, 0.125]);
    const bytes = Buffer.from(samples.buffer);
    proc.emit("stdout", bytes.subarray(0, 3));
    proc.emit("stdout", bytes.subarray(3, 9));
    proc.emit("stdout", bytes.subarray(9));
    expect(pcm.flatMap((p) => Array.from(p))).toEqual(Array.from(samples));
  });

  it("writes whole chunks to stdin and reports an unexpected exit as closed(false)", () => {
    const { proc, decoder, closed } = makeDecoder();
    expect(proc.started).toBe(true);
    expect(decoder.write(Buffer.from([1, 2, 3]))).toBe(true);
    expect(proc.written.map((b) => Array.from(b))).toEqual([[1, 2, 3]]);
    proc.emit("close", 1, null);
    expect(closed).toEqual([false]);
    expect(decoder.write(Buffer.from([4]))).toBe(false);
    expect(decoder.stats.droppedChunks).toBe(1);
  });

  it("end() closes stdin and reports closed(true); SIGKILL follows if the process does not exit", () => {
    vi.useFakeTimers();
    const { proc, decoder, closed } = makeDecoder({ killAfterMs: 2_000 });
    decoder.end();
    expect(proc.stdin.writableEnded).toBe(true);
    vi.advanceTimersByTime(1_999);
    expect(proc.killed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(proc.killed).toEqual(["SIGKILL"]);
    proc.emit("close", null, "SIGKILL");
    expect(closed).toEqual([true]);
  });

  it("abort() kills at once and discards further output", () => {
    const { proc, decoder, pcm, closed } = makeDecoder();
    decoder.abort();
    expect(proc.killed).toEqual(["SIGKILL"]);
    proc.emit("stdout", Buffer.from(new Float32Array([0.5]).buffer));
    proc.emit("close", null, "SIGKILL");
    expect(pcm).toEqual([]);
    expect(closed).toEqual([true]);
  });

  it("tracks the stdin backlog and fails the decoder (instead of dropping a mid-stream chunk) past the cap", () => {
    const { proc, decoder, closed } = makeDecoder({ maxPendingBytes: 100_000 });
    proc.consuming = false; // ffmpeg stuck: nothing is read from the pipe
    const chunk = Buffer.alloc(24_000); // a 2 s chunk at 96 kbit/s
    for (let i = 0; i < 4; i++) expect(decoder.write(chunk)).toBe(true); // above the 16 KiB high-water mark: still accepted
    expect(decoder.stats.maxPendingBytes).toBe(96_000);
    expect(decoder.write(chunk)).toBe(false);
    expect(proc.killed).toEqual(["SIGKILL"]);
    proc.emit("close", null, "SIGKILL");
    expect(closed).toEqual([false]);
    expect(decoder.stats).toMatchObject({ chunksIn: 4, droppedChunks: 1 });
  });

  it("the default output watchdog is a fixed 6 s, not a few (now 250 ms) timeslices", () => {
    expect(DEFAULT_MIC_DECODER_STALL_MS).toBe(6_000);
    expect(DEFAULT_MIC_DECODER_STALL_MS).toBeGreaterThanOrEqual(10 * LIVE_MIC_TIMESLICE_MS);
    expect(DEFAULT_MIC_DECODER_STALL_MS).toBeLessThan(LIVE_MIC_RECONNECT_GRACE_MS);
  });

  it("fails a decoder that was given chunks but produced no PCM for stallMs (stuck or swallowing its input)", () => {
    vi.useFakeTimers();
    const { proc, decoder, closed } = makeDecoder({ stallMs: 6_000 });
    // The clock starts at the first write, not at spawn: an idle decoder is never a stalled one.
    vi.advanceTimersByTime(30_000);
    expect(proc.killed).toEqual([]);
    expect(decoder.write(Buffer.alloc(24_000))).toBe(true);
    vi.advanceTimersByTime(2_000);
    expect(decoder.write(Buffer.alloc(24_000))).toBe(true); // later chunks do not push the deadline out
    vi.advanceTimersByTime(3_999);
    expect(proc.killed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(proc.killed).toEqual(["SIGKILL"]);
    expect(decoder.stats.stalls).toBe(1);
    proc.emit("close", null, "SIGKILL");
    expect(closed).toEqual([false]); // unexpected -> onDecoderFailed -> 4500
    expect(decoder.write(Buffer.alloc(10))).toBe(false);
  });

  it("the stall watchdog rests while the decoder delivers PCM, and after end()/abort()", () => {
    vi.useFakeTimers();
    const pcmBytes = Buffer.from(new Float32Array(480).buffer);
    const healthy = makeDecoder({ stallMs: 6_000 });
    for (let i = 0; i < 10; i++) {
      healthy.decoder.write(Buffer.alloc(24_000));
      vi.advanceTimersByTime(50);
      healthy.proc.emit("stdout", pcmBytes);
      vi.advanceTimersByTime(1_950);
    }
    // No more chunks (the client paused): silence on the output is not a stall either.
    vi.advanceTimersByTime(60_000);
    expect(healthy.proc.killed).toEqual([]);
    expect(healthy.decoder.stats.stalls).toBe(0);

    const ended = makeDecoder({ stallMs: 6_000, killAfterMs: 60_000 });
    ended.decoder.write(Buffer.alloc(100));
    ended.decoder.end();
    vi.advanceTimersByTime(10_000);
    expect(ended.proc.killed).toEqual([]);
    expect(ended.decoder.stats.stalls).toBe(0);

    const aborted = makeDecoder({ stallMs: 6_000 });
    aborted.decoder.write(Buffer.alloc(100));
    aborted.decoder.abort();
    vi.advanceTimersByTime(10_000);
    expect(aborted.proc.killed).toEqual(["SIGKILL"]); // the abort's own kill only
    expect(aborted.decoder.stats.stalls).toBe(0);
  });

  it("survives stdin errors (EPIPE) and reports a spawn error once", () => {
    const { proc, closed } = makeDecoder();
    const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    expect(() => proc.stdin.emit("error", epipe)).not.toThrow();
    proc.emit("error", new Error("spawn ffmpeg ENOENT"));
    proc.emit("close", -2, null);
    expect(closed).toEqual([false]);
  });
});

describe("MicDecoder (real processes)", () => {
  it("does not crash when chunks are written to a process that already exited (EPIPE)", async () => {
    const closed: boolean[] = [];
    const decoder = new MicDecoder({
      format: "opus-webm",
      sessionId: "s",
      line: 1,
      logger: silentLogger(),
      onPcm: () => {},
      onClosed: (expected) => closed.push(expected),
      command: process.execPath,
      spawnProcess: (command, _args, logger) => new FfmpegProcess(command, ["-e", "process.exit(0)"], logger),
    });
    for (let i = 0; i < 50 && closed.length === 0; i++) {
      decoder.write(Buffer.alloc(64 * 1024));
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(closed).toEqual([false]);
  });

  it("reports a missing binary as closed(false)", async () => {
    const closed: boolean[] = [];
    const decoder = new MicDecoder({
      format: "opus-webm",
      sessionId: "s",
      line: 1,
      logger: silentLogger(),
      onPcm: () => {},
      onClosed: (expected) => closed.push(expected),
      command: "/nonexistent/ffmpeg-for-test",
    });
    decoder.write(Buffer.alloc(1024));
    await new Promise((r) => setTimeout(r, 100));
    expect(closed).toEqual([false]);
  });
});

// --- real ffmpeg: level and sample count through the actual decoder command ---

function hasFfmpegWithOpus(): boolean {
  try {
    return execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).includes(
      "libopus",
    );
  } catch {
    return false;
  }
}

const FFMPEG = hasFfmpegWithOpus();
const TONE_SECONDS = 6;
/** Peak amplitude of the test tone: lavfi's sine is 1/8 full scale, x2 = 0.25 = -12 dBFS. */
const TONE_PEAK_DB = -12.04;

describe.skipIf(!FFMPEG)("MicDecoder with real ffmpeg (Opus generated at test time)", () => {
  let dir = "";
  const fixtures = new Map<string, Buffer>();

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "mic-decoder-test-"));
    const make = (name: string, channelFilter: string, container: string[]) => {
      const file = join(dir, name);
      execFileSync(
        "ffmpeg",
        [
          ...["-hide_banner", "-loglevel", "error", "-y"],
          ...["-f", "lavfi", "-i", `sine=frequency=1000:sample_rate=48000:duration=${TONE_SECONDS}`],
          ...["-af", `volume=2,${channelFilter}`],
          ...["-c:a", "libopus", "-b:a", "96k"],
          ...container,
          file,
        ],
        { stdio: "ignore" },
      );
      fixtures.set(name, readFileSync(file));
    };
    // Mono track, and the dual-mono stereo track Chrome's MediaRecorder produces from a mono mic.
    make("mono.webm", "aformat=channel_layouts=mono", ["-live", "1", "-f", "webm"]);
    make("stereo.webm", "pan=stereo|c0=c0|c1=c0", ["-live", "1", "-f", "webm"]);
    make("stereo.ogg", "pan=stereo|c0=c0|c1=c0", ["-f", "ogg"]);
    // Not Opus: the same tone as FLAC in a Matroska container (passes the server's EBML magic check).
    const flac = join(dir, "flac.mkv");
    execFileSync(
      "ffmpeg",
      [
        ...["-hide_banner", "-loglevel", "error", "-y"],
        ...["-f", "lavfi", "-i", `sine=frequency=1000:sample_rate=48000:duration=${TONE_SECONDS}`],
        ...["-c:a", "flac", "-live", "1", "-f", "matroska", flac],
      ],
      { stdio: "ignore" },
    );
    fixtures.set("flac.mkv", readFileSync(flac));
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Feeds `bytes` through a real decoder in three bursts (like 2 s MediaRecorder chunks arriving), each burst cut into
   * random slice sizes, with a pause between bursts. Returns all decoded samples and when the first ones arrived.
   */
  async function decode(format: LiveMicFormat, bytes: Buffer, seed: number) {
    const samples: Float32Array[] = [];
    let firstPcmAfterMs: number | null = null;
    let audioAfterFirstBurst = false;
    let closedExpected: boolean | null = null;
    const startedAt = Date.now();
    const done = new Promise<void>((resolve) => {
      const decoder = new MicDecoder({
        format,
        sessionId: "s",
        line: 1,
        logger: silentLogger(),
        onPcm: (s) => {
          if (firstPcmAfterMs === null) firstPcmAfterMs = Date.now() - startedAt;
          samples.push(s);
        },
        onClosed: (expected) => {
          closedExpected = expected;
          resolve();
        },
      });
      void (async () => {
        const rand = seededRandom(seed);
        const bursts = 3;
        const burstBytes = Math.ceil(bytes.length / bursts);
        for (let b = 0; b < bursts; b++) {
          const end = Math.min(bytes.length, (b + 1) * burstBytes);
          let pos = b * burstBytes;
          while (pos < end) {
            const size = Math.min(end - pos, 1 + Math.floor(rand() * 6_000));
            decoder.write(bytes.subarray(pos, pos + size));
            pos += size;
          }
          if (b === 0) {
            // Only the first burst (~2 s) is in: the decoder must deliver audio now, not wait for more input.
            const deadline = Date.now() + 1_500;
            while (firstPcmAfterMs === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
            audioAfterFirstBurst = firstPcmAfterMs !== null;
          } else {
            await new Promise((r) => setTimeout(r, 150));
          }
        }
        decoder.end();
      })();
    });
    await done;
    const total = samples.reduce((n, s) => n + s.length, 0);
    const all = new Float32Array(total);
    let o = 0;
    for (const s of samples) {
      all.set(s, o);
      o += s.length;
    }
    return { all, firstPcmAfterMs, audioAfterFirstBurst, closedExpected };
  }

  it.each([
    ["mono.webm", "opus-webm", 1],
    ["stereo.webm", "opus-webm", 2],
    ["stereo.ogg", "opus-ogg", 3],
  ] as const)("decodes %s fed in bursts of random slices: full length, unity level", async (name, format, seed) => {
    const { all, firstPcmAfterMs, audioAfterFirstBurst, closedExpected } = await decode(format, fixtures.get(name)!, seed);
    expect(closedExpected).toBe(true);
    // Every sample, give or take one 20 ms Opus frame.
    expect(Math.abs(all.length - TONE_SECONDS * 48_000)).toBeLessThanOrEqual(960);
    // First audio after the first burst alone (no probing delay waiting for more input).
    expect(audioAfterFirstBurst).toBe(true);
    expect(firstPcmAfterMs).toBeLessThan(1_500);
    // Level: RMS of a sine = peak - 3.01 dB; dual mono must not gain +3 dB and mono must not lose 6 dB.
    const level = toDb(rms(all, 9_600, all.length - 9_600));
    expect(Math.abs(level - (TONE_PEAK_DB - 3.01))).toBeLessThan(0.5);
    let peak = 0;
    for (let i = 9_600; i < all.length - 9_600; i++) peak = Math.max(peak, Math.abs(all[i]!));
    expect(Math.abs(toDb(peak) - TONE_PEAK_DB)).toBeLessThan(0.5);
  }, 20_000);

  it("plays nothing from a non-Opus track in a valid container, and the watchdog then fails the decoder", async () => {
    let samplesOut = 0;
    const closedExpected = await new Promise<boolean>((resolve) => {
      const decoder = new MicDecoder({
        format: "opus-webm",
        sessionId: "s",
        line: 1,
        logger: silentLogger(),
        onPcm: (s) => {
          samplesOut += s.length;
        },
        onClosed: resolve,
        stallMs: 1_500,
      });
      decoder.write(fixtures.get("flac.mkv")!);
    });
    // The decoder is pinned to Opus: another codec's packets produce no PCM (ffmpeg itself may keep running or
    // exit, depending on its version); either way the decoder ends as failed, never as a clean stream.
    expect(samplesOut).toBe(0);
    expect(closedExpected).toBe(false);
  }, 20_000);
});
