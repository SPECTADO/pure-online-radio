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
/** Options whose next argv entry is a secret (the Icecast source password, icecastEncoder.ts). */
const SECRET_OPTIONS = new Set(["-password"]);
const REDACTED = "***";

/**
 * argv as it may be logged: the value after a secret option is masked, and so is any password embedded in a
 * URL's userinfo (`scheme://user:secret@host`), in case one is ever passed that way. Pure, for unit tests.
 */
export function redactArgs(args: readonly string[]): string[] {
  return args.map((arg, i) => {
    if (i > 0 && SECRET_OPTIONS.has(args[i - 1]!)) return REDACTED;
    return arg.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/:@\s]*):[^@/\s]*@/i, `$1:${REDACTED}@`);
  });
}

export class FfmpegProcess extends EventEmitter {
  private child: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  private stderrCarry = "";

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly logger: Logger,
    private readonly env?: NodeJS.ProcessEnv,
  ) {
    super();
  }

  start(): void {
    this.logger.info({ command: this.command, args: redactArgs(this.args) }, "spawning child process");
    const child = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "pipe"], env: this.env });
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
      // Node attaches the whole argv to a spawn error (`spawnargs`) and pino serializes an error's own properties,
      // so mask it like the spawn log above -- on the error itself, since listeners may log it too.
      const withArgs = err as Error & { spawnargs?: unknown };
      if (Array.isArray(withArgs.spawnargs)) withArgs.spawnargs = redactArgs(withArgs.spawnargs.map(String));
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
