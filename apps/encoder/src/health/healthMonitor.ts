import {
  STREAM_OUTPUT_KEYS,
  type HeartbeatOutputs,
  type StreamOutputKey,
  type StreamPipelineSettingsByOutput,
} from "@spectado/shared-types";

/** Narrow view of one OutputSlot that HealthMonitor needs, to avoid a circular import. */
export interface OutputSlotHealth<K extends StreamOutputKey> {
  readonly running: boolean;
  readonly runningSettings: StreamPipelineSettingsByOutput[K] | null;
  readonly startedAt: number | null;
  readonly refusedBecause: string | null;
  /** Off because its start() threw (no previous pipeline to fall back to); null otherwise. */
  readonly startFailure: string | null;
  readonly error: string | null;
  isHealthy(): boolean;
}

/** Narrow view of the OutputHost that HealthMonitor needs. */
export interface OutputsHealth {
  readonly appliedSettingsUpdatedAt: string | null;
  readonly hls: OutputSlotHealth<"hls">;
  readonly icecast: OutputSlotHealth<"icecast">;
}

/**
 * The outputs as a whole:
 *  - `healthy`: at least one output runs and every running output is healthy;
 *  - `unhealthy`: a running output is not healthy, or an enabled output is off because its start failed (a fault);
 *  - `noOutput`: no output runs -- none is enabled (the saved choice, not a fault) or the enabled ones are refused:
 *    the programme runs, nothing is sent out, and the encoder process is healthy.
 * A refused output (Icecast without ICECAST_SOURCE_PASSWORD) is a configuration state, not a fault: it is reported in
 * the heartbeat's `error` and System Status, and does not count here (0.6 stayed healthy on HLS in that case too).
 */
export type OutputsState = "healthy" | "unhealthy" | "noOutput";

/**
 * The HLS output must have rewritten its low playlist within this window for the container healthcheck (a hung
 * ffmpeg/gpac stays "running" but stops writing). Also the grace period after a start, before the first playlist
 * exists. Longer than the longest segment (30 s), so a healthy standard pipeline always makes it.
 */
export const HLS_PLAYLIST_STALE_MS = 60_000;

/**
 * Tracks process uptime and the outputs' health, feeding statusPublisher's heartbeat and the container healthcheck's
 * file (health/healthFile.ts). Deliberately tiny - this is not a general metrics system. Reads through the
 * OutputHost on every call, so a started, stopped or restarted output is reported without rewiring.
 */
export class HealthMonitor {
  private readonly startedAtNs = process.hrtime.bigint();

  constructor(
    private readonly outputs: OutputsHealth,
    /** When the HLS low playlist was last written (ms since the epoch), null if there is none. */
    private readonly hlsPlaylistMtimeMs: () => number | null = () => null,
    private readonly now: () => number = Date.now,
  ) {}

  uptimeSec(): number {
    const elapsedNs = process.hrtime.bigint() - this.startedAtNs;
    return Number(elapsedNs) / 1_000_000_000;
  }

  appliedSettingsUpdatedAt(): string | null {
    return this.outputs.appliedSettingsUpdatedAt;
  }

  /** The heartbeat's `outputs`: what each output runs, its health and its error. */
  heartbeatOutputs(): HeartbeatOutputs {
    const { hls, icecast } = this.outputs;
    return {
      hls: { running: hls.running, healthy: hls.running && hls.isHealthy(), runningSettings: hls.runningSettings, error: hls.error },
      icecast: {
        running: icecast.running,
        healthy: icecast.running && icecast.isHealthy(),
        runningSettings: icecast.runningSettings,
        error: icecast.error,
      },
    };
  }

  /** Every running output is healthy (true with none running). The heartbeat's `hlsWriterHealthy`. */
  runningOutputsHealthy(): boolean {
    return STREAM_OUTPUT_KEYS.every((key) => !this.outputs[key].running || this.outputs[key].isHealthy());
  }

  isHlsRunning(): boolean {
    return this.outputs.hls.running;
  }

  outputsState(): OutputsState {
    const slots = STREAM_OUTPUT_KEYS.map((key) => this.outputs[key]);
    if (slots.some((slot) => !slot.running && slot.startFailure !== null)) return "unhealthy";
    if (!slots.some((slot) => slot.running)) return "noOutput";
    return this.runningOutputsHealthy() ? "healthy" : "unhealthy";
  }

  /**
   * What the container healthcheck vouches for: the process is alive (the caller runs on the event loop) and every
   * output that should be on air is -- one whose start failed fails it (a refused one does not: that is
   * configuration, reported in the heartbeat), the Icecast push must be making progress, and the HLS
   * output must also have rewritten its playlist within HLS_PLAYLIST_STALE_MS (or have started less than that ago).
   * With no output enabled the encoder is healthy.
   */
  isContainerHealthy(): boolean {
    const state = this.outputsState();
    if (state === "noOutput") return true;
    if (state === "unhealthy") return false;
    const { hls } = this.outputs;
    if (!hls.running) return true;
    const now = this.now();
    if (hls.startedAt !== null && now - hls.startedAt < HLS_PLAYLIST_STALE_MS) return true;
    const mtime = this.hlsPlaylistMtimeMs();
    return mtime !== null && now - mtime < HLS_PLAYLIST_STALE_MS;
  }
}
