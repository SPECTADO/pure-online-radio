import { describe, expect, it } from "vitest";
import { buildPublicStream, liveEdgeUrl, PublicStreamSchema, toAbsoluteUrl } from "./public-stream.js";

const settings = { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192 } as const;

describe("buildPublicStream", () => {
  it("describes HLS as the master playlist, relative and absolute", () => {
    const stream = buildPublicStream("HLS", settings, "https://radio.example.com");
    expect(stream).toEqual({
      mode: "HLS",
      hls: { url: "/master.m3u8", absoluteUrl: "https://radio.example.com/master.m3u8" },
    });
    expect(PublicStreamSchema.parse(stream)).toEqual(stream);
  });

  it("describes Icecast as the two fixed public mounts with codec, Content-Type and bitrate", () => {
    const stream = buildPublicStream("ICECAST", settings, "http://localhost:8000/");
    expect(stream).toEqual({
      mode: "ICECAST",
      icecast: {
        low: {
          url: "/stream/low",
          absoluteUrl: "http://localhost:8000/stream/low",
          codec: "MP3",
          contentType: "audio/mpeg",
          bitrateKbps: 64,
        },
        high: {
          url: "/stream/high",
          absoluteUrl: "http://localhost:8000/stream/high",
          codec: "MP3",
          contentType: "audio/mpeg",
          bitrateKbps: 192,
        },
      },
    });
    expect(PublicStreamSchema.parse(stream)).toEqual(stream);
  });

  it("announces AAC mounts as ADTS audio/aac", () => {
    const stream = buildPublicStream("ICECAST", { ...settings, codec: "AAC" }, "http://x");
    if (stream.mode !== "ICECAST") throw new Error("expected Icecast");
    expect(stream.icecast.high.contentType).toBe("audio/aac");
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
