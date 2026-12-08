import { describe, expect, it } from "vitest";
import { HeartbeatStatusSchema } from "../nats/messages.js";
import {
  StreamSettingsResponseSchema,
  StreamSettingsSchema,
  UpdateStreamSettingsRequestSchema,
  streamPipelineDifferences,
  toPipelineSettings,
} from "./stream-settings.js";

const TS = "2026-12-08T12:00:00.000Z";
// A pre-0.6 settings answer / request body: no outputMode.
const oldSettings = {
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 256,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
  updatedAt: TS,
} as const;
const { updatedAt: _updatedAt, ...oldRequest } = oldSettings;

describe("stream settings output mode (v0.6.0)", () => {
  it("parses a pre-0.6 settings answer as HLS", () => {
    expect(StreamSettingsSchema.parse(oldSettings).outputMode).toBe("HLS");
  });

  it("keeps ICECAST and strips the panel-only icecastAvailable from the encoder's parse", () => {
    const parsed = StreamSettingsSchema.parse({ ...oldSettings, outputMode: "ICECAST", icecastAvailable: true });
    expect(parsed.outputMode).toBe("ICECAST");
    expect("icecastAvailable" in parsed).toBe(false);
    expect(StreamSettingsResponseSchema.parse({ ...oldSettings, icecastAvailable: false }).icecastAvailable).toBe(false);
  });

  it("leaves outputMode unset in a request from a pre-0.6 client (the api keeps the saved mode)", () => {
    expect(UpdateStreamSettingsRequestSchema.parse(oldRequest).outputMode).toBeUndefined();
  });

  it("rejects LL-HLS with MP3 in HLS mode (and in a request without a mode)", () => {
    const mp3Ll = { ...oldRequest, codec: "MP3", lowLatencyEnabled: true };
    const hls = UpdateStreamSettingsRequestSchema.safeParse({ ...mp3Ll, outputMode: "HLS" });
    expect(hls.success).toBe(false);
    expect(hls.error?.issues[0]?.path).toEqual(["lowLatencyEnabled"]);
    expect(UpdateStreamSettingsRequestSchema.safeParse(mp3Ll).success).toBe(false);
  });

  it("allows MP3 with the kept LL-HLS flag in Icecast mode", () => {
    const parsed = UpdateStreamSettingsRequestSchema.parse({
      ...oldRequest,
      outputMode: "ICECAST",
      codec: "MP3",
      lowLatencyEnabled: true,
    });
    expect(parsed).toMatchObject({ outputMode: "ICECAST", codec: "MP3", lowLatencyEnabled: true });
  });

  it("checks the bitrate order in both modes", () => {
    for (const outputMode of ["HLS", "ICECAST"] as const) {
      const r = UpdateStreamSettingsRequestSchema.safeParse({ ...oldRequest, outputMode, lowBitrateKbps: 128, highBitrateKbps: 64 });
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]?.path).toEqual(["highBitrateKbps"]);
    }
  });

  it("rejects an unknown output mode", () => {
    expect(UpdateStreamSettingsRequestSchema.safeParse({ ...oldRequest, outputMode: "BOTH" }).success).toBe(false);
  });
});

describe("heartbeat output fields (v0.6.0)", () => {
  const oldHeartbeat = {
    ts: TS,
    uptimeSec: 1,
    activeSlots: { primary: "track", jingle: false, mic: false, micSessions: 0 },
    mixerUnderruns: 0,
    hlsWriterHealthy: true,
    currentSegment: "segment_00000001.ts",
    live: { sessions: [], musicVolume: 0.3 },
  };

  it("parses a pre-0.6 heartbeat as HLS with no applied-settings stamp", () => {
    const parsed = HeartbeatStatusSchema.parse(oldHeartbeat);
    expect(parsed.outputMode).toBe("HLS");
    expect(parsed.appliedSettingsUpdatedAt).toBeUndefined();
  });

  it("carries the Icecast mode and the applied settings' updatedAt", () => {
    const parsed = HeartbeatStatusSchema.parse({
      ...oldHeartbeat,
      outputMode: "ICECAST",
      appliedSettingsUpdatedAt: TS,
      currentSegment: null,
    });
    expect(parsed).toMatchObject({ outputMode: "ICECAST", appliedSettingsUpdatedAt: TS, currentSegment: null });
    expect(HeartbeatStatusSchema.parse({ ...oldHeartbeat, appliedSettingsUpdatedAt: null }).appliedSettingsUpdatedAt).toBeNull();
  });
});

describe("streamPipelineDifferences (Apply and Restart)", () => {
  const hls = {
    outputMode: "HLS",
    codec: "AAC",
    lowBitrateKbps: 64,
    highBitrateKbps: 256,
    segmentSeconds: 4,
    segmentCount: 8,
    lowLatencyEnabled: false,
  } as const;

  it("is empty when the running pipeline matches", () => {
    expect(streamPipelineDifferences(hls, { ...hls })).toEqual([]);
  });

  it("names the mode when only the mode differs (an Icecast refusal: same settings, HLS running)", () => {
    expect(streamPipelineDifferences({ ...hls, outputMode: "ICECAST" }, hls)).toEqual(["outputMode"]);
  });

  it("names a codec or bitrate change in either mode", () => {
    expect(streamPipelineDifferences({ ...hls, highBitrateKbps: 192 }, hls)).toEqual(["highBitrateKbps"]);
    const ice = { ...hls, outputMode: "ICECAST" } as const;
    expect(streamPipelineDifferences({ ...ice, codec: "MP3", lowBitrateKbps: 48 }, ice)).toEqual(["codec", "lowBitrateKbps"]);
  });

  it("counts the HLS-only fields only when the wanted output is HLS", () => {
    expect(streamPipelineDifferences({ ...hls, segmentCount: 10, lowLatencyEnabled: true }, hls)).toEqual([
      "segmentCount",
      "lowLatencyEnabled",
    ]);
    const ice = { ...hls, outputMode: "ICECAST" } as const;
    expect(streamPipelineDifferences({ ...ice, segmentSeconds: 6 }, ice)).toEqual([]);
  });

  it("toPipelineSettings picks the pipeline fields under the given mode", () => {
    expect(toPipelineSettings("ICECAST", { ...hls, updatedAt: "x" } as never)).toEqual({ ...hls, outputMode: "ICECAST" });
  });
});

describe("heartbeat running settings", () => {
  it("parses a heartbeat without runningSettings/outputError (an encoder before Apply and Restart)", () => {
    const parsed = HeartbeatStatusSchema.parse({
      ts: TS,
      uptimeSec: 1,
      activeSlots: { primary: "none", jingle: false, mic: false, micSessions: 0 },
      mixerUnderruns: 0,
      hlsWriterHealthy: true,
      currentSegment: null,
      live: { sessions: [], musicVolume: 0.3 },
    });
    expect(parsed.runningSettings).toBeUndefined();
    expect(parsed.outputError).toBeUndefined();
  });
});
