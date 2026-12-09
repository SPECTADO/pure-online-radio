import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrackDirectiveDTO } from "@spectado/shared-types";
import { silentLogger } from "../__tests__/helpers.js";
import { FRAME_BYTES } from "../core/types.js";

type FakeProc = EventEmitter & {
  args: string[];
  start(): void;
  kill: ReturnType<typeof vi.fn>;
  pauseStdout: ReturnType<typeof vi.fn>;
  resumeStdout: ReturnType<typeof vi.fn>;
};
const holder: { proc: FakeProc | null } = { proc: null };
vi.mock("../process/ffmpegProcess.js", () => ({
  FfmpegProcess: class extends EventEmitter {
    kill = vi.fn();
    pauseStdout = vi.fn();
    resumeStdout = vi.fn();
    constructor(
      _command: string,
      readonly args: string[],
    ) {
      super();
      holder.proc = this as never;
    }
    start(): void {}
  },
}));

const { LIBRARY_FORMAT_WHITELIST, QueueSource, REMOTE_STALL_TIMEOUT_MS, remoteInputArgs } = await import("./queueSource.js");
const { HTTP_USER_AGENT } = await import("../util/appVersion.js");

function directive(mediaKind: TrackDirectiveDTO["mediaKind"], url = "https://cdn.example/ep.mp3"): TrackDirectiveDTO {
  return {
    type: "track",
    requestId: "r",
    mediaKind,
    mediaId: "m",
    title: "t",
    artist: null,
    coverArtUrl: null,
    durationMs: 60_000,
    url,
    urlExpiresAt: new Date(0).toISOString(),
    mixInPointMs: null,
    mixInDurationMs: null,
    mixOutPointMs: null,
    mixOutDurationMs: null,
  };
}

/** Pushes `n` whole frames through ffmpeg's stdout. */
function emitFrames(n: number): void {
  holder.proc!.emit("stdout", Buffer.alloc(FRAME_BYTES * n));
}

