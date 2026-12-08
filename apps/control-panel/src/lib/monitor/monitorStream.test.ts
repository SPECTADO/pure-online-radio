import { describe, expect, it, vi } from "vitest";
import type { PublicStreamDTO } from "@spectado/shared-types";

vi.mock("../apiClient", () => ({ apiClient: { get: vi.fn() } }));
const { pickMonitorStream, sameMonitorStream, loadMonitorStream } = await import("./monitorStream");
const { apiClient } = await import("../apiClient");

const icecast: PublicStreamDTO = {
  preferred: "ICECAST",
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
    expect(pickMonitorStream({ preferred: "HLS", hls: { url: "/master.m3u8", absoluteUrl: "http://x/master.m3u8" } })).toEqual({
      kind: "hls",
      url: "/master.m3u8",
    });
    expect(pickMonitorStream(null)).toEqual({ kind: "hls", url: "/master.m3u8" });
  });

  it("prefers HLS when both outputs run", () => {
    const hls = { url: "/master.m3u8", absoluteUrl: "http://x/master.m3u8" };
    expect(pickMonitorStream({ ...icecast, preferred: "HLS", hls })).toEqual({ kind: "hls", url: "/master.m3u8" });
  });
});

describe("sameMonitorStream", () => {
  it("compares engine and URL", () => {
    expect(sameMonitorStream({ kind: "hls", url: "/a" }, { kind: "hls", url: "/a" })).toBe(true);
    expect(sameMonitorStream({ kind: "hls", url: "/a" }, { kind: "icecast", url: "/a" })).toBe(false);
  });
});

describe("pickMonitorStream with no output", () => {
  it("is none when no output runs, so the Monitor shows a clear state instead of retrying HLS", () => {
    expect(pickMonitorStream({ preferred: null })).toEqual({ kind: "none" });
  });

  it("treats none as equal to none only", () => {
    expect(sameMonitorStream({ kind: "none" }, { kind: "none" })).toBe(true);
    expect(sameMonitorStream({ kind: "none" }, { kind: "hls", url: "/master.m3u8" })).toBe(false);
    expect(sameMonitorStream({ kind: "icecast", url: "/stream/high" }, { kind: "none" })).toBe(false);
  });
});

describe("loadMonitorStream", () => {
  it("re-reads past the browser's HTTP cache when asked fresh (the played stream failed), not on the normal poll", async () => {
    const get = vi.mocked(apiClient.get);
    get.mockResolvedValue(icecast);
    await expect(loadMonitorStream(true)).resolves.toEqual({ kind: "icecast", url: "/stream/high" });
    expect(get).toHaveBeenLastCalledWith("/public/stream", { cache: "no-cache" });
    await loadMonitorStream();
    expect(get).toHaveBeenLastCalledWith("/public/stream", {});
  });
});
