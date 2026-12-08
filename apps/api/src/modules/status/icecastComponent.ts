import { ICECAST_MOUNTS, type ComponentStatusDTO, type IcecastQuality, type StreamOutputMode } from "@spectado/shared-types";
import type { IcecastPoll } from "../icecast/icecastClient.js";

/**
 * The System Status "icecast" component, from one stats poll and the ACTIVE output mode (what the encoder runs,
 * see settings/activeOutputMode.ts). A pure function so the states are unit-tested.
 *
 * In HLS mode Icecast has nothing to do, so a reachable server reads as idle (neutral), not as a fault. In Icecast
 * mode both mounts must have the encoder connected as their source: one missing is degraded, none is an error.
 * An unreachable server is an error in either mode -- the service is always meant to be running.
 */
export function icecastComponent(
  poll: IcecastPoll,
  activeMode: StreamOutputMode,
  now: number = Date.now(),
): ComponentStatusDTO {
  const base = { key: "icecast", label: "Icecast", uptimeSec: null, currentSegment: null };

  if (poll.state === "not-configured") {
    return {
      ...base,
      health: "idle",
      message: "Not configured: set ICECAST_SOURCE_PASSWORD and ICECAST_ADMIN_PASSWORD in .env to use the Icecast output",
    };
  }
  if (poll.state === "unreachable") return { ...base, health: "error", message: poll.error };

  const { stats } = poll;
  const uptimeSec = stats.serverStart ? Math.max(0, Math.round((now - stats.serverStart.getTime()) / 1000)) : null;
  const connected = (Object.keys(ICECAST_MOUNTS) as IcecastQuality[]).filter((q) => stats[q].connected);

  if (activeMode === "HLS") {
    return { ...base, uptimeSec, health: "idle", message: "Idle: the station's output is HLS" };
  }
  if (connected.length === 0) {
    return { ...base, uptimeSec, health: "error", message: "No source connected: the encoder is not pushing to Icecast" };
  }
  if (connected.length === 1) {
    const [only] = connected;
    const missing = only === "low" ? ICECAST_MOUNTS.high : ICECAST_MOUNTS.low;
    return { ...base, uptimeSec, health: "degraded", message: `${missing} has no source connected` };
  }
  return { ...base, uptimeSec, health: "ok", message: null };
}
