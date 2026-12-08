import { describe, expect, it, vi } from "vitest";
import type { PublicStreamDTO } from "@spectado/shared-types";

vi.mock("../apiClient", () => ({ apiClient: { get: vi.fn() } }));
const { pickMonitorStream, sameMonitorStream } = await import("./monitorStream");

const icecast: PublicStreamDTO = {
  mode: "ICECAST",
  icecast: {
    low: { url: "/stream/low", absoluteUrl: "http://x/stream/low", codec: "AAC", contentType: "audio/aac", bitrateKbps: 64 },
    high: { url: "/stream/high", absoluteUrl: "http://x/stream/high", codec: "AAC", contentType: "audio/aac", bitrateKbps: 256 },
  },
};

describe("pickMonitorStream", () => {
  it("plays the High mount in Icecast mode", () => {
    expect(pickMonitorStream(icecast)).toEqual({ kind: "icecast", url: "/stream/high" });
  });

  it("plays the master playlist in HLS mode, and when the mode is unknown", () => {
    expect(pickMonitorStream({ mode: "HLS", hls: { url: "/master.m3u8", absoluteUrl: "http://x/master.m3u8" } })).toEqual({
      kind: "hls",
      url: "/master.m3u8",
    });
    expect(pickMonitorStream(null)).toEqual({ kind: "hls", url: "/master.m3u8" });
  });
});

describe("sameMonitorStream", () => {
  it("compares engine and URL", () => {
    expect(sameMonitorStream({ kind: "hls", url: "/a" }, { kind: "hls", url: "/a" })).toBe(true);
    expect(sameMonitorStream({ kind: "hls", url: "/a" }, { kind: "icecast", url: "/a" })).toBe(false);
  });
});
