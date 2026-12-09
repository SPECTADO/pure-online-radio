import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";

const config = { podcastAllowPrivateNetworks: true, encoderCallbackToken: "test-token", internalApiUrl: "http://api:3000" };
vi.mock("../../config/env.js", () => ({ config }));
vi.mock("../../lib/storage.js", () => ({}));
vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const { proxyEpisodeAudio, signedEpisodeStreamUrl, verifyEpisodeStreamSignature } = await import("./enclosureProxy.js");

const servers: http.Server[] = [];
function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
  );
}

afterEach(async () => {
  config.podcastAllowPrivateNetworks = true;
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

/** An express app proxying `enclosureUrl` in encoder mode at /stream. */
async function proxyFor(enclosureUrl: string): Promise<string> {
  const app = express();
  app.get("/stream", (req, res) => void proxyEpisodeAudio({ id: "ep1", enclosureUrl, mimeType: "audio/mpeg" }, req, res, "encoder"));
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/stream`;
}

describe("signed episode stream URL", () => {
  it("round-trips and rejects tampering / expiry", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const url = new URL(signedEpisodeStreamUrl("ep1", new Date(now.getTime() + 60_000)));
    expect(url.origin + url.pathname).toBe("http://api:3000/internal/podcast-episodes/ep1/stream");
    const exp = url.searchParams.get("exp")!;
    const sig = url.searchParams.get("sig")!;
    expect(verifyEpisodeStreamSignature("ep1", exp, sig, now)).toBe(true);
    expect(verifyEpisodeStreamSignature("ep2", exp, sig, now)).toBe(false);
    expect(verifyEpisodeStreamSignature("ep1", String(Number(exp) + 1), sig, now)).toBe(false);
    expect(verifyEpisodeStreamSignature("ep1", exp, sig, new Date(now.getTime() + 120_000))).toBe(false);
    expect(verifyEpisodeStreamSignature("ep1", undefined, sig, now)).toBe(false);
  });
});

describe("proxyEpisodeAudio (encoder mode)", () => {
  it("streams the enclosure and mirrors the publisher's range support", async () => {
    const publisher = await listen((req, res) => {
      res.writeHead(206, { "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes", "Content-Range": "bytes 2-4/10" });
      res.end(req.headers.range === "bytes=2-4" ? "abc" : "wrong");
    });
    const res = await fetch(await proxyFor(`${publisher}/ep.mp3`), { headers: { Range: "bytes=2-4" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(await res.text()).toBe("abc");
  });

  it("never passes on a publisher Content-Type a browser would render or run", async () => {
    for (const [claimed, served] of [
      ["text/html; charset=utf-8", "audio/mpeg"], // falls back to the episode's own type
      ["text/javascript", "audio/mpeg"],
      ["image/svg+xml", "audio/mpeg"],
      ["audio/x-m4a", "audio/x-m4a"],
    ] as const) {
      const publisher = await listen((_req, res) => {
        res.writeHead(200, { "Content-Type": claimed });
        res.end("<script>alert(1)</script>");
      });
      const res = await fetch(await proxyFor(`${publisher}/ep.mp3`));
      expect(res.headers.get("content-type")).toBe(served);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      await res.arrayBuffer();
    }
  });

  it("does not advertise ranges the publisher doesn't support", async () => {
    const publisher = await listen((_req, res) => {
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      res.end("data");
    });
    const res = await fetch(await proxyFor(`${publisher}/ep.mp3`));
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBeNull();
  });

  it("refuses a live stream (icy-* headers) and a playlist", async () => {
    const live = await listen((_req, res) => {
      res.writeHead(200, { "Content-Type": "audio/mpeg", "icy-name": "Some Radio" });
      res.write("x");
    });
    expect((await fetch(await proxyFor(`${live}/live`))).status).toBe(502);

    const playlist = await listen((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl" });
      res.end("#EXTM3U\nhttp://nats:8222/connz\n");
    });
    expect((await fetch(await proxyFor(`${playlist}/ep.m3u8`))).status).toBe(502);
  });

  it("refuses an enclosure on a private network", async () => {
    config.podcastAllowPrivateNetworks = false;
    const res = await fetch(await proxyFor("http://127.0.0.1:1/ep.mp3"));
    expect(res.status).toBe(502);
  });
});
