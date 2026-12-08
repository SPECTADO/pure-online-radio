import type { StreamOutputMode, StreamPipelineSettings } from "@spectado/shared-types";

/** Narrow view of the OutputHost that healthMonitor needs, to avoid a circular import. */
export interface OutputHealth {
  isHealthy(): boolean;
  readonly outputMode: StreamOutputMode;
  readonly appliedSettingsUpdatedAt: string | null;
  readonly runningSettings: StreamPipelineSettings;
  readonly outputError: string | null;
}

/**
 * Tracks process uptime and the running output pipeline's health and mode, feeding statusPublisher's heartbeat.
 * Deliberately tiny - this is not a general metrics system, just the couple of numbers HeartbeatStatus needs.
 * Reads through the OutputHost on every call, so a swapped pipeline is reported without rewiring.
 */
export class HealthMonitor {
  private readonly startedAtNs = process.hrtime.bigint();

  constructor(private readonly output: OutputHealth) {}

  uptimeSec(): number {
    const elapsedNs = process.hrtime.bigint() - this.startedAtNs;
    return Number(elapsedNs) / 1_000_000_000;
  }

  /** HLS: the muxer is running. Icecast: the push is making progress. */
  isOutputHealthy(): boolean {
    return this.output.isHealthy();
  }

  outputMode(): StreamOutputMode {
    return this.output.outputMode;
  }

  appliedSettingsUpdatedAt(): string | null {
    return this.output.appliedSettingsUpdatedAt;
  }

  /** The pipeline settings that are RUNNING (mode included). */
  runningSettings(): StreamPipelineSettings {
    return this.output.runningSettings;
  }

  /** The refusal of the saved mode, or the last output failure while the output is unhealthy; else null. */
  outputError(): string | null {
    return this.output.outputError;
  }
}
