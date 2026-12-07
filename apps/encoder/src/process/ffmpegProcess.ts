import { spawn, type ChildProcessByStdio } from "node:child_process";
import { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";
import type { Logger } from "../util/logger.js";

/**
 * Generic child-process wrapper around ffmpeg (or any other binary, really).
 * Used by masterEncoder.ts / llHlsEncoder.ts for the persistent HLS-encode
 * processes, by the decode sources (queueSource/jingleSource/relaySource),
 * which spawn ffmpeg to produce f32le PCM on stdout and frame it via
 * pcmFraming.ts, and by the live mic's per-connection decoder
 * (sources/mic/micDecoder.ts), which writes the browser's Opus chunks to
 * `stdin` and reads mono f32le from stdout. A writer to `stdin` must attach
 * its own "error" listener to it (EPIPE when ffmpeg has exited).
 *
 * Emits:
 *   - "stdout" (chunk: Buffer)       raw stdout bytes (PCM for decode sources)
 *   - "stderr" (line: string)        ffmpeg logs one line at a time
 *   - "exit"   (code, signal)        process has exited
 *   - "close"  (code, signal)        process has exited AND its stdio has been fully read
 *                                    (every "stdout" chunk has been emitted -- "exit" can
 *                                    arrive before the last of them)
 *   - "error"  (err: Error)          failed to spawn / runtime error
 */
export class FfmpegProcess extends EventEmitter {
  private child: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  private stderrCarry = "";

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly logger: Logger,
  ) {
    super();
  }

  start(): void {
    this.logger.info({ command: this.command, args: this.args }, "spawning child process");
    const child = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;

    child.stdout.on("data", (chunk: Buffer) => {
      this.emit("stdout", chunk);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      this.stderrCarry += chunk.toString("utf8");
      const lines = this.stderrCarry.split("\n");
      this.stderrCarry = lines.pop() ?? "";
      for (const line of lines) {
        if (line.length > 0) this.emit("stderr", line);
      }
    });

    child.on("error", (err) => {
      this.logger.error({ err, command: this.command }, "ffmpeg process failed to spawn");
      this.emit("error", err);
    });

    child.on("exit", (code, signal) => {
      this.emit("exit", code, signal);
    });

    child.on("close", (code, signal) => {
      this.emit("close", code, signal);
    });
  }

  /** Standard input stream, for decoders that feed ffmpeg over stdin instead of a URL (the live mic). */
  get stdin(): Writable | null {
    return this.child?.stdin ?? null;
  }

  /** Backpressure for decode sources: stop / restart reading stdout (ffmpeg then blocks on its pipe write). */
  pauseStdout(): void {
    this.child?.stdout.pause();
  }

  resumeStdout(): void {
    this.child?.stdout.resume();
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): void {
    this.child?.kill(signal);
  }
}
