import { describe, expect, it } from "vitest";
import type { HlsPipelineSettings } from "@spectado/shared-types";
import { loadConfig } from "../config.js";
import { buildMasterEncoderArgs } from "./masterEncoder.js";

const config = loadConfig({ NATS_PASSWORD: "n", API_CALLBACK_TOKEN: "t" });
const settings: HlsPipelineSettings = {
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 192,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
};

describe("buildMasterEncoderArgs", () => {
  const args = buildMasterEncoderArgs(config, settings);
  /** Everything after the input: the options of the single hls output. */
  const output = args.slice(args.indexOf("-i") + 2);
  const value = (name: string) => output[output.indexOf(name) + 1];

  it("reads the HLS output's own FIFO", () => {
    expect(args[args.indexOf("-i") + 1]).toBe(config.pcmFifoPaths.hls);
  });

  it("gives each variant its own bitrate by stream index", () => {
    expect(value("-b:a:0")).toBe("64k");
    expect(value("-b:a:1")).toBe("192k");
  });

  // Both variants share one output: an unindexed per-stream option applies to both streams, and when it is given
  // twice the last value wins. That made "low" a copy of "high" before 0.6.1.
  it("has no unindexed per-stream audio option on the shared output", () => {
    for (const name of ["-b:a", "-ar", "-ac"]) expect(output).not.toContain(name);
  });

  it("sets sample rate and channels per variant in the filter graph", () => {
    const graph = value("-filter_complex");
    expect(graph).toContain("[low_split]aformat=sample_rates=44100:channel_layouts=mono[low_in]");
    expect(graph).toContain("[high_split]aformat=sample_rates=48000:channel_layouts=stereo[high_in]");
  });

  it("maps low as audio stream 0 and high as stream 1, matching var_stream_map", () => {
    const maps = output.filter((_, i) => output[i - 1] === "-map");
    expect(maps).toEqual(["[low_in]", "[high_in]"]);
    expect(value("-var_stream_map")).toBe("a:0,name:low a:1,name:high");
  });
});
