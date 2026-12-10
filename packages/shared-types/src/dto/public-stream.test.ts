import { describe, expect, it } from "vitest";
import { buildPublicStream, liveEdgeUrl, preferredOutput, PublicStreamSchema, toAbsoluteUrl, trimTrailingSlashes } from "./public-stream.js";

const settings = { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192 } as const;

const icecastMounts = (base: string, codec: "MP3" | "AAC", contentType: string) => ({
  low: { url: "/stream/low", absoluteUrl: `${base}/stream/low`, codec, contentType, bitrateKbps: 64 },
  high: { url: "/stream/high", absoluteUrl: `${base}/stream/high`, codec, contentType, bitrateKbps: 192 },
});

describe("buildPublicStream", () => {
  it("describes HLS alone as the master playlist, relative and absolute, and prefers it", () => {
    const stream = buildPublicStream({ hls: true, icecast: null }, "https://radio.example.com");
    expect(stream).toEqual({
      preferred: "HLS",
      hls: { url: "/master.m3u8", absoluteUrl: "https://radio.example.com/master.m3u8" },
    });
    expect(PublicStreamSchema.parse(stream)).toEqual(stream);
  });

  it("describes Icecast alone as the two fixed public mounts with codec, Content-Type and bitrate", () => {
    const stream = buildPublicStream({ hls: false, icecast: settings }, "http://localhost:8000/");
    expect(stream).toEqual({ preferred: "ICECAST", icecast: icecastMounts("http://localhost:8000", "MP3", "audio/mpeg") });
    expect(PublicStreamSchema.parse(stream)).toEqual(stream);
  });

  it("lists both outputs when both run and prefers HLS", () => {
    const stream = buildPublicStream({ hls: true, icecast: settings }, "http://x");
    expect(stream.preferred).toBe("HLS");
    expect(stream.hls?.url).toBe("/master.m3u8");
    expect(stream.icecast).toEqual(icecastMounts("http://x", "MP3", "audio/mpeg"));
  });

  it("has no output and no preference when none runs", () => {
    const stream = buildPublicStream({ hls: false, icecast: null }, "http://x");
    expect(stream).toEqual({ preferred: null });
    expect(PublicStreamSchema.parse(stream)).toEqual(stream);
  });

  it("announces AAC mounts as ADTS audio/aac", () => {
    const stream = buildPublicStream({ hls: false, icecast: { ...settings, codec: "AAC" } }, "http://x");
    expect(stream.icecast?.high.contentType).toBe("audio/aac");
  });
});

describe("PublicStreamSchema upgrade from 0.6", () => {
  it("reads a 0.6 HLS answer as HLS preferred", () => {
    const hls = { url: "/master.m3u8", absoluteUrl: "http://x/master.m3u8" };
    expect(PublicStreamSchema.parse({ mode: "HLS", hls })).toEqual({ preferred: "HLS", hls });
  });

  it("reads a 0.6 Icecast answer as Icecast preferred", () => {
    const icecast = icecastMounts("http://x", "MP3", "audio/mpeg");
    expect(PublicStreamSchema.parse({ mode: "ICECAST", icecast })).toEqual({ preferred: "ICECAST", icecast });
  });
});

describe("preferredOutput", () => {
  it("prefers HLS, then Icecast, else null", () => {
    expect(preferredOutput({ hls: true, icecast: true })).toBe("HLS");
    expect(preferredOutput({ hls: false, icecast: true })).toBe("ICECAST");
    expect(preferredOutput({ hls: false, icecast: false })).toBeNull();
  });
});

describe("toAbsoluteUrl", () => {
  it("joins without a double slash", () => {
    expect(toAbsoluteUrl("http://a/", "/x")).toBe("http://a/x");
    expect(toAbsoluteUrl("http://a//", "/x")).toBe("http://a/x");
    expect(toAbsoluteUrl("http://a", "/x")).toBe("http://a/x");
  });
});

describe("liveEdgeUrl", () => {
  it("adds a cache-busting query", () => {
    expect(liveEdgeUrl("/stream/high", 123)).toBe("/stream/high?t=123");
    expect(liveEdgeUrl("/stream/high?a=1", 123)).toBe("/stream/high?a=1&t=123");
  });
});

describe("trimTrailingSlashes", () => {
  it("drops every trailing slash and nothing else", () => {
    expect(trimTrailingSlashes("http://a//")).toBe("http://a");
    expect(trimTrailingSlashes("///")).toBe("");
    expect(trimTrailingSlashes("")).toBe("");
    expect(trimTrailingSlashes("/x/y")).toBe("/x/y");
  });
  it("stays linear on a long run of slashes followed by another character", () => {
    const input = "/".repeat(100_000) + "x";
    const started = performance.now();
    expect(trimTrailingSlashes(input)).toBe(input);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
