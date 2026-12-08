import { beforeEach, describe, expect, it, vi } from "vitest";
import { HEARTBEAT_STALE_MS } from "@spectado/shared-types";

const row = vi.hoisted(() => ({
  current: { outputMode: "ICECAST", codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192 } as Record<string, unknown>,
}));
const findFirst = vi.hoisted(() => vi.fn(async () => row.current));
const heartbeat = vi.hoisted(() => ({
  current: null as { status: { outputMode: "HLS" | "ICECAST"; runningSettings?: Record<string, unknown> }; receivedAt: number } | null,
}));

vi.mock("../../config/env.js", () => ({ config: { publicBaseUrl: "https://radio.example.com", icecast: {} } }));
vi.mock("@spectado/database", () => ({ prisma: { streamSettings: { findFirst } } }));
vi.mock("../status/heartbeatCache.js", () => ({ getLatestHeartbeat: () => heartbeat.current }));

const { getPublicStream, resetPublicStreamCache } = await import("./publicStream.js");

const now = 10_000_000;

beforeEach(() => {
  resetPublicStreamCache();
  findFirst.mockClear();
  heartbeat.current = null;
  row.current = { outputMode: "ICECAST", codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192 };
});

describe("getPublicStream", () => {
  it("follows the running encoder's mode, not the saved one", async () => {
    heartbeat.current = { status: { outputMode: "HLS" }, receivedAt: now - 1000 };
    expect(await getPublicStream(now)).toEqual({
      mode: "HLS",
      hls: { url: "/master.m3u8", absoluteUrl: "https://radio.example.com/master.m3u8" },
    });
  });

  it("falls back to the saved mode without a fresh heartbeat, with the saved codec and bitrates", async () => {
    heartbeat.current = { status: { outputMode: "HLS" }, receivedAt: now - HEARTBEAT_STALE_MS - 1 };
    const stream = await getPublicStream(now);
    expect(stream.mode).toBe("ICECAST");
    if (stream.mode !== "ICECAST") return;
    expect(stream.icecast.low).toEqual({
      url: "/stream/low",
      absoluteUrl: "https://radio.example.com/stream/low",
      codec: "MP3",
      contentType: "audio/mpeg",
      bitrateKbps: 64,
    });
    expect(stream.icecast.high.bitrateKbps).toBe(192);
  });

  it("announces the codec and bitrates the encoder runs, not a saved change it has not applied", async () => {
    heartbeat.current = {
      status: {
        outputMode: "ICECAST",
        runningSettings: { codec: "AAC", lowBitrateKbps: 48, highBitrateKbps: 128, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false },
      },
      receivedAt: now - 1000,
    };
    const stream = await getPublicStream(now);
    if (stream.mode !== "ICECAST") throw new Error("expected Icecast");
    expect(stream.icecast.low).toMatchObject({ codec: "AAC", contentType: "audio/aac", bitrateKbps: 48 });
    expect(stream.icecast.high.bitrateKbps).toBe(128);
  });

  it("reads the settings row at most once per cache window", async () => {
    await getPublicStream(now);
    await getPublicStream(now + 1000);
    expect(findFirst).toHaveBeenCalledTimes(1);
    row.current = { ...row.current, outputMode: "HLS" };
    expect((await getPublicStream(now + 6000)).mode).toBe("HLS");
    expect(findFirst).toHaveBeenCalledTimes(2);
  });
});
