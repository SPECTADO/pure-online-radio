import { describe, expect, it } from "vitest";
import { CommandAckStatusSchema, HeartbeatStatusSchema, legacyHeartbeatFields } from "../nats/messages.js";
import {
  StreamSettingsResponseSchema,
  StreamSettingsSchema,
  UpdateStreamSettingsRequestSchema,
  mergeStreamSettingsUpdate,
  outputPipelineDifferences,
  streamPipelineDifferences,
  streamSettingsIssues,
  toLegacyStreamSettings,
  type StreamOutputsSettings,
} from "./stream-settings.js";

const TS = "2026-12-08T12:00:00.000Z";
const hlsPipeline = {
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 256,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
} as const;
const icecastPipeline = { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 128 } as const;
const saved: StreamOutputsSettings = {
  hls: { enabled: true, ...hlsPipeline },
  icecast: { enabled: false, ...icecastPipeline },
};

// A 0.6 settings answer / request body: flat, with an optional outputMode.
const legacySettings = { ...hlsPipeline, updatedAt: TS } as const;

describe("StreamSettingsSchema (v0.7.0)", () => {
  it("parses the grouped shape and strips the 0.6 projection and panel-only fields", () => {
    const parsed = StreamSettingsSchema.parse({
      ...saved,
      ...toLegacyStreamSettings(saved),
      icecastAvailable: true,
      updatedAt: TS,
    });
    expect(parsed).toEqual({ ...saved, updatedAt: TS });
  });

  it("upgrades a 0.6 HLS answer: HLS on with the shared settings, Icecast off with a copy of them", () => {
    expect(StreamSettingsSchema.parse({ ...legacySettings, outputMode: "HLS" })).toEqual({
      hls: { enabled: true, ...hlsPipeline },
      icecast: { enabled: false, codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256 },
      updatedAt: TS,
    });
    // A pre-0.6 answer has no outputMode at all: HLS.
    expect(StreamSettingsSchema.parse(legacySettings).hls.enabled).toBe(true);
  });

  it("upgrades a 0.6 Icecast answer: Icecast on, HLS off, both with the shared codec and bitrates", () => {
    const parsed = StreamSettingsSchema.parse({ ...legacySettings, codec: "MP3", outputMode: "ICECAST" });
    expect(parsed.hls).toMatchObject({ enabled: false, codec: "MP3" });
    expect(parsed.icecast).toEqual({ enabled: true, codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 256 });
  });

  it("upgrades a 0.6 panel response and drops its 0.6 apply block", () => {
    const parsed = StreamSettingsResponseSchema.parse({
      ...legacySettings,
      outputMode: "HLS",
      icecastAvailable: false,
      apply: { state: "applied", running: null, differences: [], outputError: null },
    });
    expect(parsed.icecastAvailable).toBe(false);
    expect(parsed.apply).toBeUndefined();
    expect(parsed.hls.enabled).toBe(true);
  });
});

describe("toLegacyStreamSettings (for a 0.6 encoder)", () => {
  it("projects HLS when it is on, Icecast when only it is on, HLS when none is", () => {
    expect(toLegacyStreamSettings(saved)).toEqual({ outputMode: "HLS", ...hlsPipeline });
    const icecastOnly = { hls: { ...saved.hls, enabled: false }, icecast: { ...saved.icecast, enabled: true } };
    expect(toLegacyStreamSettings(icecastOnly)).toEqual({
      outputMode: "ICECAST",
      ...icecastPipeline,
      segmentSeconds: 4,
      segmentCount: 8,
      lowLatencyEnabled: false,
    });
    const none = { hls: { ...saved.hls, enabled: false }, icecast: saved.icecast };
    expect(toLegacyStreamSettings(none).outputMode).toBe("HLS");
  });
});

