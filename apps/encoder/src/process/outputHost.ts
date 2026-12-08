import {
  STREAM_OUTPUT_KEYS,
  STREAM_OUTPUT_LABELS,
  toHlsPipelineSettings,
  toIcecastPipelineSettings,
  type HlsPipelineSettings,
  type IcecastPipelineSettings,
  type StreamOutputKey,
  type StreamPipelineSettingsByOutput,
} from "@spectado/shared-types";
import type { EncoderConfig } from "../config.js";
import type { Logger } from "../util/logger.js";
import { IcecastEncoder } from "./icecastEncoder.js";
import { LowLatencyEncoder } from "./llHlsEncoder.js";
import { MasterEncoder } from "./masterEncoder.js";

/**
 * One output pipeline: MasterEncoder (standard HLS), LowLatencyEncoder (LL-HLS, ffmpeg+gpac) or IcecastEncoder.
 * Each is the only reader of its output's PCM FIFO while it runs; stop() settles once it has let go of the FIFO.
 */
export interface OutputPipeline {
  start(): void;
  stop(): Promise<void>;
  isHealthy(): boolean;
}

/** A pipeline together with the settings it was built from. */
export interface BuiltOutput<K extends StreamOutputKey> {
  pipeline: OutputPipeline;
  settings: StreamPipelineSettingsByOutput[K];
}

/** Side effects around one slot's pipeline that are not the pipeline's own business. All optional, none may throw. */
export interface OutputSlotHooks {
  /** Right before a pipeline starts in this slot: start writing the output's FIFO (drained). */
  beforeStart?: () => void;
  /** After the slot's pipeline has exited (also between the two halves of a restart): stop writing its FIFO. */
  afterStop?: () => void;
  /** The slot is off and stays off (also at boot when it starts off): e.g. remove the HLS files. */
  afterOff?: () => void;
}

/**
 * One output (HLS or Icecast): the pipeline it runs, if any, the settings that pipeline was built from, and why it
 * does not run when it should (a refusal) or why it is unhealthy (the last error it reported). Changes are
 * serialized per slot; the two slots are independent, so changing one never waits for, or touches, the other.
 */
export class OutputSlot<K extends StreamOutputKey> {
  private pipeline: OutputPipeline | null = null;
  private settings: StreamPipelineSettingsByOutput[K] | null = null;
  private refusal: string | null = null;
  private lastError: string | null = null;
  private startError: string | null = null;
  private startedAtMs: number | null = null;
  private chain: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(
    readonly key: K,
    private readonly hooks: OutputSlotHooks = {},
    private readonly now: () => number = Date.now,
  ) {}

  /** A pipeline runs in this slot (started, and supervised/restarted on failure). */
  get running(): boolean {
    return this.pipeline !== null;
  }

  /** The settings the running pipeline was built from; null when nothing runs. */
  get runningSettings(): StreamPipelineSettingsByOutput[K] | null {
    return this.settings;
  }

  /** When the running pipeline was started (ms since the epoch); null when nothing runs. */
  get startedAt(): number | null {
    return this.startedAtMs;
  }

  /** Why the output does not run although it is enabled (Icecast without its source password); null otherwise. */
  get refusedBecause(): string | null {
    return this.refusal;
  }

  /**
   * Why the output is off although it was asked to run: its pipeline's start() threw and there was no previous
   * pipeline to fall back to (e.g. at boot). Null otherwise; cleared by the next change of the slot. A fault, unlike
   * a refusal (a configuration state).
   */
  get startFailure(): string | null {
    return this.pipeline ? null : this.startError;
  }

  isHealthy(): boolean {
    return this.pipeline?.isHealthy() ?? false;
  }

  /**
   * For the heartbeat: the refusal if there is one, otherwise the failed start of an output that is off because of it,
   * otherwise -- only while the running output is unhealthy -- the last failure its pipeline reported. Null when there
   * is nothing to say.
   */
  get error(): string | null {
    if (this.refusal) return this.refusal;
    if (!this.pipeline) {
      return this.startError
        ? `the ${STREAM_OUTPUT_LABELS[this.key]} output could not be started (${this.startError}); it is not running`
        : null;
    }
    return this.isHealthy() ? null : this.lastError;
  }

  /** Records a failure the running pipeline reported (e.g. "Icecast push failed, retrying: ..."). */
  noteError(message: string): void {
    this.lastError = message;
  }

  /** Records (or clears, with null) why the enabled output cannot run. Only meaningful while nothing runs. */
  setRefusal(refusal: string | null): void {
    this.refusal = refusal;
  }

