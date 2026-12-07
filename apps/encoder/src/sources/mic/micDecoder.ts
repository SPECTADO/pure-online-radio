import type { EventEmitter } from "node:events";
import type { Writable } from "node:stream";
import { LIVE_MIC_DECODER_STALL_MS, LIVE_MIC_MAX_MESSAGE_BYTES, type LiveMicFormat } from "@spectado/shared-types";
import { FfmpegProcess } from "../../process/ffmpegProcess.js";
import type { Logger } from "../../util/logger.js";

/**
 * Downmix to mono that keeps the level for both kinds of browser recording:
 *  - a true mono track passes through unchanged (no rematrix happens at all);
 *  - a stereo track (Chrome records the mic as dual mono) becomes 0.5*L + 0.5*R, i.e. unity for dual mono.
 * libswresample's default stereo->mono matrix is 0.707*L + 0.707*R (+3 dB on dual mono); `rematrix_maxval=1`
 * normalises it to 0.5/0.5. LiveSport's `pan=mono|c0=0.5*c0+0.5*c1` is right for stereo but halves (-6 dB) a mono
 * track, which is why it is not used here. `asetpts=N/SR/TB` then replaces the container timestamps with the sample
 * count, so chunk boundaries and arrival gaps never turn into PTS jumps, drops or duplicated samples.
 */
export const MIC_DECODER_FILTER = "aresample=rematrix_maxval=1,aformat=channel_layouts=mono,asetpts=N/SR/TB";

/**
 * ffmpeg arguments for one connection's decoder: LiveSport's input flags verbatim (timestamps from the wall clock,
 * regenerated PTS, explicit demuxer so nothing is probed by content), mono f32le 48 kHz on stdout instead of
 * PulseAudio. No `-re`: the input is paced by arrival.
 *
 * The transport is Opus only, and the server checks just the container magic, so the decoder itself is pinned:
 * `-c:a libopus` forces the Opus decoder whatever codec the container declares (another codec's packets fail to
 * parse and produce no PCM -- ffmpeg keeps running, and the output watchdog below then fails the decoder),
 * `-map 0:a:0` takes exactly the first audio track, and `-protocol_whitelist pipe` keeps the demuxer from opening
 * anything but its stdin.
 */
export function micDecoderArgs(format: LiveMicFormat): string[] {
  const demux =
    format === "opus-webm"
      ? ["-fflags", "+genpts+igndts", "-use_wallclock_as_timestamps", "1", "-f", "webm"]
      : ["-fflags", "+genpts", "-use_wallclock_as_timestamps", "1", "-f", "ogg"];
  const input = ["-protocol_whitelist", "pipe", ...demux, "-c:a", "libopus"];
  return [
    "-hide_banner",
    "-loglevel",
    "warning",
    ...input,
    "-i",
    "pipe:0",
    "-map",
    "0:a:0",
    "-vn",
    "-af",
    MIC_DECODER_FILTER,
    "-fflags",
    "+nobuffer",
    "-flags",
    "low_delay",
    "-flush_packets",
    "1",
    "-f",
    "f32le",
    "-ar",
    "48000",
    "-ac",
    "1",
    "pipe:1",
  ];
}

/** What MicDecoder needs from a child process (FfmpegProcess satisfies it; tests inject a fake). */
export interface DecoderProcess extends EventEmitter {
  start(): void;
  readonly stdin: Writable | null;
  kill(signal?: NodeJS.Signals): void;
}

export type DecoderProcessFactory = (command: string, args: string[], logger: Logger) => DecoderProcess;

export interface MicDecoderStats {
  chunksIn: number;
  bytesIn: number;
  /** Chunks refused because the decoder was ending, closed or failed. */
  droppedChunks: number;
  samplesOut: number;
  /** Largest number of bytes waiting in ffmpeg's stdin pipe (backpressure high-water mark). */
  maxPendingBytes: number;
  /** 1 when the decoder was failed because it produced no PCM for `stallMs` although chunks were written. */
  stalls: number;
  stderrLines: number;
}

export interface MicDecoderOptions {
  format: LiveMicFormat;
  sessionId: string;
  /** Connection number within the session (logs only). */
  line: number;
  logger: Logger;
  /** Decoded mono 48 kHz samples. Each array is freshly allocated and owned by the receiver. */
  onPcm: (samples: Float32Array) => void;
  /**
   * The process is gone and every decoded sample has been delivered. `expected` is false when it exited without
   * `end()`/`abort()` being called first (crash, spawn failure, corrupt stream) or after a backlog failure.
   */
  onClosed: (expected: boolean) => void;
  command?: string;
  /** After `end()`, the process is SIGKILLed if it has not exited within this long. */
  killAfterMs?: number;
  /**
   * Memory bound for the stdin pipe: input waiting beyond this fails the decoder (-> 4500, the client reconnects
   * with a fresh recorder) rather than dropping a mid-stream chunk, which would corrupt the container stream anyway.
   * A stuck ffmpeg is normally caught much earlier by `stallMs`.
   */
  maxPendingBytes?: number;
  /**
   * Output watchdog: a chunk was written and no PCM has come out for this long -> the decoder is stuck (not reading
   * its input, or reading it without producing samples) and fails, so the client is told to reconnect (4500)
   * instead of the session staying `live` and silent. The clock starts at a write, never at spawn, and any decoded
   * output stops it until the next write. 0 disables it.
   */
  stallMs?: number;
  spawnProcess?: DecoderProcessFactory;
}

