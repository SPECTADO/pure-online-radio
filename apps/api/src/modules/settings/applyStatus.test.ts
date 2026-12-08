import { describe, expect, it } from "vitest";
import { HEARTBEAT_STALE_MS } from "@spectado/shared-types";
import { computeApplyStatus } from "./applyStatus.js";

const now = 5_000_000;
const UPDATED = "2026-12-08T12:00:00.000Z";
const pipeline = {
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 256,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
} as const;
const saved = { outputMode: "HLS" as const, ...pipeline, updatedAt: UPDATED };

function hb(status: Record<string, unknown>, receivedAt = now - 1000) {
  return { status: { outputMode: "HLS" as const, appliedSettingsUpdatedAt: UPDATED, outputError: null, ...status }, receivedAt } as never;
}

describe("computeApplyStatus", () => {
  it("applied when the running pipeline matches the saved one", () => {
    expect(computeApplyStatus(saved, hb({ runningSettings: pipeline }), now)).toEqual({
      state: "applied",
      running: { outputMode: "HLS", ...pipeline },
      differences: [],
      outputError: null,
    });
  });

  it("notApplied after an Icecast refusal although updatedAt matches, with the refusal as the output error", () => {
    const status = computeApplyStatus(
      { ...saved, outputMode: "ICECAST" },
      hb({ runningSettings: pipeline, outputError: "ICECAST_SOURCE_PASSWORD is not set; running HLS instead" }),
      now,
    );
    expect(status.state).toBe("notApplied");
    expect(status.differences).toEqual(["outputMode"]);
    expect(status.outputError).toMatch(/ICECAST_SOURCE_PASSWORD/);
  });

  it("notApplied for a saved bitrate change the encoder does not run yet", () => {
    const status = computeApplyStatus({ ...saved, highBitrateKbps: 192, updatedAt: "2026-12-08T13:00:00.000Z" }, hb({ runningSettings: pipeline }), now);
    expect(status).toMatchObject({ state: "notApplied", differences: ["highBitrateKbps"] });
  });

  it("ignores the HLS-only fields while Icecast is saved and running", () => {
    const status = computeApplyStatus(
      { ...saved, outputMode: "ICECAST", segmentCount: 12 },
      hb({ outputMode: "ICECAST", runningSettings: pipeline }),
      now,
    );
    expect(status.state).toBe("applied");
  });

  it("encoderOffline without a fresh heartbeat", () => {
    expect(computeApplyStatus(saved, null, now).state).toBe("encoderOffline");
    expect(computeApplyStatus(saved, hb({ runningSettings: pipeline }, now - HEARTBEAT_STALE_MS - 1), now)).toEqual({
      state: "encoderOffline",
      running: null,
      differences: [],
      outputError: null,
    });
  });

  it("falls back to mode + updatedAt for an encoder that does not report its running settings", () => {
    expect(computeApplyStatus(saved, hb({ runningSettings: undefined }), now).state).toBe("applied");
    expect(computeApplyStatus({ ...saved, updatedAt: "2026-12-08T13:00:00.000Z" }, hb({ runningSettings: undefined }), now)).toMatchObject({
      state: "notApplied",
      running: null,
    });
    expect(computeApplyStatus({ ...saved, outputMode: "ICECAST" }, hb({ runningSettings: undefined }), now).differences).toEqual(["outputMode"]);
  });
});
