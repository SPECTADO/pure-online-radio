import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicStreamDTO } from "@spectado/shared-types";
import {
  HLS_FALLBACK_SOURCE,
  STREAM_INFO_REFETCH_MS,
  STREAM_INFO_RETRY_MS,
  fetchPublicStream,
  isNotBroadcasting,
  isStreamFailurePause,
  parsePublicStream,
  parseStoredQuality,
  pickStreamSource,
  streamRefetchInterval,
} from "./stream";

const icecast: PublicStreamDTO = {
  preferred: "ICECAST",
  icecast: {
    low: { url: "/stream/low", absoluteUrl: "http://x/stream/low", codec: "MP3", contentType: "audio/mpeg", bitrateKbps: 64 },
    high: { url: "/stream/high", absoluteUrl: "http://x/stream/high", codec: "MP3", contentType: "audio/mpeg", bitrateKbps: 192 },
  },
};
const hls: PublicStreamDTO = { preferred: "HLS", hls: { url: "/master.m3u8", absoluteUrl: "http://x/master.m3u8" } };

describe("parseStoredQuality", () => {
  it("starts on High when nothing (or garbage) is stored", () => {
    expect(parseStoredQuality(null)).toBe("high");
    expect(parseStoredQuality("")).toBe("high");
    expect(parseStoredQuality("medium")).toBe("high");
  });

  it("keeps a remembered choice", () => {
    expect(parseStoredQuality("low")).toBe("low");
    expect(parseStoredQuality("high")).toBe("high");
  });
});

describe("pickStreamSource", () => {
  it("plays the chosen Icecast mount in Icecast mode", () => {
    expect(pickStreamSource(icecast, "low", false)).toEqual({
      engine: "icecast",
      url: "/stream/low",
      contentType: "audio/mpeg",
      codec: "MP3",
    });
    expect(pickStreamSource(icecast, "high", false)?.url).toBe("/stream/high");
  });

  it("ignores the quality in HLS mode (hls.js picks the variant itself)", () => {
    expect(pickStreamSource(hls, "low", false)).toEqual({ engine: "hls", url: "/master.m3u8" });
  });

  it("plays HLS when both outputs run", () => {
    expect(pickStreamSource({ ...icecast, ...hls }, "low", false)).toEqual({ engine: "hls", url: "/master.m3u8" });
  });

  it("attaches nothing when no output runs", () => {
    expect(pickStreamSource({ preferred: null }, "high", false)).toBeNull();
  });

  it("attaches nothing while the first answer is pending, and falls back to HLS when the api has no answer", () => {
    expect(pickStreamSource(undefined, "high", false)).toBeNull();
    expect(pickStreamSource(undefined, "high", true)).toEqual(HLS_FALLBACK_SOURCE);
  });
});

describe("isStreamFailurePause", () => {
  const healthy = { connected: true, playing: true, ended: false, failed: false };

  it("takes a pause of a healthy stream as the listener's (headset, lock screen, OS)", () => {
    expect(isStreamFailurePause(healthy)).toBe(false);
  });

  it("ignores the pause a browser fires when the stream broke: after an error, or before `ended`", () => {
    expect(isStreamFailurePause({ ...healthy, failed: true })).toBe(true);
    expect(isStreamFailurePause({ ...healthy, ended: true })).toBe(true);
  });

  it("never swallows a pause once the listener stopped or nothing is attached", () => {
    expect(isStreamFailurePause({ ...healthy, failed: true, playing: false })).toBe(false);
    expect(isStreamFailurePause({ ...healthy, ended: true, connected: false })).toBe(false);
  });
});

describe("not broadcasting", () => {
  it("is true only once the api answered that no output runs", () => {
    expect(isNotBroadcasting({ preferred: null })).toBe(true);
    expect(isNotBroadcasting(undefined)).toBe(false);
    expect(isNotBroadcasting(hls)).toBe(false);
    expect(isNotBroadcasting(icecast)).toBe(false);
  });

  it("retries sooner while nothing is broadcast, so sound returns shortly after an output is switched on", () => {
    expect(streamRefetchInterval({ preferred: null })).toBe(STREAM_INFO_RETRY_MS);
    expect(streamRefetchInterval(hls)).toBe(STREAM_INFO_REFETCH_MS);
    expect(streamRefetchInterval(undefined)).toBe(STREAM_INFO_REFETCH_MS);
    expect(STREAM_INFO_RETRY_MS).toBeLessThan(STREAM_INFO_REFETCH_MS);
  });
});

describe("re-reading the stream info while the played stream fails", () => {
  it("polls every few seconds while failing, backing off, never slower than the normal poll", () => {
    expect(streamRefetchInterval(hls, 0)).toBe(2_000);
    expect(streamRefetchInterval(icecast, 9_000)).toBe(2_000);
    expect(streamRefetchInterval(hls, 30_000)).toBe(5_000);
    expect(streamRefetchInterval(hls, 10 * 60_000)).toBe(10_000);
    expect(streamRefetchInterval(hls, 10 * 60_000)).toBeLessThan(STREAM_INFO_REFETCH_MS);
  });

  it("leaves a healthy player on the normal poll", () => {
    expect(streamRefetchInterval(hls, null)).toBe(STREAM_INFO_REFETCH_MS);
    expect(streamRefetchInterval(icecast)).toBe(STREAM_INFO_REFETCH_MS);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("goes past the browser's HTTP cache only for the re-reads of a failing stream", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(icecast), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchPublicStream(true)).resolves.toEqual(icecast);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ cache: "no-cache" });
    await fetchPublicStream(false);
    expect(fetchMock.mock.calls[1]![1]).not.toHaveProperty("cache");
    expect(String(fetchMock.mock.calls[1]![0])).toMatch(/\/public\/stream$/);
  });
});

describe("parsePublicStream", () => {
  it("accepts the api's answers as they are", () => {
    expect(parsePublicStream(icecast)).toEqual(icecast);
    expect(parsePublicStream(hls)).toEqual(hls);
    expect(parsePublicStream({ preferred: null })).toEqual({ preferred: null });
  });

  it("upgrades a 0.6 answer (mode instead of preferred)", () => {
    expect(parsePublicStream({ mode: "HLS", hls: hls.hls })).toEqual(hls);
  });

  it("refuses an answer it does not understand", () => {
    for (const bad of [null, "x", {}, { preferred: "DASH" }, { preferred: "HLS", hls: { url: "" } }, { preferred: "ICECAST", icecast: { low: {}, high: {} } }]) {
      expect(() => parsePublicStream(bad)).toThrow();
    }
  });
});