describe("UpdateStreamSettingsRequestSchema + mergeStreamSettingsUpdate", () => {
  it("merges a full grouped request", () => {
    const body = { hls: { ...saved.hls, highBitrateKbps: 192 }, icecast: { ...saved.icecast, enabled: true } };
    const update = UpdateStreamSettingsRequestSchema.parse(body);
    expect(mergeStreamSettingsUpdate(saved, update)).toEqual(body);
  });

  it("keeps absent groups and fields as saved", () => {
    const update = UpdateStreamSettingsRequestSchema.parse({ icecast: { lowBitrateKbps: 96 } });
    expect(mergeStreamSettingsUpdate(saved, update)).toEqual({
      hls: saved.hls,
      icecast: { ...saved.icecast, lowBitrateKbps: 96 },
    });
  });

  it("checks the ranges per field", () => {
    expect(UpdateStreamSettingsRequestSchema.safeParse({ icecast: { highBitrateKbps: 500 } }).success).toBe(false);
    expect(UpdateStreamSettingsRequestSchema.safeParse({ hls: { segmentCount: 2 } }).success).toBe(false);
    expect(UpdateStreamSettingsRequestSchema.safeParse({ icecast: { codec: "OGG" } }).success).toBe(false);
  });

  it("upgrades a pre-0.6 body (no outputMode): HLS settings only, both Enabled flags as saved", () => {
    const update = UpdateStreamSettingsRequestSchema.parse({ ...hlsPipeline, highBitrateKbps: 192 });
    expect(update).toEqual({ hls: { ...hlsPipeline, highBitrateKbps: 192 } });
    expect(mergeStreamSettingsUpdate({ ...saved, icecast: { ...saved.icecast, enabled: true } }, update).icecast.enabled).toBe(true);
  });

  it("upgrades a 0.6 HLS body: HLS on with its settings, Icecast off", () => {
    const update = UpdateStreamSettingsRequestSchema.parse({ ...hlsPipeline, outputMode: "HLS" });
    const merged = mergeStreamSettingsUpdate({ ...saved, icecast: { ...saved.icecast, enabled: true } }, update);
    expect(merged).toEqual(saved);
  });

  it("upgrades a 0.6 Icecast body: Icecast on with the flat codec/bitrates, HLS off and its codec kept", () => {
    const update = UpdateStreamSettingsRequestSchema.parse({
      ...hlsPipeline,
      outputMode: "ICECAST",
      codec: "MP3",
      highBitrateKbps: 192,
      segmentCount: 10,
    });
    expect(mergeStreamSettingsUpdate(saved, update)).toEqual({
      hls: { ...saved.hls, enabled: false, segmentCount: 10 },
      icecast: { enabled: true, codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192 },
    });
  });
});

describe("streamSettingsIssues", () => {
  it("accepts both outputs off", () => {
    expect(streamSettingsIssues({ hls: { ...saved.hls, enabled: false }, icecast: saved.icecast })).toEqual([]);
  });

  it("checks the bitrate order per output, enabled or not", () => {
    const issues = streamSettingsIssues({
      hls: { ...saved.hls, lowBitrateKbps: 128, highBitrateKbps: 64 },
      icecast: { ...saved.icecast, lowBitrateKbps: 128, highBitrateKbps: 64 },
    });
    expect(issues.map((i) => i.path)).toEqual([
      ["hls", "highBitrateKbps"],
      ["icecast", "highBitrateKbps"],
    ]);
  });

  it("rejects LL-HLS with MP3 while HLS is enabled", () => {
    const issues = streamSettingsIssues({ ...saved, hls: { ...saved.hls, codec: "MP3", lowLatencyEnabled: true } });
    expect(issues.map((i) => i.path)).toEqual([["hls", "lowLatencyEnabled"]]);
  });

  it("allows a disabled HLS to keep MP3 + the LL flag (a migrated 0.6 Icecast-mode row)", () => {
    const hls = { ...saved.hls, enabled: false, codec: "MP3", lowLatencyEnabled: true } as const;
    expect(streamSettingsIssues({ hls, icecast: { ...saved.icecast, enabled: true } })).toEqual([]);
  });

  it("does not apply the LL rule to Icecast", () => {
    expect(streamSettingsIssues({ ...saved, icecast: { ...saved.icecast, enabled: true, codec: "MP3" } })).toEqual([]);
  });
});

describe("streamPipelineDifferences (Apply and Restart, per output)", () => {
  it("is empty per output when what runs matches", () => {
    expect(streamPipelineDifferences(saved, { hls: hlsPipeline, icecast: null })).toEqual({ hls: [], icecast: [] });
  });

  it("names `enabled` for an output to start or to stop", () => {
    const wanted = { hls: { ...saved.hls, enabled: false }, icecast: { ...saved.icecast, enabled: true } };
    expect(streamPipelineDifferences(wanted, { hls: hlsPipeline, icecast: null })).toEqual({
      hls: ["enabled"],
      icecast: ["enabled"],
    });
  });

  it("ignores the kept settings of an output that is off and not running", () => {
    expect(outputPipelineDifferences("icecast", { ...saved.icecast, codec: "AAC" }, null)).toEqual([]);
  });

  it("names changed fields of a running output, the other output untouched", () => {
    const wanted = { hls: saved.hls, icecast: { ...saved.icecast, enabled: true, highBitrateKbps: 192 } };
    expect(streamPipelineDifferences(wanted, { hls: hlsPipeline, icecast: icecastPipeline })).toEqual({
      hls: [],
      icecast: ["highBitrateKbps"],
    });
    expect(
      outputPipelineDifferences("hls", { ...saved.hls, segmentCount: 10, lowLatencyEnabled: true }, hlsPipeline),
    ).toEqual(["segmentCount", "lowLatencyEnabled"]);
  });
});

