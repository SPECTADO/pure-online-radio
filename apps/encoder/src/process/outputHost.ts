import {
  toPipelineSettings,
  type StreamOutputMode,
  type StreamPipelineSettings,
  type StreamSettingsDTO,
} from "@spectado/shared-types";
import type { EncoderConfig } from "../config.js";
import type { Logger } from "../util/logger.js";
import { IcecastEncoder } from "./icecastEncoder.js";
import { LowLatencyEncoder } from "./llHlsEncoder.js";
import { MasterEncoder } from "./masterEncoder.js";

/**
 * One output pipeline: MasterEncoder (standard HLS), LowLatencyEncoder (LL-HLS, ffmpeg+gpac) or IcecastEncoder.
 * Each is the master PCM FIFO's only reader while it runs; stop() settles once it has let go of the FIFO.
 */
export interface OutputPipeline {
  readonly outputMode: StreamOutputMode;
  start(): void;
  stop(): Promise<void>;
  isHealthy(): boolean;
}

/**
 * Which settings the running pipeline was built from: `updatedAt` null = the built-in defaults (api unreachable at
 * boot); `refusal` = why the saved mode could not be honoured (Icecast without its source password -> HLS).
 */
export interface AppliedSettings {
  updatedAt: string | null;
  settings: StreamSettingsDTO;
  refusal: string | null;
}

/**
 * Holds the running output pipeline for everything that outlives it (HealthMonitor, the heartbeat, shutdown), so
 * the pipeline can be swapped ("Apply and Restart", OutputReloader) without touching the mixer, queue, live mic or relay:
 * they only write the FIFO, and FifoWriter drops frames while no reader is attached.
 */
export class OutputHost {
  private swapChain: Promise<void> = Promise.resolve();
  private stopped = false;
  private lastError: string | null = null;

  constructor(
    private pipeline: OutputPipeline,
    private applied: AppliedSettings,
  ) {}

  get outputMode(): StreamOutputMode {
    return this.pipeline.outputMode;
  }

  /** `updatedAt` of the stream settings the running pipeline was started with (null = built-in defaults). */
  get appliedSettingsUpdatedAt(): string | null {
    return this.applied.updatedAt;
  }

  /** What RUNS: the running pipeline's mode with the settings it was built from. */
  get runningSettings(): StreamPipelineSettings {
    return toPipelineSettings(this.pipeline.outputMode, this.applied.settings);
  }

  /**
   * For the heartbeat: the refusal of the saved mode if there is one, otherwise -- only while the output is
   * unhealthy -- the last failure the pipeline reported. Null when there is nothing to say.
   */
  get outputError(): string | null {
    if (this.applied.refusal) return this.applied.refusal;
    return this.isHealthy() ? null : this.lastError;
  }

  /** Records a failure the running pipeline reported (e.g. "Icecast push failed, retrying: ..."). */
  noteError(message: string): void {
    this.lastError = message;
  }

  start(): void {
    this.pipeline.start();
  }

  /**
   * Final (shutdown): stops whichever pipeline is running once a swap in flight has finished, and refuses later
   * swaps, so a swap that was still waiting for the old ffmpeg cannot start a new one behind the shutdown.
   */
  stop(): Promise<void> {
    this.stopped = true;
    return this.swapChain.then(() => this.pipeline.stop());
  }

  isHealthy(): boolean {
    return this.pipeline.isHealthy();
  }

  /**
   * The running pipeline already matches these settings (nothing to restart): only the bookkeeping changes -- the
   * new `updatedAt`, and the refusal, which may have appeared or gone away. Serialized with the swaps.
   */
  markApplied(applied: AppliedSettings): Promise<void> {
    const run = this.swapChain.then(() => {
      if (this.stopped) throw new Error("the output host is stopped");
      this.applied = applied;
    });
    this.swapChain = run.catch(() => {});
    return run;
  }

  /**
   * Replaces the running pipeline: the old one is stopped and has released the FIFO before the new one starts,
   * so two ffmpeg never split the PCM between them. Swaps are serialized; each settles when its pipeline started.
   *
   * If the new pipeline's start() throws, the previous pipeline (and its applied settings) is started again --
   * the pipelines are restartable after stop() -- and the swap rejects with the start error. That is the defined
   * state after a failed start: the old output back on air, the reload reported as failed.
   */
  swap(next: OutputPipeline, applied: AppliedSettings): Promise<void> {
    const run = this.swapChain.then(async () => {
      if (this.stopped) throw new Error("the output host is stopped");
      const previous = { pipeline: this.pipeline, applied: this.applied };
      await previous.pipeline.stop();
      // stop() may have been called while the old pipeline was letting go of the FIFO.
      if (this.stopped) throw new Error("the output host is stopped");
      this.pipeline = next;
      this.applied = applied;
      this.lastError = null;
      try {
        next.start();
      } catch (err) {
        // Best effort: whatever the new one may have started is stopped before the old one takes the FIFO back.
        await next.stop().catch(() => {});
        this.pipeline = previous.pipeline;
        this.applied = previous.applied;
        previous.pipeline.start();
        throw err;
      }
    });
    // A failed swap must not block the ones queued after it.
    this.swapChain = run.catch(() => {});
    return run;
  }
}

export interface OutputChoice {
  pipeline: OutputPipeline;
  /** Set when the saved mode could not be honoured (Icecast without its source password): the reason. */
  refusal: string | null;
}

/**
 * Picks and builds the pipeline for the given settings. Icecast mode needs ICECAST_SOURCE_PASSWORD: without it the
 * encoder refuses the mode and runs HLS from the same settings, and the caller reports the refusal.
 */
export function createOutputPipeline(
  config: EncoderConfig,
  settings: StreamSettingsDTO,
  logger: Logger,
  reportIcecastError: (message: string) => void,
): OutputChoice {
  let refusal: string | null = null;
  if (settings.outputMode === "ICECAST") {
    const { host, port, sourcePassword } = config.icecast;
    if (sourcePassword) {
      return {
        pipeline: new IcecastEncoder(config, settings, { host, port, sourcePassword }, logger, reportIcecastError),
        refusal: null,
      };
    }
    refusal = "Icecast output selected but ICECAST_SOURCE_PASSWORD is not set for the encoder; running HLS instead";
  }
  const pipeline = settings.lowLatencyEnabled
    ? new LowLatencyEncoder(config, settings, logger)
    : new MasterEncoder(config, settings, logger);
  return { pipeline, refusal };
}
