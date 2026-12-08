import {
  HEARTBEAT_STALE_MS,
  toHlsPipelineSettings,
  toIcecastPipelineSettings,
  type HeartbeatStatus,
  type HlsPipelineSettings,
  type IcecastPipelineSettings,
  type StreamOutputsSettings,
} from "@spectado/shared-types";
import { getLatestHeartbeat } from "../status/heartbeatCache.js";
import { ensureStreamSettings, toStreamSettingsDTO } from "./streamSettings.js";

/**
 * The outputs the station is ACTUALLY sending out (v0.7.0), each with the settings it runs, or null when it does not
 * run. The saved stream settings and the running encoder outputs can differ until the encoder applies them ("Apply
 * and Restart" or its next restart), so everything that must match what listeners get -- System Status, the public
 * stream URLs, track titles, the listener sources -- follows a fresh encoder heartbeat (`outputs`). Without one
 * (encoder down or not heard from yet) the saved settings are the best guess of what will run.
 */
export interface ActiveOutputs {
  hls: HlsPipelineSettings | null;
  icecast: IcecastPipelineSettings | null;
}

type ActiveHeartbeat = { status: Pick<HeartbeatStatus, "outputs">; receivedAt: number } | null;

function isFresh(heartbeat: ActiveHeartbeat, now: number): heartbeat is NonNullable<ActiveHeartbeat> {
  return heartbeat !== null && now - heartbeat.receivedAt <= HEARTBEAT_STALE_MS;
}

/**
 * From a fresh heartbeat: each running output with the settings it reports (an encoder that does not report them --
 * a 0.5 encoder -- gets the saved ones). Otherwise: each saved-enabled output with its saved settings.
 */
export function pickActiveOutputs(heartbeat: ActiveHeartbeat, saved: StreamOutputsSettings, now: number = Date.now()): ActiveOutputs {
  if (!isFresh(heartbeat, now)) {
    return {
      hls: saved.hls.enabled ? toHlsPipelineSettings(saved.hls) : null,
      icecast: saved.icecast.enabled ? toIcecastPipelineSettings(saved.icecast) : null,
    };
  }
  const { hls, icecast } = heartbeat.status.outputs;
  return {
    hls: hls.running ? (hls.runningSettings ?? toHlsPipelineSettings(saved.hls)) : null,
    icecast: icecast.running ? (icecast.runningSettings ?? toIcecastPipelineSettings(saved.icecast)) : null,
  };
}

/** What an encoder with no settings at all runs (the database defaults): HLS only. */
const DEFAULT_ACTIVE_OUTPUTS: ActiveOutputs = {
  hls: { codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false },
  icecast: null,
};

export async function getActiveOutputs(now: number = Date.now()): Promise<ActiveOutputs> {
  const heartbeat = getLatestHeartbeat();
  // Only touch the database when the heartbeat cannot answer on its own (stale, or a running output without its
  // settings).
  if (isFresh(heartbeat, now)) {
    const { hls, icecast } = heartbeat.status.outputs;
    if ((!hls.running || hls.runningSettings) && (!icecast.running || icecast.runningSettings)) {
      return { hls: hls.running ? hls.runningSettings : null, icecast: icecast.running ? icecast.runningSettings : null };
    }
  }
  try {
    const saved = toStreamSettingsDTO(await ensureStreamSettings());
    return pickActiveOutputs(heartbeat, saved, now);
  } catch {
    // Database down: System Status reports that on its own component.
    return DEFAULT_ACTIVE_OUTPUTS;
  }
}
