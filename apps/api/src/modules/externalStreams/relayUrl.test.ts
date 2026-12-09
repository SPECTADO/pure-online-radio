import { afterEach, describe, expect, it, vi } from "vitest";

const config = { podcastAllowPrivateNetworks: false, relayAllowPrivateNetworks: false };
vi.mock("../../config/env.js", () => ({ config }));

const { relayUrlProblem } = await import("./relayUrl.js");

afterEach(() => {
  config.podcastAllowPrivateNetworks = false;
  config.relayAllowPrivateNetworks = false;
});

describe("relayUrlProblem", () => {
  it("accepts a public http(s) URL, also with credentials", async () => {
    expect(await relayUrlProblem("https://93.184.216.34/stream.mp3")).toBeNull();
    expect(await relayUrlProblem("http://source:secret@93.184.216.34:8000/live")).toBeNull();
  });

  it.each([
    "file:///etc/passwd",
    "file:///run/encoder/pcm/hls.fifo",
    "concat:/etc/passwd|/etc/hosts",
    "tcp://10.0.0.1:2375",
    "pipe:0",
    "ftp://example.com/a.mp3",
    "not a url",
  ])("refuses %s", async (url) => {
    expect(await relayUrlProblem(url)).toEqual(expect.any(String));
  });

  it.each(["http://127.0.0.1:8222/varz", "http://localhost:3000/internal/playback/next", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "http://192.168.1.5:8000/live"])(
    "refuses the internal address %s",
    async (url) => {
      expect(await relayUrlProblem(url)).toMatch(/private|internal/);
    },
  );

  it("has its own switch: the podcast one does not open relays to the LAN", async () => {
    config.podcastAllowPrivateNetworks = true;
    expect(await relayUrlProblem("http://192.168.1.5:8000/live")).toMatch(/private|internal/);
  });

  it("allows a LAN source when private networks are allowed for relays, but still only http(s)", async () => {
    config.relayAllowPrivateNetworks = true;
    expect(await relayUrlProblem("http://192.168.1.5:8000/live")).toBeNull();
    expect(await relayUrlProblem("file:///etc/passwd")).toEqual(expect.any(String));
  });
});