const DEFAULT_KILL_AFTER_MS = 2_000;
const DEFAULT_MAX_PENDING_BYTES = 2 * LIVE_MIC_MAX_MESSAGE_BYTES;
/**
 * 6 s (LIVE_MIC_DECODER_STALL_MS): ffmpeg answers a chunk within milliseconds (measured 2-8 ms per 250 ms chunk on
 * the image's ffmpeg 5.1.9), so this is far beyond a healthy decoder's delay (including a first chunk that only
 * carries headers) and still well inside the 20 s reconnect grace. Deliberately not tied to the timeslice: three
 * 250 ms timeslices would fail a decoder after a short network hiccup between two chunks.
 */
export const DEFAULT_MIC_DECODER_STALL_MS = LIVE_MIC_DECODER_STALL_MS;
/** ffmpeg stderr lines logged per decoder; the rest are only counted. */
const MAX_LOGGED_STDERR_LINES = 20;

const defaultSpawn: DecoderProcessFactory = (command, args, logger) => new FfmpegProcess(command, args, logger);

/**
 * One websocket connection's decoder: a disposable ffmpeg fed whole MediaRecorder chunks on stdin, producing mono
 * f32le 48 kHz on stdout. Never reused across connections (a reconnect starts a fresh recorder, and WebM chunks
 * after the first carry no header). Every handler is bound to this instance's own process, so an old decoder
 * closing can never touch a newer one (the LiveSport VAT-715 lesson).
 *
 * stdin has an error listener, so EPIPE from a dead ffmpeg is logged instead of crashing the encoder.
 */
export class MicDecoder {
  readonly stats: MicDecoderStats = {
    chunksIn: 0,
    bytesIn: 0,
    droppedChunks: 0,
    samplesOut: 0,
    maxPendingBytes: 0,
    stalls: 0,
    stderrLines: 0,
  };

  private readonly process: DecoderProcess;
  private readonly logger: Logger;
  private readonly onPcm: (samples: Float32Array) => void;
  private readonly onClosed: (expected: boolean) => void;
  private readonly killAfterMs: number;
  private readonly maxPendingBytes: number;
  private readonly stallMs: number;
  private readonly context: { sessionId: string; line: number; format: LiveMicFormat };
  private carry: Buffer | null = null;
  private ending = false;
  private aborted = false;
  private failed = false;
  private closedNotified = false;
  private killTimer: NodeJS.Timeout | null = null;
  /** Running from a write until the next decoded output (see MicDecoderOptions.stallMs). */
  private stallTimer: NodeJS.Timeout | null = null;

  constructor(options: MicDecoderOptions) {
    this.logger = options.logger;
    this.onPcm = options.onPcm;
    this.onClosed = options.onClosed;
    this.killAfterMs = options.killAfterMs ?? DEFAULT_KILL_AFTER_MS;
    this.maxPendingBytes = options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES;
    this.stallMs = options.stallMs ?? DEFAULT_MIC_DECODER_STALL_MS;
    this.context = { sessionId: options.sessionId, line: options.line, format: options.format };

    const spawnProcess = options.spawnProcess ?? defaultSpawn;
    const proc = spawnProcess(options.command ?? "ffmpeg", micDecoderArgs(options.format), this.logger);
    this.process = proc;
    proc.on("stdout", (chunk: Buffer) => this.handleStdout(chunk));
    proc.on("stderr", (line: string) => this.handleStderr(line));
    proc.on("error", (err: Error) => this.handleError(err));
    proc.on("close", (code: number | null, signal: NodeJS.Signals | null) => this.handleClose(code, signal));
    proc.start();
    const stdin = proc.stdin;
    if (stdin) {
      stdin.on("error", (err: Error) => {
        if (this.closedNotified || this.aborted || this.failed) return;
        this.logger.warn({ ...this.context, err }, "mic decoder stdin error");
      });
    }
  }

  /** True once the process is gone and `onClosed` has been called. */
  get closed(): boolean {
    return this.closedNotified;
  }

