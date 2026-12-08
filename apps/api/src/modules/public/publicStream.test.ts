import { beforeEach, describe, expect, it, vi } from "vitest";
import { HEARTBEAT_STALE_MS } from "@spectado/shared-types";

const ICECAST_ONLY_ROW = {
  hlsEnabled: false,
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 256,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
  icecastEnabled: true,
  icecastCodec: "MP3",
  icecastLowBitrateKbps: 64,
  icecastHighBitrateKbps: 192,
  updatedAt: new Date("2026-12-08T12:00:00.000Z"),
};
const row = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const findFirst = vi.hoisted(() => vi.fn(async () => row.current));
const heartbeat = vi.hoisted(() => ({
  current: null as { status: { outputs: Record<string, unknown> }; receivedAt: number } | null,
}));

vi.mock("../../config/env.js", () => ({ config: { publicBaseUrl: "https://radio.example.com", icecast: {} } }));
vi.mock("@spectado/database", () => ({ prisma: { streamSettings: { findFirst } } }));
vi.mock("../status/heartbeatCache.js", () => ({ getLatestHeartbeat: () => heartbeat.current }));

const { getPublicStream, resetPublicStreamCache } = await import("./publicStream.js");

const now = 10_000_000;
const off = { running: false, healthy: false, runningSettings: null, error: null };
const hlsRunning = {
  running: true,
  healthy: true,
  runningSettings: { codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false },
  error: null,
};
const HLS = { url: "/master.m3u8", absoluteUrl: "https://radio.example.com/master.m3u8" };

beforeEach(() => {
  resetPublicStreamCache();
  findFirst.mockClear();
  heartbeat.current = null;
  row.current = { ...ICECAST_ONLY_ROW };
});

describe("getPublicStream", () => {
  it("follows the running encoder's outputs, not the saved ones", async () => {
    heartbeat.current = { status: { outputs: { hls: hlsRunning, icecast: off } }, receivedAt: now - 1000 };
    expect(await getPublicStream(now)).toEqual({ preferred: "HLS", hls: HLS });
  });

  it("lists both running outputs and prefers HLS", async () => {
    const icecast = { running: true, healthy: true, runningSettings: { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192 }, error: null };
    heartbeat.current = { status: { outputs: { hls: hlsRunning, icecast } }, receivedAt: now - 1000 };
    const stream = await getPublicStream(now);
    expect(stream.preferred).toBe("HLS");
    expect(stream.hls).toEqual(HLS);
    expect(stream.icecast?.high.bitrateKbps).toBe(192);
  });

  it("has no output and no preference while none runs", async () => {
    heartbeat.current = { status: { outputs: { hls: off, icecast: off } }, receivedAt: now - 1000 };
    expect(await getPublicStream(now)).toEqual({ preferred: null });
  });

  it("falls back to the saved outputs without a fresh heartbeat, with the saved codec and bitrates", async () => {
    heartbeat.current = { status: { outputs: { hls: hlsRunning, icecast: off } }, receivedAt: now - HEARTBEAT_STALE_MS - 1 };
    const stream = await getPublicStream(now);
    expect(stream.preferred).toBe("ICECAST");
    expect(stream.hls).toBeUndefined();
    expect(stream.icecast?.low).toEqual({
      url: "/stream/low",
      absoluteUrl: "https://radio.example.com/stream/low",
      codec: "MP3",
      contentType: "audio/mpeg",
      bitrateKbps: 64,
    });
    expect(stream.icecast?.high.bitrateKbps).toBe(192);
  });

  it("announces the codec and bitrates the encoder runs, not a saved change it has not applied", async () => {
    const icecast = { running: true, healthy: true, runningSettings: { codec: "AAC", lowBitrateKbps: 48, highBitrateKbps: 128 }, error: null };
    heartbeat.current = { status: { outputs: { hls: off, icecast } }, receivedAt: now - 1000 };
    const stream = await getPublicStream(now);
    expect(stream.icecast?.low).toMatchObject({ codec: "AAC", contentType: "audio/aac", bitrateKbps: 48 });
    expect(stream.icecast?.high.bitrateKbps).toBe(128);
  });

  it("reads the settings row at most once per cache window", async () => {
    await getPublicStream(now);
    await getPublicStream(now + 1000);
    expect(findFirst).toHaveBeenCalledTimes(1);
    row.current = { ...row.current, hlsEnabled: true };
    expect((await getPublicStream(now + 6000)).preferred).toBe("HLS");
    expect(findFirst).toHaveBeenCalledTimes(2);
  });
});
