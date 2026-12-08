import {
  NATS_SUBJECTS,
  HeartbeatStatusSchema,
  ErrorStatusSchema,
  NowPlayingStatusSchema,
  QueueAdvancedStatusSchema,
  JingleStartedStatusSchema,
  JingleEndedStatusSchema,
  RelayStartedStatusSchema,
  RelayEndedStatusSchema,
  LiveStateStatusSchema,
  legacyHeartbeatFields,
  LiveLevelsStatusSchema,
  MonitorStateSchema,
  type HeartbeatStatus,
  type MonitorState,
  type ErrorStatus,
  type NowPlayingStatus,
  type QueueAdvancedStatus,
  type JingleStartedStatus,
  type JingleEndedStatus,
  type RelayStartedStatus,
  type RelayEndedStatus,
  type LiveStateSnapshot,
  type LiveStateStatus,
  type LiveLevelsStatus,
} from "@spectado/shared-types";
import type { NatsClient } from "./natsClient.js";
import type { HealthMonitor } from "../health/healthMonitor.js";
import { getCurrentSegmentFilename } from "../health/currentSegment.js";
import type { Mixer } from "../core/mixer.js";
import type { Logger } from "../util/logger.js";

/**
 * Publishes every encoder status message, validated against the shared-types schemas, over NATS. The
 * heartbeat's `activeSlots`/`mixerUnderruns` reflect the mixer's actual state, and its `live` field embeds the
 * same live-mic snapshot as the latest `live.state` (from `getLiveState`), so a subscriber that missed a
 * `live.state` message (e.g. the api after a restart) converges within one heartbeat.
 */
export class StatusPublisher {
  constructor(
    private readonly natsClient: NatsClient,
    private readonly healthMonitor: HealthMonitor,
    private readonly mixer: Mixer,
    private readonly logger: Logger,
    private readonly hlsOutputDir: string,
    private readonly getLiveState: () => LiveStateSnapshot,
  ) {}

  publishHeartbeat(): void {
    const outputs = this.healthMonitor.heartbeatOutputs();
    const status: HeartbeatStatus = {
      ts: new Date().toISOString(),
      uptimeSec: this.healthMonitor.uptimeSec(),
      activeSlots: {
        primary: this.mixer.primarySlotKind,
        jingle: this.mixer.jingleActive,
        mic: this.mixer.micActive,
        micSessions: this.getLiveState().sessions.filter((s) => s.state !== "ending").length,
      },
      mixerUnderruns: this.mixer.underrunCount,
      appliedSettingsUpdatedAt: this.healthMonitor.appliedSettingsUpdatedAt(),
      outputs,
      // COMPATIBILITY ONLY: the 0.6 single-output fields, so a 0.6 api during a rolling upgrade reads the right
      // output (it would default to HLS without them). A 0.7 api ignores them. See legacyHeartbeatFields.
      ...legacyHeartbeatFields(outputs),
      hlsWriterHealthy: this.healthMonitor.runningOutputsHealthy(),
      // No segment while HLS is off (its files were removed when it stopped).
      currentSegment: this.healthMonitor.isHlsRunning() ? getCurrentSegmentFilename(this.hlsOutputDir) : null,
      live: this.getLiveState(),
    };
    const validated = HeartbeatStatusSchema.parse(status);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.heartbeat, validated);
    this.logger.debug({ status: validated }, "published heartbeat");
  }

  publishError(component: string, message: string, severity: ErrorStatus["severity"] = "warning", willRetry = true): void {
    const status: ErrorStatus = {
      ts: new Date().toISOString(),
      severity,
      component,
      message,
      willRetry,
    };
    const validated = ErrorStatusSchema.parse(status);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.error, validated);
    this.logger.warn({ status: validated }, "published error status");
  }

  publishNowPlaying(status: NowPlayingStatus): void {
    const validated = NowPlayingStatusSchema.parse(status);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.nowPlaying, validated);
    this.logger.debug({ status: validated }, "published now playing");
  }

  publishQueueAdvanced(status: QueueAdvancedStatus): void {
    const validated = QueueAdvancedStatusSchema.parse(status);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.queueAdvanced, validated);
    this.logger.debug({ status: validated }, "published queue advanced");
  }

  publishJingleStarted(status: JingleStartedStatus): void {
    const validated = JingleStartedStatusSchema.parse(status);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.jingleStarted, validated);
    this.logger.debug({ status: validated }, "published jingle started");
  }

  publishJingleEnded(status: JingleEndedStatus): void {
    const validated = JingleEndedStatusSchema.parse(status);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.jingleEnded, validated);
    this.logger.debug({ status: validated }, "published jingle ended");
  }

  publishRelayStarted(status: RelayStartedStatus): void {
    const validated = RelayStartedStatusSchema.parse(status);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.relayStarted, validated);
    this.logger.debug({ status: validated }, "published relay started");
  }

  publishRelayEnded(status: RelayEndedStatus): void {
    const validated = RelayEndedStatusSchema.parse(status);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.relayEnded, validated);
    this.logger.debug({ status: validated }, "published relay ended");
  }

  /** `live.state`: published by LiveMicController on every change of the mic session or music volume. */
  publishLiveState(snapshot: LiveStateSnapshot): void {
    const status: LiveStateStatus = { ts: new Date().toISOString(), ...snapshot };
    const validated = LiveStateStatusSchema.parse(status);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.liveState, validated);
    this.logger.debug({ status: validated }, "published live state");
  }

  /** `live.levels`: who is talking (LiveMicController publishes only on change). */
  publishLiveLevels(levels: Omit<LiveLevelsStatus, "ts">): void {
    const status: LiveLevelsStatus = { ts: new Date().toISOString(), ...levels };
    const validated = LiveLevelsStatusSchema.parse(status);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.liveLevels, validated);
    this.logger.debug({ status: validated }, "published live levels");
  }

  /** `status.monitor`: the resolved mix state for the panel's Realtime monitor (see nats/monitorState.ts). */
  publishMonitor(state: MonitorState): void {
    const validated = MonitorStateSchema.parse(state);
    this.natsClient.publish(NATS_SUBJECTS.encoderStatus.monitor, validated);
    this.logger.debug({ status: validated }, "published monitor state");
  }

  /** Starts the heartbeat interval and returns the timer so callers can clear it on shutdown. `onTick` runs on
   * the same tick (the monitor's periodic re-publish), isolated from a heartbeat failure. */
  startHeartbeatLoop(intervalMs: number, onTick?: () => void): NodeJS.Timeout {
    return setInterval(() => {
      try {
        this.publishHeartbeat();
      } catch (err) {
        this.logger.error({ err }, "failed to publish heartbeat");
      }
      onTick?.();
    }, intervalMs);
  }
}
