import { describe, expect, it } from "vitest";
import type { IcecastMountStats, IcecastStats } from "../icecast/icecastStats.js";
import { icecastComponent } from "./icecastComponent.js";

const up: IcecastMountStats = { connected: true, listeners: 0, listenerPeak: 0, title: null };
const down: IcecastMountStats = { connected: false, listeners: 0, listenerPeak: 0, title: null };
const now = Date.parse("2026-12-08T10:00:00Z");
const stats = (low: IcecastMountStats, high: IcecastMountStats): IcecastStats => ({
  low,
  high,
  serverStart: new Date("2026-12-08T09:00:00Z"),
});

describe("icecastComponent", () => {
  it("is idle and says it is not configured without the admin password, in either mode", () => {
    for (const mode of ["HLS", "ICECAST"] as const) {
      const c = icecastComponent({ state: "not-configured" }, mode, now);
      expect(c).toMatchObject({ key: "icecast", health: "idle", uptimeSec: null });
      expect(c.message).toMatch(/not configured/i);
    }
  });

  it("is an error, with the reason, when Icecast is unreachable, in either mode", () => {
    for (const mode of ["HLS", "ICECAST"] as const) {
      expect(icecastComponent({ state: "unreachable", error: "fetch failed (ECONNREFUSED)" }, mode, now)).toMatchObject({
        health: "error",
        message: "fetch failed (ECONNREFUSED)",
      });
    }
  });

  it("is idle, with the server uptime, in HLS mode", () => {
    expect(icecastComponent({ state: "ok", stats: stats(down, down) }, "HLS", now)).toMatchObject({
      health: "idle",
      uptimeSec: 3600,
      message: "Idle: the station's output is HLS",
    });
  });

  describe("in Icecast mode", () => {
    it("is ok when both mounts have a source", () => {
      expect(icecastComponent({ state: "ok", stats: stats(up, up) }, "ICECAST", now)).toMatchObject({
        health: "ok",
        uptimeSec: 3600,
        message: null,
      });
    });

    it("is degraded, naming the missing mount, when one mount has no source", () => {
      expect(icecastComponent({ state: "ok", stats: stats(down, up) }, "ICECAST", now)).toMatchObject({
        health: "degraded",
        message: "/low has no source connected",
      });
      expect(icecastComponent({ state: "ok", stats: stats(up, down) }, "ICECAST", now).message).toBe(
        "/high has no source connected",
      );
    });

    it("is an error when no mount has a source", () => {
      expect(icecastComponent({ state: "ok", stats: stats(down, down) }, "ICECAST", now)).toMatchObject({
        health: "error",
        message: expect.stringMatching(/no source connected/i),
      });
    });
  });

  it("has no uptime when the server start is unknown", () => {
    const poll = { state: "ok" as const, stats: { ...stats(down, down), serverStart: null } };
    expect(icecastComponent(poll, "HLS", now).uptimeSec).toBeNull();
  });
});