  /**
   * Brings the slot to `next`: a new pipeline (started after the running one, if any, has stopped and released the
   * FIFO, so two ffmpeg never read the same pipe) or nothing (null = off). Serialized; settles when the new pipeline
   * has started, or the old one has stopped.
   *
   * If the new pipeline's start() throws, the previous pipeline (with its settings) is started again -- pipelines are
   * restartable after stop() -- or the slot is left off if there was none (then the start error is kept as
   * `startFailure`, reported as the slot's `error`), and the call rejects with the start error. That is the defined
   * state after a failed start: the old output back on air, the change reported as failed.
   */
  apply(next: BuiltOutput<K> | null): Promise<void> {
    const run = this.chain.then(async () => {
      if (this.stopped) throw new Error("the output host is stopped");
      const previous = this.pipeline ? { pipeline: this.pipeline, settings: this.settings } : null;
      if (previous) {
        await previous.pipeline.stop();
        this.hooks.afterStop?.();
      }
      this.lastError = null;
      this.startError = null;
      if (this.stopped || !next) {
        this.clear();
        this.hooks.afterOff?.();
        if (this.stopped) throw new Error("the output host is stopped");
        return;
      }
      this.refusal = null;
      this.pipeline = next.pipeline;
      this.settings = next.settings;
      try {
        this.startPipeline(next.pipeline);
      } catch (err) {
        // Best effort: whatever the new one may have started is stopped before the old one takes the FIFO back.
        await next.pipeline.stop().catch(() => {});
        this.hooks.afterStop?.();
        if (previous) {
          this.pipeline = previous.pipeline;
          this.settings = previous.settings;
          this.startPipeline(previous.pipeline);
        } else {
          this.clear();
          this.hooks.afterOff?.();
          this.startError = err instanceof Error ? err.message : String(err);
        }
        throw err;
      }
    });
    // A failed change must not block the ones queued after it.
    this.chain = run.catch(() => {});
    return run;
  }

  /**
   * Final (shutdown): stops the running pipeline once a change in flight has finished, and refuses later changes,
   * so a change that was still waiting for the old ffmpeg cannot start a new one behind the shutdown.
   */
  stop(): Promise<void> {
    this.stopped = true;
    return this.chain.then(async () => {
      const pipeline = this.pipeline;
      if (!pipeline) return;
      await pipeline.stop();
      this.hooks.afterStop?.();
      this.clear();
    });
  }

  private startPipeline(pipeline: OutputPipeline): void {
    this.hooks.beforeStart?.();
    pipeline.start();
    this.startedAtMs = this.now();
  }

  private clear(): void {
    this.pipeline = null;
    this.settings = null;
    this.startedAtMs = null;
  }
}

/**
 * The two outputs (v0.7.0): an HLS slot (standard or LL-HLS) and an Icecast slot, each with its own pipeline,
 * supervisor, health and error, and each reading its own PCM FIFO (core/pcmFanOut.ts). Holds them for everything
 * that outlives a pipeline (HealthMonitor, the heartbeat, shutdown), so either output can be started, stopped or
 * restarted ("Apply and Restart", OutputReloader) without touching the other, the mixer, queue, live mic or relay.
 */
export class OutputHost {
  readonly hls: OutputSlot<"hls">;
  readonly icecast: OutputSlot<"icecast">;
  private appliedUpdatedAt: string | null;

  constructor(opts: {
    /** `updatedAt` of the settings the outputs start from; null = the built-in defaults (api unreachable at boot). */
    appliedSettingsUpdatedAt: string | null;
    hooks?: Partial<Record<StreamOutputKey, OutputSlotHooks>>;
    now?: () => number;
  }) {
    this.hls = new OutputSlot("hls", opts.hooks?.hls, opts.now);
    this.icecast = new OutputSlot("icecast", opts.hooks?.icecast, opts.now);
    this.appliedUpdatedAt = opts.appliedSettingsUpdatedAt;
  }

  slot<K extends StreamOutputKey>(key: K): OutputSlot<K> {
    return (key === "hls" ? this.hls : this.icecast) as unknown as OutputSlot<K>;
  }

  /** `updatedAt` of the stream settings the outputs were last brought to (null = built-in defaults). */
  get appliedSettingsUpdatedAt(): string | null {
    return this.appliedUpdatedAt;
  }

  markApplied(updatedAt: string | null): void {
    this.appliedUpdatedAt = updatedAt;
  }

  /** Every running output is healthy. True when none runs: no output is the saved choice, not a fault. */
  isHealthy(): boolean {
    return STREAM_OUTPUT_KEYS.every((key) => !this.slot(key).running || this.slot(key).isHealthy());
  }

  /** Final (shutdown): stops both outputs. */
  async stop(): Promise<void> {
    await Promise.all([this.hls.stop(), this.icecast.stop()]);
  }
}

/** The HLS pipeline for these settings: LL-HLS (ffmpeg + gpac) or standard (ffmpeg). Starts nothing. */
export function createHlsPipeline(config: EncoderConfig, settings: HlsPipelineSettings, logger: Logger): BuiltOutput<"hls"> {
  const pipelineSettings = toHlsPipelineSettings(settings);
  const pipeline = pipelineSettings.lowLatencyEnabled
    ? new LowLatencyEncoder(config, pipelineSettings, logger)
    : new MasterEncoder(config, pipelineSettings, logger);
  return { pipeline, settings: pipelineSettings };
}

/** Why the Icecast output cannot run with this configuration; null when it can. */
export function icecastRefusal(config: EncoderConfig): string | null {
  return config.icecast.sourcePassword
    ? null
    : "Icecast output enabled but ICECAST_SOURCE_PASSWORD is not set for the encoder; the Icecast output is not running";
}

/**
 * The Icecast push for these settings, or null when it is refused (no ICECAST_SOURCE_PASSWORD -- see
 * icecastRefusal). Starts nothing.
 */
export function createIcecastPipeline(
  config: EncoderConfig,
  settings: IcecastPipelineSettings,
  logger: Logger,
  reportError: (message: string) => void,
): BuiltOutput<"icecast"> | null {
  const { host, port, sourcePassword } = config.icecast;
  if (!sourcePassword) return null;
  const pipelineSettings = toIcecastPipelineSettings(settings);
  return {
    pipeline: new IcecastEncoder(config, pipelineSettings, { host, port, sourcePassword }, logger, reportError),
    settings: pipelineSettings,
  };
}