describe("heartbeat outputs (v0.7.0)", () => {
  const base = {
    ts: TS,
    uptimeSec: 1,
    activeSlots: { primary: "track", jingle: false, mic: false, micSessions: 0 },
    mixerUnderruns: 0,
    hlsWriterHealthy: true,
    currentSegment: "segment_00000001.ts",
    live: { sessions: [], musicVolume: 0.3 },
  };
  const off = { running: false, healthy: false, runningSettings: null, error: null };

  it("parses the 0.7 shape", () => {
    const outputs = {
      hls: { running: true, healthy: true, runningSettings: hlsPipeline, error: null },
      icecast: { running: true, healthy: false, runningSettings: icecastPipeline, error: "push failed" },
    };
    expect(HeartbeatStatusSchema.parse({ ...base, outputs }).outputs).toEqual(outputs);
  });

  it("reads a pre-0.6 heartbeat (no mode, no running settings) as HLS running, settings unknown", () => {
    const parsed = HeartbeatStatusSchema.parse(base);
    expect(parsed.outputs).toEqual({
      hls: { running: true, healthy: true, runningSettings: null, error: null },
      icecast: off,
    });
    expect(parsed.appliedSettingsUpdatedAt).toBeUndefined();
  });

  it("reads a 0.6 HLS heartbeat with its running settings and error", () => {
    const parsed = HeartbeatStatusSchema.parse({
      ...base,
      outputMode: "HLS",
      appliedSettingsUpdatedAt: TS,
      runningSettings: hlsPipeline,
      outputError: "Icecast refused",
    });
    expect(parsed.outputs.hls).toEqual({ running: true, healthy: true, runningSettings: hlsPipeline, error: "Icecast refused" });
    expect(parsed.outputs.icecast).toEqual(off);
    expect("outputMode" in parsed).toBe(false);
  });

  it("reads a 0.6 Icecast heartbeat as Icecast running with its codec and bitrates, HLS off", () => {
    const parsed = HeartbeatStatusSchema.parse({
      ...base,
      outputMode: "ICECAST",
      hlsWriterHealthy: false,
      currentSegment: null,
      runningSettings: { ...hlsPipeline, codec: "MP3" },
      outputError: null,
    });
    expect(parsed.outputs.hls).toEqual(off);
    expect(parsed.outputs.icecast).toEqual({
      running: true,
      healthy: false,
      runningSettings: { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 256 },
      error: null,
    });
  });
});

describe("0.6 compatibility fields of a 0.7 heartbeat", () => {
  const off = { running: false, healthy: false, runningSettings: null, error: null };
  const hlsOn = { running: true, healthy: true, runningSettings: hlsPipeline, error: null };
  const icecastOn = { running: true, healthy: false, runningSettings: icecastPipeline, error: "push failed" };

  it("is Icecast only when Icecast runs and HLS does not, in the 0.6 flat shape", () => {
    expect(legacyHeartbeatFields({ hls: off, icecast: icecastOn })).toEqual({
      outputMode: "ICECAST",
      runningSettings: { ...icecastPipeline, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false },
      outputError: "push failed",
    });
  });

  it("is HLS otherwise: both running, HLS only, or nothing running", () => {
    const hls = { outputMode: "HLS", runningSettings: hlsPipeline, outputError: null };
    expect(legacyHeartbeatFields({ hls: hlsOn, icecast: icecastOn })).toEqual(hls);
    expect(legacyHeartbeatFields({ hls: hlsOn, icecast: off })).toEqual(hls);
    expect(legacyHeartbeatFields({ hls: { ...off, error: "x" }, icecast: off })).toEqual({
      outputMode: "HLS",
      runningSettings: null,
      outputError: "x",
    });
  });

  it("survives the 0.7 schema (the encoder publishes the parsed heartbeat), and the 0.7 reading uses `outputs`", () => {
    const outputs = { hls: off, icecast: icecastOn };
    const heartbeat = {
      ts: TS,
      uptimeSec: 1,
      activeSlots: { primary: "track", jingle: false, mic: false, micSessions: 0 },
      mixerUnderruns: 0,
      hlsWriterHealthy: false,
      currentSegment: null,
      live: { sessions: [], musicVolume: 0.3 },
      outputs,
      ...legacyHeartbeatFields(outputs),
    };
    const parsed = HeartbeatStatusSchema.parse(heartbeat);
    expect(parsed.outputMode).toBe("ICECAST");
    expect(parsed.runningSettings?.codec).toBe("MP3");
    expect(parsed.outputError).toBe("push failed");
    // A 0.7 reader is unaffected: the outputs are taken as sent, not rebuilt from the 0.6 fields.
    expect(parsed.outputs).toEqual(outputs);
    // Even when the 0.6 fields disagree with `outputs`.
    expect(HeartbeatStatusSchema.parse({ ...heartbeat, outputMode: "HLS" }).outputs).toEqual(outputs);
  });
});

describe("output.reload ack", () => {
  it("carries a per-output result, and parses without one (other acks, a 0.6 encoder)", () => {
    const outputs = {
      hls: { action: "unchanged", ok: true, error: null },
      icecast: { action: "restarted", ok: false, error: "not healthy in time" },
    } as const;
    expect(CommandAckStatusSchema.parse({ commandId: "c", ok: false, error: "x", outputs }).outputs).toEqual(outputs);
    expect(CommandAckStatusSchema.parse({ commandId: "c", ok: true, error: null }).outputs).toBeUndefined();
  });
});
