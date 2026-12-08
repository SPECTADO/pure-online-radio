import { describe, expect, it } from "vitest";
import { HEARTBEAT_STALE_MS } from "@spectado/shared-types";
import { computeApplyStatus } from "./applyStatus.js";

const now = 5_000_000;
const UPDATED = "2026-12-08T12:00:00.000Z";
const hlsPipeline = {
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 256,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
} as const;
const icecastPipeline = { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 128 } as const;
const saved = {
  hls: { enabled: true, ...hlsPipeline },
  icecast: { enabled: false, ...icecastPipeline },
  updatedAt: UPDATED,
};
const off = { running: false, healthy: false, runningSettings: null, error: null };
const hlsOn = { running: true, healthy: true, runningSettings: hlsPipeline, error: null };

function hb(outputs: Record<string, unknown>, receivedAt = now - 1000) {
  return { status: { appliedSettingsUpdatedAt: UPDATED, outputs: { hls: hlsOn, icecast: off, ...outputs } }, receivedAt } as never;
}

describe("computeApplyStatus (per output)", () => {
  it("applied when each output runs as saved (a disabled output not running)", () => {
    expect(computeApplyStatus(saved, hb({}), now)).toEqual({
      state: "applied",
      hls: { state: "applied", running: hlsPipeline, differences: [], error: null },
      icecast: { state: "applied", running: null, differences: [], error: null },
    });
  });

  it("notApplied for the one output that differs, the other stays applied", () => {
    const status = computeApplyStatus({ ...saved, icecast: { ...saved.icecast, enabled: true } }, hb({}), now);
    expect(status.state).toBe("notApplied");
    expect(status.hls.state).toBe("applied");
    expect(status.icecast).toMatchObject({ state: "notApplied", differences: ["enabled"] });
  });

  it("notApplied after an Icecast refusal although updatedAt matches, with the refusal as the output's error", () => {
    const refused = { ...off, error: "ICECAST_SOURCE_PASSWORD is not set" };
    const status = computeApplyStatus({ ...saved, icecast: { ...saved.icecast, enabled: true } }, hb({ icecast: refused }), now);
    expect(status.icecast).toMatchObject({ state: "notApplied", differences: ["enabled"], error: refused.error });
  });

  it("notApplied for a saved bitrate change the encoder does not run yet", () => {
    const status = computeApplyStatus({ ...saved, hls: { ...saved.hls, highBitrateKbps: 192 } }, hb({}), now);
    expect(status.hls).toMatchObject({ state: "notApplied", differences: ["highBitrateKbps"] });
  });

  it("ignores a changed setting of an output that is off and stays off", () => {
    expect(computeApplyStatus({ ...saved, icecast: { ...saved.icecast, codec: "AAC" } }, hb({}), now).state).toBe("applied");
  });

  it("is applied with both outputs off and none running", () => {
    const none = { ...saved, hls: { ...saved.hls, enabled: false } };
    expect(computeApplyStatus(none, hb({ hls: off }), now).state).toBe("applied");
  });

  it("encoderOffline without a fresh heartbeat", () => {
    expect(computeApplyStatus(saved, null, now).state).toBe("encoderOffline");
    const offline = { state: "encoderOffline", running: null, differences: [], error: null };
    expect(computeApplyStatus(saved, hb({}, now - HEARTBEAT_STALE_MS - 1), now)).toEqual({
      state: "encoderOffline",
      hls: offline,
      icecast: offline,
    });
  });

  it("falls back to on/off + updatedAt for a running output without reported settings", () => {
    const unknown = { ...hlsOn, runningSettings: null };
    expect(computeApplyStatus(saved, hb({ hls: unknown }), now).state).toBe("applied");
    expect(computeApplyStatus({ ...saved, updatedAt: "2026-12-08T13:00:00.000Z" }, hb({ hls: unknown }), now).hls).toMatchObject({
      state: "notApplied",
      running: null,
      differences: ["updatedAt"],
    });
    expect(computeApplyStatus({ ...saved, hls: { ...saved.hls, enabled: false } }, hb({ hls: unknown }), now).hls.differences).toEqual([
      "enabled",
    ]);
  });
});
