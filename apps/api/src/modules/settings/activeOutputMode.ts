import {
  HEARTBEAT_STALE_MS,
  type HeartbeatStatus,
  type StreamCodec,
  type StreamOutputMode,
} from "@spectado/shared-types";
import { getLatestHeartbeat } from "../status/heartbeatCache.js";
import { ensureStreamSettings, toOutputMode } from "./streamSettings.js";

/**
 * The output the station is ACTUALLY producing (v0.6.0). The saved stream settings and the running encoder
 * pipeline can differ until the encoder applies them ("Apply and Restart" or its next restart), so everything that must match
 * what listeners get -- System Status, and later the public stream URLs and the listener source -- follows the
 * mode in a fresh encoder heartbeat. Without one (encoder down or not heard from yet) the saved mode is the best
 * guess of what will run.
 */
export function pickActiveOutputMode(
  heartbeat: { status: Pick<HeartbeatStatus, "outputMode">; receivedAt: number } | null,
  savedMode: StreamOutputMode,
  now: number = Date.now(),
): StreamOutputMode {
  if (heartbeat && now - heartbeat.receivedAt <= HEARTBEAT_STALE_MS) return heartbeat.status.outputMode;
  return savedMode;
}

export async function getActiveOutputMode(): Promise<StreamOutputMode> {
  const heartbeat = getLatestHeartbeat();
  // Only touch the database when the heartbeat cannot answer.
  if (heartbeat && Date.now() - heartbeat.receivedAt <= HEARTBEAT_STALE_MS) return heartbeat.status.outputMode;
  try {
    const saved = await ensureStreamSettings();
    return pickActiveOutputMode(heartbeat, toOutputMode(saved.outputMode));
  } catch {
    // Database down: System Status reports that on its own component; HLS is what an encoder with no settings runs.
    return "HLS";
  }
}

/** What listeners actually get: the output mode with its codec and both bitrates. */
export interface ActiveOutput {
  outputMode: StreamOutputMode;
  codec: StreamCodec;
  lowBitrateKbps: number;
  highBitrateKbps: number;
}

/**
 * The running output in full (`GET /public/stream`): mode, codec and bitrates from a fresh heartbeat that reports
 * them (`runningSettings`), so a saved-but-not-applied codec or bitrate change is not announced before it is on
 * air. An encoder that does not report them yet gives only its mode, with the saved codec and bitrates. Without a
 * fresh heartbeat: the saved settings, which is what the encoder will run when it starts.
 */
export function pickActiveOutput(
  heartbeat: { status: Pick<HeartbeatStatus, "outputMode" | "runningSettings">; receivedAt: number } | null,
  saved: ActiveOutput,
  now: number = Date.now(),
): ActiveOutput {
  if (!heartbeat || now - heartbeat.receivedAt > HEARTBEAT_STALE_MS) return saved;
  const running = heartbeat.status.runningSettings;
  if (!running) return { ...saved, outputMode: heartbeat.status.outputMode };
  return {
    outputMode: heartbeat.status.outputMode,
    codec: running.codec,
    lowBitrateKbps: running.lowBitrateKbps,
    highBitrateKbps: running.highBitrateKbps,
  };
}
