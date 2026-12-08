import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { StreamOutputKey, StreamPipelineSettingsByOutput } from "@spectado/shared-types";
import { silentLogger } from "../__tests__/helpers.js";
import { HealthMonitor, type OutputSlotHealth } from "../health/healthMonitor.js";
import type { Mixer } from "../core/mixer.js";
import type { NatsClient } from "./natsClient.js";
import { StatusPublisher } from "./statusPublisher.js";

/**
 * The heartbeat as a 0.6 api parses it: a copy of the fields of `HeartbeatStatusSchema` at tag v0.6.1
 * (packages/shared-types/src/nats/messages.ts, with StreamOutputModeSchema / StreamPipelineSettingsSchema from
 * dto/stream-settings.ts at that tag) that decide which output it believes is on air.
 */
const V061_PIPELINE = z.object({
  outputMode: z.enum(["HLS", "ICECAST"]),
  codec: z.enum(["AAC", "MP3"]),
  lowBitrateKbps: z.number().int().positive(),
  highBitrateKbps: z.number().int().positive(),
  segmentSeconds: z.number().int().positive(),
  segmentCount: z.number().int().positive(),
  lowLatencyEnabled: z.boolean(),
});
const V061_HEARTBEAT = z.object({
  ts: z.string().datetime(),
  uptimeSec: z.number().nonnegative(),
  activeSlots: z.object({
    primary: z.enum(["track", "filler", "relay", "none"]),
    jingle: z.boolean(),
    mic: z.boolean(),
    micSessions: z.number().int().nonnegative(),
  }),
  mixerUnderruns: z.number().int().nonnegative(),
  outputMode: z.enum(["HLS", "ICECAST"]).default("HLS"),
  appliedSettingsUpdatedAt: z.string().datetime().nullable().optional(),
  runningSettings: V061_PIPELINE.omit({ outputMode: true }).nullable().optional(),
  outputError: z.string().nullable().optional(),
  hlsWriterHealthy: z.boolean(),
  currentSegment: z.string().nullable(),
});

const HLS = { codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false } as const;
const ICECAST = { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 160 } as const;

function slot<K extends StreamOutputKey>(settings: StreamPipelineSettingsByOutput[K], running: boolean, error: string | null = null): OutputSlotHealth<K> {
  return {
    running,
    runningSettings: running ? settings : null,
    startedAt: running ? Date.now() : null,
    refusedBecause: null,
    startFailure: null,
    error,
    isHealthy: () => running,
  };
}

function publishedHeartbeat(hlsRunning: boolean, icecastRunning: boolean): unknown {
  const published: unknown[] = [];
  const nats = { publish: (_subject: string, payload: unknown) => published.push(payload) } as unknown as NatsClient;
  const health = new HealthMonitor({
    appliedSettingsUpdatedAt: null,
    hls: slot<"hls">(HLS, hlsRunning),
    icecast: slot<"icecast">(ICECAST, icecastRunning),
  });
  const mixer = { primarySlotKind: "track", jingleActive: false, micActive: false, underrunCount: 0 } as unknown as Mixer;
  const publisher = new StatusPublisher(nats, health, mixer, silentLogger(), "/nonexistent-hls-dir", () => ({ sessions: [], musicVolume: 1 }));
  publisher.publishHeartbeat();
  // Through JSON, as it travels over NATS.
  return JSON.parse(JSON.stringify(published[0]));
}

describe("StatusPublisher heartbeat, read by a 0.6 api (rolling upgrade)", () => {
  it("an Icecast-only station reads as Icecast with its codec and bitrates", () => {
    const old = V061_HEARTBEAT.parse(publishedHeartbeat(false, true));
    expect(old.outputMode).toBe("ICECAST");
    expect(old.runningSettings).toMatchObject(ICECAST);
    expect(old.outputError).toBeNull();
  });

  it("HLS only, or both, read as HLS with the HLS settings", () => {
    for (const icecast of [false, true]) {
      const old = V061_HEARTBEAT.parse(publishedHeartbeat(true, icecast));
      expect(old.outputMode).toBe("HLS");
      expect(old.runningSettings).toEqual(HLS);
    }
  });

  it("still carries the 0.7 outputs", () => {
    expect(publishedHeartbeat(false, true)).toMatchObject({ outputs: { hls: { running: false }, icecast: { running: true } } });
  });
});
