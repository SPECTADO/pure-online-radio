import {
  HEARTBEAT_STALE_MS,
  streamPipelineDifferences,
  type HeartbeatStatus,
  type StreamApplyStatusDTO,
  type StreamPipelineSettings,
} from "@spectado/shared-types";

/**
 * Whether the saved stream settings are what the encoder RUNS ("Apply and Restart", v0.6.0), from its latest heartbeat.
 * Compared field by field (streamPipelineDifferences), not by `updatedAt`: after an Icecast refusal the encoder runs
 * HLS from the very settings it was given, so the timestamps match while the mode differs. Only an encoder that
 * predates the `runningSettings` report falls back to mode + `appliedSettingsUpdatedAt`.
 */
export function computeApplyStatus(
  saved: StreamPipelineSettings & { updatedAt: string },
  heartbeat: {
    status: Pick<HeartbeatStatus, "outputMode" | "runningSettings" | "appliedSettingsUpdatedAt" | "outputError">;
    receivedAt: number;
  } | null,
  now: number = Date.now(),
): StreamApplyStatusDTO {
  if (!heartbeat || now - heartbeat.receivedAt > HEARTBEAT_STALE_MS) {
    return { state: "encoderOffline", running: null, differences: [], outputError: null };
  }
  const { status } = heartbeat;
  const outputError = status.outputError ?? null;
  if (status.runningSettings) {
    const running: StreamPipelineSettings = { outputMode: status.outputMode, ...status.runningSettings };
    const differences = streamPipelineDifferences(saved, running);
    return { state: differences.length > 0 ? "notApplied" : "applied", running, differences, outputError };
  }
  const differences: string[] = [];
  if (status.outputMode !== saved.outputMode) differences.push("outputMode");
  else if (status.appliedSettingsUpdatedAt !== saved.updatedAt) differences.push("updatedAt");
  return { state: differences.length > 0 ? "notApplied" : "applied", running: null, differences, outputError };
}
