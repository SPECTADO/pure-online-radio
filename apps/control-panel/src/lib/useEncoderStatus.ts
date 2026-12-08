import { useEffect, useState } from "react";
import { HEARTBEAT_STALE_MS, HeartbeatStatusSchema, NATS_SUBJECTS, type HeartbeatStatus } from "@spectado/shared-types";
import { useConnectionStatus, useNatsSubject } from "./natsClient";

export type EncoderOnAirStatus =
  | "connecting"
  | "offline"
  | "connection-error"
  | "checking"
  | "live"
  | "degraded"
  | "no-output"
  | "off-air";

/** Whether a heartbeat says that no output (HLS or Icecast) is running: the station sends nothing out. */
export function noOutputRunning(status: HeartbeatStatus): boolean {
  return !status.outputs.hls.running && !status.outputs.icecast.running;
}

/**
 * The latest encoder heartbeat and when it arrived (null before the first one), re-rendering every 2 s so a heartbeat
 * that stops arriving ages out. A heartbeat that does not parse (not a shape this panel knows) is ignored.
 */
export function useEncoderHeartbeat(): { status: HeartbeatStatus; receivedAt: number } | null {
  const [heartbeat, setHeartbeat] = useState<{ status: HeartbeatStatus; receivedAt: number } | null>(null);

  useNatsSubject<unknown>(NATS_SUBJECTS.encoderStatus.heartbeat, (raw) => {
    // Parsed (not cast) so a 0.6 encoder's heartbeat is upgraded to the per-output shape during an upgrade.
    const parsed = HeartbeatStatusSchema.safeParse(raw);
    if (parsed.success) setHeartbeat({ status: parsed.data, receivedAt: Date.now() });
  });

  // Heartbeats only arrive while the encoder is alive -- without our own ticking clock, a dead encoder would leave
  // the last-seen status stuck at whatever it read on its final heartbeat instead of aging out.
  const [, forceTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => forceTick((n) => n + 1), 2000);
    return () => clearInterval(id);
  }, []);
  return heartbeat;
}

/** True while a fresh heartbeat reports that no output runs. False when the encoder is silent (that is "Off Air"). */
export function useNoOutputRunning(): boolean {
  const heartbeat = useEncoderHeartbeat();
  return !!heartbeat && Date.now() - heartbeat.receivedAt <= HEARTBEAT_STALE_MS && noOutputRunning(heartbeat.status);
}

/**
 * Real on-air status, derived from the encoder's own heartbeat -- NOT just
 * whether this browser tab's NATS-ws connection happens to be up (that alone
 * only proves the control panel can reach NATS, not that the encoder is
 * running or producing audio). "live" means a heartbeat arrived within
 * HEARTBEAT_STALE_MS reporting a healthy HLS writer; "off-air" means the
 * connection is fine but no fresh heartbeat has arrived (encoder down or
 * crashed); "degraded" means a fresh heartbeat arrived but flagged one of
 * its running outputs unhealthy. Mirrors the api's /status checkEncoder() logic
 * (same HEARTBEAT_STALE_MS threshold) without needing to poll that route
 * from every open tab just to render a badge.
 */
export function useEncoderOnAirStatus(): EncoderOnAirStatus {
  const connectionStatus = useConnectionStatus();
  const heartbeat = useEncoderHeartbeat();

  if (connectionStatus === "connecting") return "connecting";
  if (connectionStatus === "disconnected") return "offline";
  if (connectionStatus === "error") return "connection-error";

  if (!heartbeat) return "checking";
  if (Date.now() - heartbeat.receivedAt > HEARTBEAT_STALE_MS) return "off-air";
  if (!heartbeat.status.hlsWriterHealthy) return "degraded";
  return noOutputRunning(heartbeat.status) ? "no-output" : "live";
}
