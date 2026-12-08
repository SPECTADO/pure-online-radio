import type { Logger } from "../util/logger.js";
import type { FfmpegProcess } from "./ffmpegProcess.js";

const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8_000;
/** How long a process must stay up before we consider it "healthy again" and reset backoff to the initial value. */
const HEALTHY_UPTIME_MS = 10_000;
/** stop() escalates to SIGKILL if the process has not exited this long after SIGTERM. */
const STOP_KILL_AFTER_MS = 3_000;

export type ProcessFactory = () => FfmpegProcess;

/**
 * Generic crash/restart supervisor for an FfmpegProcess. Wraps a factory
 * function (so a fresh process + fresh argv can be built on every restart)
 * and, on an unexpected exit, restarts with exponential backoff
 * (500ms -> 1s -> 2s -> 4s, capped at 8s). Backoff resets to 500ms once a
 * respawned process survives HEALTHY_UPTIME_MS, so a single blip doesn't
 * permanently slow down future restarts.
 *
 * Used by masterEncoder.ts (the HLS encode process) and RelaySource (the
 * external relay ingest).
 */
export class ProcessSupervisor {
  private current: FfmpegProcess | null = null;
  private backoffMs = INITIAL_BACKOFF_MS;
  private stopped = true;
  private restartTimer: NodeJS.Timeout | null = null;
  private healthyResetTimer: NodeJS.Timeout | null = null;
  private healthy = false;
  /** Settles when the current process has exited (already settled when none is running). */
  private currentExited: Promise<void> = Promise.resolve();

  constructor(
    private readonly factory: ProcessFactory,
    private readonly logger: Logger,
  ) {}

  start(): void {
    this.stopped = false;
    this.spawn();
  }

  /**
   * Stops supervising and terminates the process. The returned promise settles once it has really exited, so a
   * caller that hands the same resource (the master PCM FIFO) to another process can wait for it -- callers that
   * do not care may ignore it.
   */
  stop(): Promise<void> {
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    if (this.healthyResetTimer) clearTimeout(this.healthyResetTimer);
    this.healthy = false;
    const proc = this.current;
    if (!proc) return Promise.resolve();
    proc.kill("SIGTERM");
    const escalation = setTimeout(() => proc.kill("SIGKILL"), STOP_KILL_AFTER_MS);
    return this.currentExited.finally(() => clearTimeout(escalation));
  }

  /** Whether the currently-supervised process is up and has been considered started. */
  isHealthy(): boolean {
    return this.healthy && !this.stopped;
  }

  private spawn(): void {
    const proc = this.factory();
    this.current = proc;

    let markExited: () => void = () => {};
    this.currentExited = new Promise<void>((resolve) => (markExited = resolve));

    // 'exit' and 'error' both funnel here, guarded so one process schedules at most one restart.
    let handled = false;
    const handleExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (handled) return;
      handled = true;
      markExited();
      this.healthy = false;
      if (this.healthyResetTimer) clearTimeout(this.healthyResetTimer);
      if (this.stopped) {
        this.logger.info({ code, signal }, "supervised process exited after stop()");
        return;
      }
      this.logger.error({ code, signal, nextRestartMs: this.backoffMs }, "supervised process exited unexpectedly; scheduling restart");
      this.restartTimer = setTimeout(() => {
        this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
        this.spawn();
      }, this.backoffMs);
    };

    proc.on("exit", handleExit);
    proc.on("error", () => {
      // A failed spawn (ENOENT/EACCES/EMFILE/EAGAIN...) emits only 'error' in
      // Node -- never 'exit' -- and leaves no pid. Treat it as an exit so the
      // restart/backoff path runs. An 'error' on a live process (e.g. a failed
      // kill) is not an exit; 'exit' will follow if it really died.
      if (proc.pid === undefined) handleExit(null, null);
    });

    proc.start();
    if (proc.pid === undefined) return; // spawn failed; the async 'error' schedules the restart
    this.healthy = true;
    this.healthyResetTimer = setTimeout(() => {
      if (!this.stopped) {
        this.backoffMs = INITIAL_BACKOFF_MS;
      }
    }, HEALTHY_UPTIME_MS);
  }
}