  /** Writes one whole chunk to ffmpeg. Returns false when it was refused (decoder ending, closed or failed). */
  write(chunk: Buffer): boolean {
    const stdin = this.process.stdin;
    if (this.ending || this.aborted || this.failed || this.closedNotified || !stdin || !stdin.writable) {
      this.stats.droppedChunks += 1;
      return false;
    }
    const pending = stdin.writableLength + chunk.length;
    if (pending > this.maxPendingBytes) {
      this.stats.droppedChunks += 1;
      this.logger.error({ ...this.context, pendingBytes: pending }, "mic decoder is not consuming its input; failing it");
      this.fail();
      return false;
    }
    if (pending > this.stats.maxPendingBytes) this.stats.maxPendingBytes = pending;
    this.stats.chunksIn += 1;
    this.stats.bytesIn += chunk.length;
    stdin.write(chunk);
    this.armStallTimer();
    return true;
  }

  /** Graceful end: closes stdin so ffmpeg decodes what it has and exits; SIGKILL after `killAfterMs`. */
  end(): void {
    if (this.ending || this.aborted || this.closedNotified) return;
    this.ending = true;
    // From here the kill timer bounds the process; a final chunk too short to decode is not a stall.
    this.clearStallTimer();
    try {
      this.process.stdin?.end();
    } catch {
      // the error listener reports it; the kill timer below still applies
    }
    this.armKillTimer();
  }

  /** Immediate end: output is discarded from now on and the process is killed. */
  abort(): void {
    if (this.aborted || this.closedNotified) return;
    this.aborted = true;
    this.carry = null;
    this.clearStallTimer();
    this.kill();
  }

  private fail(): void {
    if (this.failed) return;
    this.failed = true;
    this.clearStallTimer();
    this.kill();
  }

  private armStallTimer(): void {
    if (this.stallTimer || !(this.stallMs > 0)) return;
    this.stallTimer = setTimeout(() => {
      this.stallTimer = null;
      if (this.ending || this.aborted || this.failed || this.closedNotified) return;
      this.stats.stalls += 1;
      this.logger.error(
        { ...this.context, stallMs: this.stallMs, chunksIn: this.stats.chunksIn, samplesOut: this.stats.samplesOut },
        "mic decoder produced no audio for the chunks it was given; failing it",
      );
      this.fail();
    }, this.stallMs);
    this.stallTimer.unref?.();
  }

  private clearStallTimer(): void {
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = null;
  }

  private kill(): void {
    try {
      this.process.stdin?.destroy();
    } catch {
      // ignore
    }
    try {
      this.process.kill("SIGKILL");
    } catch {
      // already gone
    }
  }

  private armKillTimer(): void {
    if (this.killTimer) return;
    this.killTimer = setTimeout(() => {
      this.killTimer = null;
      if (this.closedNotified) return;
      this.logger.warn({ ...this.context }, "mic decoder did not exit after its input ended; killing it");
      this.kill();
    }, this.killAfterMs);
    this.killTimer.unref?.();
  }

  private handleStdout(chunk: Buffer): void {
    if (this.aborted || this.closedNotified) return;
    let bytes = chunk;
    if (this.carry) {
      bytes = Buffer.concat([this.carry, chunk]);
      this.carry = null;
    }
    const usable = bytes.length - (bytes.length % 4);
    if (usable < bytes.length) this.carry = Buffer.from(bytes.subarray(usable));
    if (usable === 0) return;
    const samples = new Float32Array(usable / 4);
    new Uint8Array(samples.buffer).set(bytes.subarray(0, usable));
    this.stats.samplesOut += samples.length;
    // Output progress: the watchdog rests until the next chunk is written.
    this.clearStallTimer();
    this.onPcm(samples);
  }

  private handleStderr(line: string): void {
    this.stats.stderrLines += 1;
    if (this.stats.stderrLines <= MAX_LOGGED_STDERR_LINES) this.logger.warn({ ...this.context, line }, "mic decoder ffmpeg");
  }

  private handleError(err: Error): void {
    this.logger.error({ ...this.context, err }, "mic decoder process error");
    // A spawn failure may never be followed by "close"; report it now (once).
    this.failed = true;
    this.kill();
    this.notifyClosed(false);
  }

  private handleClose(code: number | null, signal: NodeJS.Signals | null): void {
    const expected = (this.ending || this.aborted) && !this.failed;
    const log = { ...this.context, code, signal, ...this.stats };
    if (expected) this.logger.info(log, "mic decoder exited");
    else this.logger.warn(log, "mic decoder exited unexpectedly");
    this.notifyClosed(expected);
  }

  private notifyClosed(expected: boolean): void {
    if (this.closedNotified) return;
    this.closedNotified = true;
    if (this.killTimer) clearTimeout(this.killTimer);
    this.killTimer = null;
    this.clearStallTimer();
    this.carry = null;
    this.onClosed(expected);
  }
}
