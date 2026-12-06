import { describe, expect, it } from "vitest";
import {
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_FORMATS,
  LIVE_MIC_PROTOCOL_VERSION,
  LiveMicFormatSchema,
  firstChunkMatchesFormat,
  isTerminalLiveMicCloseCode,
  liveMicMimeType,
  parseLiveMicClientMessage,
  parseLiveMicServerMessage,
} from "./protocol.js";

describe("hello", () => {
  it("accepts a v3 hello with a known format", () => {
    for (const format of ["opus-webm", "opus-ogg"] as const) {
      const msg = { type: "hello", v: 3, token: "t", format };
      expect(parseLiveMicClientMessage(JSON.stringify(msg))).toEqual(msg);
    }
    expect(LIVE_MIC_PROTOCOL_VERSION).toBe(3);
  });

  it("rejects a v2 hello, unknown formats and a missing format", () => {
    expect(
      parseLiveMicClientMessage(JSON.stringify({ type: "hello", v: 2, token: "t", sampleRate: 48000 })),
    ).toBeNull();
    expect(parseLiveMicClientMessage(JSON.stringify({ type: "hello", v: 3, token: "t", format: "pcm" }))).toBeNull();
    expect(parseLiveMicClientMessage(JSON.stringify({ type: "hello", v: 3, token: "t", format: "mp3" }))).toBeNull();
    expect(parseLiveMicClientMessage(JSON.stringify({ type: "hello", v: 3, token: "t" }))).toBeNull();
    expect(
      parseLiveMicClientMessage(JSON.stringify({ type: "hello", v: 3, token: "", format: "opus-webm" })),
    ).toBeNull();
  });

  it("parses bye and rejects garbage", () => {
    expect(parseLiveMicClientMessage('{"type":"bye"}')).toEqual({ type: "bye" });
    expect(parseLiveMicClientMessage("not json")).toBeNull();
    expect(parseLiveMicClientMessage('{"type":"nope"}')).toBeNull();
  });
});

describe("server messages", () => {
  it("round-trips ready, stats and ending", () => {
    const msgs = [
      { type: "ready" },
      { type: "stats", state: "live", bufferMs: 2400, targetMs: 600, levelDb: -18, underruns: 0 },
      { type: "ending", reason: "stopped" },
    ];
    for (const m of msgs) expect(parseLiveMicServerMessage(JSON.stringify(m))).toEqual(m);
  });
});

describe("close codes", () => {
  it("treats badStream as terminal and encoderError as retryable", () => {
    expect(LIVE_MIC_CLOSE_CODES.badStream).toBe(4400);
    expect(LIVE_MIC_CLOSE_CODES.encoderError).toBe(4500);
    expect(isTerminalLiveMicCloseCode(4400)).toBe(true);
    expect(isTerminalLiveMicCloseCode(4500)).toBe(false);
    expect(isTerminalLiveMicCloseCode(4001)).toBe(true);
    expect(isTerminalLiveMicCloseCode(4008)).toBe(true);
    expect(isTerminalLiveMicCloseCode(4009)).toBe(true);
    expect(isTerminalLiveMicCloseCode(1006)).toBe(false);
  });
});

describe("formats", () => {
  it("lists every format once, webm first, with Opus mime types", () => {
    expect(LIVE_MIC_FORMATS.map((f) => f.format)).toEqual(LiveMicFormatSchema.options);
    expect(LIVE_MIC_FORMATS[0]).toEqual({ format: "opus-webm", mimeType: "audio/webm;codecs=opus" });
    expect(liveMicMimeType("opus-ogg")).toBe("audio/ogg;codecs=opus");
  });

  it("checks the first chunk's container magic", () => {
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00]);
    const ogg = new TextEncoder().encode("OggS\0\x02");
    expect(firstChunkMatchesFormat("opus-webm", webm)).toBe(true);
    expect(firstChunkMatchesFormat("opus-ogg", ogg)).toBe(true);
    expect(firstChunkMatchesFormat("opus-webm", ogg)).toBe(false);
    expect(firstChunkMatchesFormat("opus-ogg", webm)).toBe(false);
    expect(firstChunkMatchesFormat("opus-webm", webm.subarray(0, 3))).toBe(false);
    expect(firstChunkMatchesFormat("opus-ogg", new Uint8Array(0))).toBe(false);
  });

  it("works on a view with a non-zero byteOffset (a pooled Node Buffer)", () => {
    const backing = new Uint8Array([0xff, 0xff, 0x1a, 0x45, 0xdf, 0xa3, 0x00]);
    expect(firstChunkMatchesFormat("opus-webm", backing.subarray(2))).toBe(true);
    expect(firstChunkMatchesFormat("opus-webm", Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))).toBe(true);
  });
});
