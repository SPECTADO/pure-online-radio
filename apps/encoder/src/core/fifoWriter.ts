import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Logger } from "../util/logger.js";
import { FRAME_BYTES } from "./types.js";

/** Absolute, so the lookup does not depend on PATH (coreutils in the encoder image; macOS and Debian hosts too). */
export const MKFIFO = "/usr/bin/mkfifo";

/**
 * Owns the single, process-lifetime file descriptor for one output's PCM FIFO
 * (PCM_HLS_FIFO_PATH or PCM_ICECAST_FIFO_PATH; created by docker/entrypoint.sh
 * via mkfifo before this process starts, or by open() if it is missing).
 * core/pcmFanOut.ts holds one per output and writes every mixer frame to each
 * output that is on.
 *
 * Critically, we open it with the 'r+' (O_RDWR) flag rather than 'w' (write
 * only). A FIFO opened write-only blocks the open() call until some other
 * process opens the read end, and - worse - a plain write-only writer gets
 * EOF/EPIPE the moment the reader (ffmpeg) exits, so we'd have to reopen the
 * FIFO on every ffmpeg restart and would drop frames/timing in the gap.
 * Opening 'r+' makes this process both a reader and a writer of the pipe
 * simultaneously from the kernel's point of view, so:
 *   - open() never blocks waiting for ffmpeg to show up first, and
 *   - the pipe never sees EOF even while ffmpeg (the other reader) is down,
 *     because *we* still hold a read end open too.
 * processSupervisor.ts restarts the ffmpeg side independently; this fd is
 * unaffected by that and is opened exactly once for the process lifetime.
 *
 * It's also opened O_NONBLOCK, which is just as critical: writes come from
 * the mixer tick on the main thread, and once the reader stops draining
 * (ffmpeg crashed/restarting, or stalled behind a dead gpac in LL mode) the
 * 64 KiB pipe buffer fills in ~170ms. A *blocking* write would then park the
 * whole event loop inside write(2) forever -- including the very setTimeout
 * that would respawn ffmpeg, since nothing else ever reads this pipe. With
 * O_NONBLOCK a full pipe is just EAGAIN and the frame is dropped.
 */
/**
 * After drain() (an output's ffmpeg is about to start), drops are not logged for this long: a fresh ffmpeg opens the
 * pipe and (Icecast) connects its outputs before it reads steadily, and the frames it misses then are expected.
 */
export const START_DROP_QUIET_MS = 5_000;

export class FifoWriter {
  private fd: number | null = null;
  /** Unwritten tail of a frame that only partly fit (a non-blocking write of
   * FRAME_BYTES > PIPE_BUF can be short). Flushed before the next frame so the
   * f32le stereo sample alignment of the stream is never broken. */
  private pending: Buffer | null = null;
  private droppedFrames = 0;
  private lastDropLogAt = 0;
  private quietUntil = 0;

  constructor(
    private readonly path: string,
    private readonly logger: Logger,
  ) {}

  /**
   * Opens the FIFO (never blocks -- see the class comment), creating it first if it does not exist: the dev stack's
   * hot reload restarts this process without re-running the container command that makes the FIFOs. Call once at
   * startup.
   */
  open(): void {
    if (this.fd !== null) return;
    this.ensureFifo();
    this.fd = fs.openSync(this.path, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
    this.logger.info({ path: this.path }, "opened PCM FIFO for writing");
  }

  private ensureFifo(): void {
    try {
      if (fs.statSync(this.path).isFIFO()) return;
      throw new Error(`${this.path} exists and is not a FIFO`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    fs.mkdirSync(path.dirname(this.path), { recursive: true });
    execFileSync(MKFIFO, [this.path]);
  }

  /**
   * Empties the pipe through this process's own read end and forgets a partly written frame, so the next reader
   * starts on a frame boundary with current audio instead of what was left unread when the previous reader stopped.
   * Call only while no other process reads the FIFO (before its output's ffmpeg starts). Returns the bytes dropped.
   */
  drain(): number {
    if (this.fd === null) return 0;
    this.pending = null;
    this.quietUntil = Date.now() + START_DROP_QUIET_MS;
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    for (;;) {
      let read: number;
      try {
        read = fs.readSync(this.fd, chunk, 0, chunk.length, null);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EAGAIN") {
          this.logger.warn({ err, path: this.path }, "PCM FIFO drain failed");
        }
        break;
      }
      if (read <= 0) break;
      total += read;
    }
    return total;
  }

  /**
   * Writes one frame (expected to be FRAME_BYTES long) to the FIFO, without
   * ever blocking. Best-effort: when the pipe is full (EAGAIN -- the normal
   * state while ffmpeg is restarting) or a write fails, the frame is dropped
   * whole rather than thrown, because losing 20ms of audio is always
   * preferable to crashing or stalling the mixer's tick loop. Drops are
   * logged rate-limited, not per frame.
   */
  writeFrame(buf: Buffer): void {
    if (this.fd === null) {
      throw new Error("FifoWriter.writeFrame called before open()");
    }
    if (buf.length !== FRAME_BYTES) {
      this.logger.warn({ expected: FRAME_BYTES, actual: buf.length }, "writeFrame called with unexpected frame size");
    }

    if (this.pending) {
      const written = this.tryWrite(this.pending);
      if (written < this.pending.length) {
        this.pending = this.pending.subarray(written);
        this.noteDroppedFrame();
        return;
      }
      this.pending = null;
    }

    const written = this.tryWrite(buf);
    if (written === 0) {
      this.noteDroppedFrame();
    } else if (written < buf.length) {
      // Copy: the caller may reuse its buffer (e.g. the shared silence frame).
      this.pending = Buffer.from(buf.subarray(written));
    }
  }

  /** Returns bytes written; 0 on a full pipe or a write error. */
  private tryWrite(buf: Buffer): number {
    try {
      return fs.writeSync(this.fd!, buf);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EAGAIN") {
        this.logger.warn({ err }, "PCM FIFO write failed; dropping frame");
      }
      return 0;
    }
  }

  private noteDroppedFrame(): void {
    const now = Date.now();
    if (now < this.quietUntil) return;
    this.droppedFrames++;
    if (now - this.lastDropLogAt >= 10_000) {
      this.logger.warn(
        { droppedFrames: this.droppedFrames, path: this.path },
        "PCM FIFO full (encoder ffmpeg not reading -- restarting?); dropping frames",
      );
      this.lastDropLogAt = now;
      this.droppedFrames = 0;
    }
  }

  close(): void {
    if (this.fd === null) return;
    try {
      fs.closeSync(this.fd);
    } catch (err) {
      this.logger.warn({ err }, "error closing PCM FIFO fd");
    } finally {
      this.fd = null;
      this.pending = null;
    }
  }
}
