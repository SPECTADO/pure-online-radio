import { describe, expect, it } from "vitest";
import { applyModeSwitch, describeDifferences, describeRunning } from "./streamApply";

const running = {
  outputMode: "HLS",
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 256,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: true,
} as const;

describe("streamApply helpers", () => {
  it("describes the differences and the running output", () => {
    expect(describeDifferences(["outputMode", "highBitrateKbps", "mystery"])).toBe("output, high bitrate, mystery");
    expect(describeRunning(running)).toBe("LL-HLS, AAC 64/256 kbps");
    expect(describeRunning({ ...running, outputMode: "ICECAST", codec: "MP3" })).toBe("Icecast, MP3 64/256 kbps");
  });

  it("detects an output switch only when the running mode differs from the saved one", () => {
    expect(applyModeSwitch("ICECAST", running)).toEqual({ from: "HLS", to: "ICECAST" });
    expect(applyModeSwitch("HLS", running)).toBeNull();
    expect(applyModeSwitch("ICECAST", null)).toBeNull();
  });
});
