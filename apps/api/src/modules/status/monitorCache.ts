import { MonitorStateSchema, type MonitorState } from "@spectado/shared-types";
import { redis } from "../../redis/client.js";

const MONITOR_KEY = "monitor:current";

export interface CachedMonitorState {
  state: MonitorState;
  /** The api's clock when the message arrived (ISO). */
  receivedAt: string;
}

/**
 * The latest `radio.encoder.status.monitor`, for GET /status/monitor (the control panel's Realtime monitor reads it
 * once on start, then follows the NATS subject directly). Redis, same pattern as nowPlayingCache, so every api
 * instance serves the same snapshot. No TTL: the encoder re-sends it every heartbeat, and the panel judges
 * staleness itself from `receivedAt` against the response's `serverTime`.
 */
export async function setMonitorState(state: MonitorState, receivedAt: Date = new Date()): Promise<void> {
  const cached: CachedMonitorState = { state, receivedAt: receivedAt.toISOString() };
  await redis.set(MONITOR_KEY, JSON.stringify(cached));
}

/** Returns null if nothing has been cached yet (or the cached value is malformed). */
export async function getMonitorState(): Promise<CachedMonitorState | null> {
  const raw = await redis.get(MONITOR_KEY);
  if (!raw) {
    return null;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return null;
  }
  const record = parsedJson as Partial<CachedMonitorState> | null;
  const state = MonitorStateSchema.safeParse(record?.state);
  if (!state.success || typeof record?.receivedAt !== "string" || Number.isNaN(Date.parse(record.receivedAt))) {
    return null;
  }
  return { state: state.data, receivedAt: record.receivedAt };
}
