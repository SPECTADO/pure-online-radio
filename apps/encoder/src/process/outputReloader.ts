import { streamPipelineDifferences, toPipelineSettings, type StreamSettingsDTO } from "@spectado/shared-types";
import type { Logger } from "../util/logger.js";
import type { OutputChoice, OutputHost } from "./outputHost.js";

/** How long a reload waits for the new output to report healthy before it answers "not healthy". */
export const RELOAD_HEALTH_TIMEOUT_MS = 10_000;
/**
 * The new output must stay healthy this long before the reload answers "applied". An HLS pipeline counts as healthy
 * from the moment its ffmpeg is spawned, so without this an ffmpeg that dies right away (and is respawned with
 * backoff, dying again) would be acked as on air.
 */
export const RELOAD_HEALTH_STABLE_MS = 1_500;
const HEALTH_POLL_MS = 250;

export interface OutputReloaderDeps {
  host: OutputHost;
  /** GET /internal/stream-settings; null when the api could not be read. */
  fetchSettings: () => Promise<StreamSettingsDTO | null>;
  /** createOutputPipeline() bound to the encoder's config/logger. Must not start anything. */
  build: (settings: StreamSettingsDTO) => OutputChoice;
  /** Publishes a `status.error` for the output (the refusal of Icecast mode). */
  reportRefusal: (message: string) => void;
  logger: Logger;
  /**
   * Called when a reload has finished, either way, before its ack goes out: the encoder publishes a heartbeat
   * there, so the api knows what runs now by the time the ack (and the panel's refetch) reaches it.
   */
  onSettled?: () => void;
  healthTimeoutMs?: number;
  healthStableMs?: number;
  healthPollMs?: number;
}

/**
 * "Apply and Restart" (`radio.encoder.cmd.output.reload`, v0.6.0): re-reads the saved stream settings and swaps the output
 * pipeline through the OutputHost. The mixer, queue, live mic and relay keep running -- only the output ffmpeg
 * (and gpac for LL-HLS) is replaced, so listeners drop for a few seconds while the FIFO has no reader.
 *
 * Resolves once the new output is healthy and has stayed so for RELOAD_HEALTH_STABLE_MS; rejects (-> ack ok:false
 * with the message) when:
 *  - the settings cannot be read: nothing changes, the old output keeps running;
 *  - the new pipeline's start() throws: OutputHost restarts the previous pipeline (old output, old settings);
 *  - Icecast is refused (no ICECAST_SOURCE_PASSWORD): HLS runs from the new settings, as at boot, and the refusal
 *    stays in the heartbeat's `outputError`;
 *  - the new output is not (stably) healthy within RELOAD_HEALTH_TIMEOUT_MS: the new pipeline stays in place and keeps
 *    retrying with the supervisor's backoff (not rolled back -- the saved settings are what runs, just not
 *    healthy yet); the reason is in the answer and in the heartbeat's `outputError` while it lasts.
 * A reload whose settings match the running pipeline swaps nothing (no listener drop).
 * Reloads are serialized: a second one waits for the first.
 */
export class OutputReloader {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: OutputReloaderDeps) {}

  reload(): Promise<void> {
    const run = this.chain.then(() => this.reloadNow()).finally(() => {
      try {
        this.deps.onSettled?.();
      } catch (err) {
        this.deps.logger.warn({ err }, "output reload: onSettled failed");
      }
    });
    this.chain = run.catch(() => {});
    return run;
  }

  private async reloadNow(): Promise<void> {
    const { host, logger } = this.deps;
    const settings = await this.deps.fetchSettings();
    if (!settings) {
      throw new Error("could not read the saved stream settings from the api; the output was not changed");
    }
    const choice = this.deps.build(settings);
    const applied = { updatedAt: settings.updatedAt, settings, refusal: choice.refusal };
    const wanted = toPipelineSettings(choice.pipeline.outputMode, settings);
    const differences = streamPipelineDifferences(wanted, host.runningSettings);

    if (differences.length === 0) {
      logger.info({ settings: wanted }, "output reload: already running these settings; nothing restarted");
      await host.markApplied(applied);
    } else {
      logger.info({ from: host.runningSettings, to: wanted, differences }, "output reload: swapping the output pipeline");
      await host.swap(choice.pipeline, applied);
    }

    if (choice.refusal) {
      logger.error({ refusal: choice.refusal }, "refusing the saved output mode");
      this.deps.reportRefusal(choice.refusal);
      throw new Error(choice.refusal);
    }

    if (await this.waitUntilHealthy()) {
      logger.info({ outputMode: host.outputMode }, "output reload: the output is healthy");
      return;
    }
    const seconds = Math.round((this.deps.healthTimeoutMs ?? RELOAD_HEALTH_TIMEOUT_MS) / 1000);
    const reason = host.outputError ?? (host.outputMode === "ICECAST" ? "no progress from the Icecast push" : "the encoder is not running");
    throw new Error(`the new ${host.outputMode === "ICECAST" ? "Icecast" : "HLS"} output is not healthy after ${seconds} s (${reason}); it keeps retrying`);
  }

  /**
   * True once the output has been healthy for `healthStableMs` without a gap. The timeout bounds how long it may
   * take to BECOME healthy: a streak that is still running at the deadline is allowed to finish.
   */
  private async waitUntilHealthy(): Promise<boolean> {
    const timeoutMs = this.deps.healthTimeoutMs ?? RELOAD_HEALTH_TIMEOUT_MS;
    const stableMs = this.deps.healthStableMs ?? RELOAD_HEALTH_STABLE_MS;
    const pollMs = this.deps.healthPollMs ?? HEALTH_POLL_MS;
    const deadline = Date.now() + timeoutMs;
    let healthySince: number | null = null;
    for (;;) {
      const now = Date.now();
      if (this.deps.host.isHealthy()) {
        healthySince ??= now;
        if (now - healthySince >= stableMs) return true;
      } else {
        healthySince = null;
        if (now >= deadline) return false;
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
}
