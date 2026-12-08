import { describe, expect, it } from "vitest";
import type { StreamApplyStatusDTO } from "@spectado/shared-types";
import {
  broadcastsNothing,
  describeApplyDifferences,
  describeApplyPlan,
  runningOutputs,
  describeDifferences,
  describeOutputState,
  describeRunning,
  describeRunningOutputs,
  planApply,
} from "./streamApply";

const hls = { codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: true } as const;
const icecast = { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192 } as const;
const applied = { state: "applied" as const, differences: [] as string[], error: null };

describe("streamApply helpers", () => {
  it("describes the differences and the running outputs", () => {
    expect(describeDifferences(["enabled", "highBitrateKbps", "mystery"])).toBe("on/off, high bitrate, mystery");
    expect(describeRunning("hls", hls)).toBe("LL-HLS, AAC 64/256 kbps");
    expect(describeRunning("hls", { ...hls, lowLatencyEnabled: false })).toBe("HLS, AAC 64/256 kbps");
    expect(describeRunning("icecast", icecast)).toBe("Icecast, MP3 64/192 kbps");
    const apply: StreamApplyStatusDTO = {
      state: "notApplied",
      hls: { ...applied, running: hls },
      icecast: { state: "notApplied", running: icecast, differences: ["highBitrateKbps"], error: null },
    };
    expect(describeRunningOutputs(apply)).toBe("LL-HLS, AAC 64/256 kbps and Icecast, MP3 64/192 kbps");
    expect(describeApplyDifferences(apply)).toBe("Icecast: high bitrate");
    expect(describeRunningOutputs({ ...apply, hls: { ...applied, running: null }, icecast: { ...applied, running: null } })).toBeNull();
  });

  it("plans a start, a stop or a restart per output from the differences", () => {
    const apply: StreamApplyStatusDTO = {
      state: "notApplied",
      hls: { state: "notApplied", running: hls, differences: ["enabled"], error: null },
      icecast: { state: "notApplied", running: null, differences: ["enabled"], error: null },
    };
    expect(planApply(apply)).toEqual({ hls: "stop", icecast: "start" });
    expect(runningOutputs(apply)).toEqual({ hls: true, icecast: false });
    expect(runningOutputs(undefined)).toEqual({ hls: false, icecast: false });
    expect(
      planApply({ ...apply, hls: { state: "notApplied", running: hls, differences: ["codec", "segmentCount"], error: null }, icecast: { ...applied, running: icecast } }),
    ).toEqual({ hls: "restart", icecast: "none" });
  });

  it("plans nothing while the encoder is offline or the status is unknown", () => {
    expect(planApply(undefined)).toEqual({ hls: "none", icecast: "none" });
    const offline: StreamApplyStatusDTO = {
      state: "encoderOffline",
      hls: { state: "encoderOffline", running: null, differences: ["enabled"], error: null },
      icecast: { state: "encoderOffline", running: null, differences: [], error: null },
    };
    expect(planApply(offline)).toEqual({ hls: "none", icecast: "none" });
  });

  it("says what an apply changes and that the other output is not touched", () => {
    const both = { hls: true, icecast: true };
    expect(describeApplyPlan({ hls: "restart", icecast: "none" }, both)).toBe(
      "HLS will restart. Icecast is not touched: it keeps playing.",
    );
    expect(describeApplyPlan({ hls: "none", icecast: "start" }, { hls: true, icecast: false })).toBe(
      "Icecast will start. HLS is not touched: it keeps playing.",
    );
    expect(describeApplyPlan({ hls: "stop", icecast: "restart" }, both)).toBe("HLS will stop and Icecast will restart.");
    // An output that is off is never said to keep playing: stopping the only running one stops the broadcast.
    expect(describeApplyPlan({ hls: "stop", icecast: "none" }, { hls: true, icecast: false })).toBe(
      "HLS will stop. Icecast stays off.",
    );
    expect(describeApplyPlan({ hls: "none", icecast: "start" }, { hls: false, icecast: false })).toBe(
      "Icecast will start. HLS stays off.",
    );
    expect(describeApplyPlan({ hls: "none", icecast: "none" }, both)).toBe("");
  });

  it("knows when both outputs are off", () => {
    expect(broadcastsNothing({ hls: { enabled: false }, icecast: { enabled: false } })).toBe(true);
    expect(broadcastsNothing({ hls: { enabled: false }, icecast: { enabled: true } })).toBe(false);
  });

  it("describes each output from the heartbeat", () => {
    const base = { running: false, healthy: false, runningSettings: null, error: null };
    expect(describeOutputState("hls", base)).toEqual({ state: "off", label: "Off", running: null, error: null });
    expect(describeOutputState("hls", { ...base, running: true, healthy: true, runningSettings: hls })).toEqual({
      state: "on-air",
      label: "On air",
      running: "LL-HLS, AAC 64/256 kbps",
      error: null,
    });
    expect(describeOutputState("icecast", { ...base, running: true, runningSettings: icecast, error: "no progress" })).toMatchObject({
      state: "unhealthy",
      running: "Icecast, MP3 64/192 kbps",
      error: "no progress",
    });
    expect(describeOutputState("icecast", { ...base, error: "ICECAST_SOURCE_PASSWORD is not set" })).toMatchObject({
      state: "failed",
      label: "Not running",
    });
  });
});
