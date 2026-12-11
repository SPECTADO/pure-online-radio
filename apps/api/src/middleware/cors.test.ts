import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import helmet from "helmet";
import { corsMiddleware, crossSiteWriteGuard, parseAllowedOrigins, publicResourcePolicy } from "./cors.js";

const servers: http.Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
});

async function start(allowed: string[]): Promise<string> {
  const app = express();
  app.use(helmet());
  app.use(publicResourcePolicy());
  app.use(corsMiddleware(allowed));
  app.use(crossSiteWriteGuard(allowed));
  app.post("/live-mic/sessions", (_req, res) => void res.json({ ok: true }));
  app.get("/public/stream", (_req, res) => void res.json({ ok: true }));
  app.get("/library/songs", (_req, res) => void res.json({ ok: true }));
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("corsMiddleware", () => {
  it("gives a foreign origin nothing on the manager api, also on a preflight", async () => {
    const base = await start([]);
    const res = await fetch(`${base}/library/songs`, { headers: { Origin: "http://evil.example" } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();

    const preflight = await fetch(`${base}/library/songs`, {
      method: "OPTIONS",
      headers: { Origin: "http://evil.example", "Access-Control-Request-Method": "POST" },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("opens the public routes to any origin, without credentials", async () => {
    const base = await start([]);
    const res = await fetch(`${base}/public/stream`, { headers: { Origin: "http://evil.example" } });
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("lets other sites embed what /public serves, and nothing else", async () => {
    const base = await start([]);
    expect((await fetch(`${base}/public/stream`)).headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect((await fetch(`${base}/library/songs`)).headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("allows a listed origin with credentials, exactly", async () => {
    const base = await start(["https://tools.example.com"]);
    const ok = await fetch(`${base}/library/songs`, { headers: { Origin: "https://tools.example.com" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://tools.example.com");
    expect(ok.headers.get("access-control-allow-credentials")).toBe("true");
    for (const origin of ["https://tools.example.com.evil.example", "http://tools.example.com", "https://tools.example.com:8443"]) {
      const res = await fetch(`${base}/library/songs`, { headers: { Origin: origin } });
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
  });
});

describe("crossSiteWriteGuard", () => {
  const post = (base: string, headers: Record<string, string>) => fetch(`${base}/live-mic/sessions`, { method: "POST", headers });

  it("refuses a write a browser labels same-site or cross-site", async () => {
    const base = await start([]);
    expect((await post(base, { "Sec-Fetch-Site": "same-site", Origin: "https://blog.example.com" })).status).toBe(403);
    expect((await post(base, { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" })).status).toBe(403);
    expect((await post(base, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  });

  it("lets through the panel's own writes, non-browser clients and reads", async () => {
    const base = await start([]);
    expect((await post(base, { "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
    expect((await post(base, { "Sec-Fetch-Site": "none" })).status).toBe(200);
    expect((await post(base, {})).status).toBe(200);
    const read = await fetch(`${base}/library/songs`, { headers: { "Sec-Fetch-Site": "cross-site" } });
    expect(read.status).toBe(200);
  });

  it("lets through a listed origin", async () => {
    const base = await start(["https://tools.example.com"]);
    expect((await post(base, { "Sec-Fetch-Site": "same-site", Origin: "https://tools.example.com" })).status).toBe(200);
    expect((await post(base, { "Sec-Fetch-Site": "same-site", Origin: "https://other.example.com" })).status).toBe(403);
  });
});

describe("parseAllowedOrigins", () => {
  it("parses a comma-separated list of bare origins", () => {
    expect(parseAllowedOrigins(undefined)).toEqual([]);
    expect(parseAllowedOrigins(" ")).toEqual([]);
    expect(parseAllowedOrigins("https://a.example, http://b.example:8080/")).toEqual(["https://a.example", "http://b.example:8080"]);
  });

  it("refuses wildcards, paths and non-URLs", () => {
    expect(() => parseAllowedOrigins("*")).toThrow();
    expect(() => parseAllowedOrigins("https://a.example/app")).toThrow(/bare origin/);
    expect(() => parseAllowedOrigins("a.example")).toThrow();
  });
});
