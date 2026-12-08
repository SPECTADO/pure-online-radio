import {
  HEARTBEAT_STALE_MS,
  outputPipelineDifferences,
  type HeartbeatStatus,
  type StreamApplyState,
  type StreamApplyStatusDTO,
  type StreamOutputKey,
  type StreamOutputsSettings,
  type StreamPipelineSettingsByOutput,
} from "@spectado/shared-types";

type ApplyHeartbeat = {
  status: Pick<HeartbeatStatus, "outputs" | "appliedSettingsUpdatedAt">;
  receivedAt: number;
} | null;

/**
 * Whether the saved stream settings are what the encoder RUNS ("Apply and Restart"), per output (v0.7.0), from its
 * latest heartbeat. Compared field by field (outputPipelineDifferences), not by `updatedAt`: an output the encoder
 * refused runs nothing while the timestamps match. Only an encoder that does not report an output's running
 * settings (a 0.5 encoder, upgraded by upgradeLegacyHeartbeat) falls back to on/off + `appliedSettingsUpdatedAt`.
 */
export function computeApplyStatus(
  saved: StreamOutputsSettings & { updatedAt: string },
  heartbeat: ApplyHeartbeat,
  now: number = Date.now(),
): StreamApplyStatusDTO {
  if (!heartbeat || now - heartbeat.receivedAt > HEARTBEAT_STALE_MS) {
    const offline = { state: "encoderOffline" as const, running: null, differences: [], error: null };
    return { state: "encoderOffline", hls: offline, icecast: offline };
  }
  const hls = outputApplyStatus("hls", saved, heartbeat.status);
  const icecast = outputApplyStatus("icecast", saved, heartbeat.status);
  const state: StreamApplyState = hls.state === "applied" && icecast.state === "applied" ? "applied" : "notApplied";
  return { state, hls, icecast };
}

function outputApplyStatus<K extends StreamOutputKey>(
  key: K,
  saved: StreamOutputsSettings & { updatedAt: string },
  status: NonNullable<ApplyHeartbeat>["status"],
): {
  state: StreamApplyState;
  running: StreamPipelineSettingsByOutput[K] | null;
  differences: string[];
  error: string | null;
} {
  const output = status.outputs[key];
  const wanted = saved[key] as StreamPipelineSettingsByOutput[K] & { enabled: boolean };
  const error = output.error;
  let running: StreamPipelineSettingsByOutput[K] | null = null;
  let differences: string[];
  if (output.running && !output.runningSettings) {
    // Running, settings not reported: on/off, then the applied settings' timestamp.
    if (!wanted.enabled) differences = ["enabled"];
    else differences = status.appliedSettingsUpdatedAt === saved.updatedAt ? [] : ["updatedAt"];
  } else {
    running = output.running ? (output.runningSettings as StreamPipelineSettingsByOutput[K]) : null;
    differences = outputPipelineDifferences(key, wanted, running);
  }
  return { state: differences.length > 0 ? "notApplied" : "applied", running, differences, error };
}