/** Reads the ring dry (as the mixer would); returns how many frames came out. */
function drain(src: InstanceType<typeof QueueSource>): number {
  let n = 0;
  while (src.getFrame()) n++;
  return n;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("QueueSource end detection", () => {
  it("does not end on 'exit' while stdout can still deliver; ends after 'close' and drain", () => {
    const src = new QueueSource({ mediaId: "m", url: "http://x" } as never, silentLogger());
    const ended = vi.fn();
    src.on("ended", ended);
    holder.proc!.emit("exit", 0, null);
    expect(src.getFrame()).toBeNull();
    expect(ended).not.toHaveBeenCalled();
    // last chunk arrives after 'exit'
    holder.proc!.emit("stdout", Buffer.alloc(FRAME_BYTES));
    holder.proc!.emit("close", 0, null);
    expect(src.getFrame()).not.toBeNull();
    expect(ended).not.toHaveBeenCalled();
    expect(src.getFrame()).toBeNull();
    expect(ended).toHaveBeenCalledWith(false);
  });
});

describe("QueueSource ffmpeg argv", () => {
  it("PODCAST: remote input options sit between -re and -i, with the user agent and rw_timeout", () => {
    new QueueSource(directive("PODCAST"), silentLogger()).destroy();
    const args = holder.proc!.args;
    const re = args.indexOf("-re");
    const input = args.indexOf("-i");
    expect(args.slice(re + 1, input)).toEqual(remoteInputArgs(HTTP_USER_AGENT));
    expect(args[input + 1]).toBe("https://cdn.example/ep.mp3");
    expect(args[args.indexOf("-user_agent") + 1]).toBe(HTTP_USER_AGENT);
    expect(HTTP_USER_AGENT).toMatch(/^SpectadoRadio\/\d+\.\d+\.\d+ /);
    expect(args[args.indexOf("-rw_timeout") + 1]).toBe("10000000");
    expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("http,https,tcp,tls,crypto");
    expect(args).not.toContain("-reconnect_at_eof");
    // A non-seekable resource must not restart from byte 0 after a drop.
    expect(args).not.toContain("-reconnect_streamed");
    // Redirects are followed (and checked) by the api's proxy only; no playlist demuxer.
    expect(args[args.indexOf("-max_redirects") + 1]).toBe("0");
    expect(args[args.indexOf("-format_whitelist") + 1]).not.toMatch(/hls/);
  });

  it("SONG: only a plain audio container over http(s) (no playlist, no other protocol), -ss still before -i", () => {
    new QueueSource(directive("SONG", "http://garage:3900/b/f.mp3"), silentLogger(), 1_500).destroy();
    expect(holder.proc!.args).toEqual([
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "warning",
      "-re",
      "-protocol_whitelist",
      "http,https,tcp,tls,crypto",
      "-max_redirects",
      "0",
      "-format_whitelist",
      LIBRARY_FORMAT_WHITELIST,
      "-ss",
      "1.500",
      "-i",
      "http://garage:3900/b/f.mp3",
      "-f",
      "f32le",
      "-ar",
      "48000",
      "-ac",
      "2",
      "pipe:1",
    ]);
  });
});

describe("QueueSource podcast stall watchdog", () => {
  it("no frames before the stall timeout -> SIGKILL, stalled, then 'ended' failed=true", () => {
    vi.useFakeTimers();
    const src = new QueueSource(directive("PODCAST"), silentLogger());
    const ended = vi.fn();
    src.on("ended", ended);
    vi.advanceTimersByTime(REMOTE_STALL_TIMEOUT_MS - 1_000);
    expect(holder.proc!.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(holder.proc!.kill).toHaveBeenCalledWith("SIGKILL");
    expect(src.stalled).toBe(true);

    holder.proc!.emit("close", null, "SIGKILL");
    expect(src.getFrame()).toBeNull();
    expect(ended).toHaveBeenCalledWith(true);
  });

  it("a mid-episode stall after >= 50 frames ends normally (failed=false) once drained", () => {
    vi.useFakeTimers();
    const src = new QueueSource(directive("PODCAST"), silentLogger());
    const ended = vi.fn();
    src.on("ended", ended);
    emitFrames(60);
    vi.advanceTimersByTime(REMOTE_STALL_TIMEOUT_MS);
    expect(holder.proc!.kill).toHaveBeenCalledWith("SIGKILL");
    expect(src.stalled).toBe(true);

    holder.proc!.emit("close", null, "SIGKILL");
    expect(drain(src)).toBe(60);
    expect(ended).toHaveBeenCalledWith(false);
  });

  it("frames arriving keep the watchdog quiet", () => {
    vi.useFakeTimers();
    const src = new QueueSource(directive("PODCAST"), silentLogger());
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(REMOTE_STALL_TIMEOUT_MS - 5_000);
      emitFrames(1);
      drain(src);
    }
    expect(holder.proc!.kill).not.toHaveBeenCalled();
    expect(src.stalled).toBe(false);
    src.destroy();
  });

  it("destroy() clears the watchdog (only the destroy kill, never a SIGKILL afterward)", () => {
    vi.useFakeTimers();
    const src = new QueueSource(directive("PODCAST"), silentLogger());
    src.destroy();
    expect(holder.proc!.kill).toHaveBeenCalledTimes(1);
    expect(holder.proc!.kill).not.toHaveBeenCalledWith("SIGKILL");
    vi.advanceTimersByTime(REMOTE_STALL_TIMEOUT_MS * 2);
    expect(holder.proc!.kill).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("natural EOF clears the watchdog; SONG never starts one", () => {
    vi.useFakeTimers();
    const src = new QueueSource(directive("PODCAST"), silentLogger());
    emitFrames(1);
    holder.proc!.emit("close", 0, null);
    expect(vi.getTimerCount()).toBe(0);
    drain(src);

    new QueueSource(directive("SONG"), silentLogger());
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("QueueSource backpressure", () => {
  it("pauses stdout at the high-water mark instead of dropping frames, resumes once drained", () => {
    const src = new QueueSource(directive("PODCAST"), silentLogger());
    // A post-stall -re burst: far more than the 250-frame ring, delivered in pipe-sized chunks while paused
    // chunks stop arriving (the fake honours the pause by only emitting while not paused).
    let delivered = 0;
    const total = 1_000;
    const pump = () => {
      while (delivered < total && holder.proc!.pauseStdout.mock.calls.length === holder.proc!.resumeStdout.mock.calls.length) {
        emitFrames(8);
        delivered += 8;
      }
    };
    pump();
    expect(holder.proc!.pauseStdout).toHaveBeenCalledTimes(1);
    let played = 0;
    while (played < total) {
      if (!src.getFrame()) break;
      played++;
      pump();
    }
    expect(played).toBe(total); // nothing dropped
    expect(holder.proc!.resumeStdout.mock.calls.length).toBeGreaterThan(0);
    src.destroy();
  });

  it("a paused stream is not a stall", () => {
    vi.useFakeTimers();
    const src = new QueueSource(directive("PODCAST"), silentLogger());
    emitFrames(210); // past the high-water mark -> paused
    expect(holder.proc!.pauseStdout).toHaveBeenCalled();
    vi.advanceTimersByTime(REMOTE_STALL_TIMEOUT_MS * 2);
    expect(holder.proc!.kill).not.toHaveBeenCalled();
    src.destroy();
  });

  it("library formats: plain containers only, nothing that opens further URLs or files", () => {
    const formats = LIBRARY_FORMAT_WHITELIST.split(",");
    for (const wanted of ["mp3", "aac", "mov", "ogg", "wav", "flac", "matroska"]) expect(formats).toContain(wanted);
    for (const refused of ["hls", "concat", "applehttp", "dash", "mpegts", "rtsp", "sdp", "image2", "lavfi"]) {
      expect(formats).not.toContain(refused);
    }
  });
});
