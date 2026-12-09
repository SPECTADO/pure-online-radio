import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { silentLogger } from "../__tests__/helpers.js";

const spawned: string[][] = [];
vi.mock("../process/ffmpegProcess.js", () => ({
  FfmpegProcess: class extends EventEmitter {
    kill = vi.fn();
    constructor(
      _command: string,
      readonly args: string[],
    ) {
      super();
      spawned.push(args);
    }
    start(): void {}
  },
}));

const { RelaySource, relayFfmpegArgs, isHttpUrl, RELAY_PROTOCOL_WHITELIST } = await import("./relaySource.js");

afterEach(() => {
  spawned.length = 0;
});

describe("relay ffmpeg input", () => {
  it("limits ffmpeg to the http(s) protocols, before the input", () => {
    const args = relayFfmpegArgs("https://example.com/live.m3u8");
    const whitelist = args.indexOf("-protocol_whitelist");
    expect(whitelist).toBeGreaterThan(-1);
    expect(args[whitelist + 1]).toBe(RELAY_PROTOCOL_WHITELIST);
    expect(RELAY_PROTOCOL_WHITELIST.split(",")).not.toContain("file");
    expect(RELAY_PROTOCOL_WHITELIST.split(",")).not.toContain("pipe");
    expect(whitelist).toBeLessThan(args.indexOf("-i"));
    expect(args[args.indexOf("-i") + 1]).toBe("https://example.com/live.m3u8");
  });

  it("knows an http(s) URL", () => {
    expect(isHttpUrl("http://a.example/x")).toBe(true);
    expect(isHttpUrl("HTTPS://a.example/x")).toBe(true);
    for (const url of ["file:///etc/passwd", "concat:a|b", "pipe:0", "tcp://10.0.0.1:1", "/etc/passwd", ""]) {
      expect(isHttpUrl(url)).toBe(false);
    }
  });
});

describe("RelaySource", () => {
  it("starts ffmpeg for an http(s) URL", () => {
    const source = new RelaySource({ relayId: "r1", url: "http://a.example/live", onFailure: "retry" }, silentLogger());
    expect(spawned).toHaveLength(1);
    source.destroy();
  });

  it.each(["retry", "fallbackToQueue"] as const)("never starts ffmpeg for a non-http URL and reports it failed (onFailure %s)", async (onFailure) => {
    const source = new RelaySource({ relayId: "r1", url: "file:///etc/passwd", onFailure }, silentLogger());
    const failed = new Promise((resolve) => source.once("failed", resolve));
    await failed;
    expect(spawned).toHaveLength(0);
    expect(source.getFrame()).toBeNull();
    source.destroy();
  });
});
