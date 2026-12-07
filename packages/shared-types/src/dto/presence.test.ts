import { describe, expect, it } from "vitest";
import { NATS_SUBJECTS } from "../nats/subjects.js";
import { PresenceControlBroadcastSchema } from "../nats/messages.js";
import { PresenceHeartbeatRequestSchema, PRESENCE_HEARTBEAT_MS, PRESENCE_TTL_SECONDS, strongestMicReady } from "./presence.js";

describe("presence contract", () => {
  it("lives under radio.control.* (api publishes, the panel only subscribes)", () => {
    expect(NATS_SUBJECTS.control.presence).toBe("radio.control.presence");
  });

  it("a tab survives two missed heartbeats, not three", () => {
    expect(PRESENCE_TTL_SECONDS * 1000).toBeGreaterThan(2 * PRESENCE_HEARTBEAT_MS);
    expect(PRESENCE_TTL_SECONDS * 1000).toBeLessThanOrEqual(3 * PRESENCE_HEARTBEAT_MS);
  });

  it("heartbeat: micReady defaults to off; tab ids are restricted", () => {
    expect(PresenceHeartbeatRequestSchema.parse({ tabId: "a-b_1" })).toEqual({ tabId: "a-b_1", micReady: "off" });
    expect(PresenceHeartbeatRequestSchema.safeParse({ tabId: "a:b" }).success).toBe(false);
    expect(PresenceHeartbeatRequestSchema.safeParse({ tabId: "x".repeat(65) }).success).toBe(false);
    expect(PresenceHeartbeatRequestSchema.safeParse({ tabId: "x", micReady: "on" }).success).toBe(false);
  });

  it("strongestMicReady: ready > warming > off", () => {
    expect(strongestMicReady([])).toBe("off");
    expect(strongestMicReady(["off", "warming"])).toBe("warming");
    expect(strongestMicReady(["warming", "ready", "off"])).toBe("ready");
  });

  it("the broadcast schema rejects a non-positive tab count", () => {
    const base = { userId: "u", username: "u", displayName: null, role: "MANAGER", canControl: { playout: false, queue: false, live: false }, micReady: "off" };
    expect(PresenceControlBroadcastSchema.safeParse({ ts: "2026-12-07T12:00:00.000Z", users: [{ ...base, tabs: 1 }] }).success).toBe(true);
    expect(PresenceControlBroadcastSchema.safeParse({ ts: "2026-12-07T12:00:00.000Z", users: [{ ...base, tabs: 0 }] }).success).toBe(false);
  });
});
