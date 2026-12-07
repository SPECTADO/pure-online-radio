import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

const config = { podcastAllowPrivateNetworks: false };
vi.mock("../config/env.js", () => ({ config }));

const {
  FetchTimeoutError,
  FetchTooLargeError,
  TooManyRedirectsError,
  UnsafeUrlError,
  assertPublicHttpUrl,
  isPrivateAddress,
  readBodyCapped,
  safeFetch,
} = await import("./safeFetch.js");

const servers: http.Server[] = [];
function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
  );
}

afterEach(async () => {
  config.podcastAllowPrivateNetworks = false;
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

describe("assertPublicHttpUrl", () => {
  it.each([
    "http://127.0.0.1/",
    "http://10.1.2.3/",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::]/",
    "http://0.0.0.0/",
    "http://192.168.1.10/",
    "http://172.20.0.5/",
    "http://100.64.0.1/",
  ])("rejects %s", async (url) => {
    await expect(assertPublicHttpUrl(new URL(url))).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("rejects non-http schemes and credentials", async () => {
    await expect(assertPublicHttpUrl(new URL("ftp://example.com/feed.xml"))).rejects.toThrow(/http/);
    await expect(assertPublicHttpUrl(new URL("http://user:pw@93.184.216.34/"))).rejects.toThrow(/credentials/);
  });

  it("accepts a public literal", async () => {
    await expect(assertPublicHttpUrl(new URL("http://93.184.216.34/feed.xml"))).resolves.toBeUndefined();
    await expect(assertPublicHttpUrl(new URL("https://[2606:2800:220:1:248:1893:25c8:1946]/"))).resolves.toBeUndefined();
  });

  it("rejects a hostname that resolves to loopback", async () => {
    await expect(assertPublicHttpUrl(new URL("http://localhost/"))).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("accepts loopback when private networks are allowed", async () => {
    config.podcastAllowPrivateNetworks = true;
    await expect(assertPublicHttpUrl(new URL("http://127.0.0.1/"))).resolves.toBeUndefined();
  });

  it("classifies addresses", () => {
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
    expect(isPrivateAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isPrivateAddress("::ffff:10.0.0.1")).toBe(true);
    expect(isPrivateAddress("not-an-ip")).toBe(true);
  });
});

describe("safeFetch", () => {
  it("follows up to 5 redirects and reports the final URL", async () => {
    config.podcastAllowPrivateNetworks = true;
    const base = await listen((req, res) => {
      const hop = Number(req.url!.slice(1));
      if (hop < 5) {
        res.writeHead(302, { location: `/${hop + 1}` }).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" }).end(`hop ${hop} ua=${req.headers["user-agent"]}`);
    });
    const { response, finalUrl } = await safeFetch(`${base}/0`, { timeoutMs: 2000 });
    expect(finalUrl.pathname).toBe("/5");
    expect(await response.text()).toMatch(/^hop 5 ua=SpectadoRadio\//);
  });

  it("gives up after the 6th redirect", async () => {
    config.podcastAllowPrivateNetworks = true;
    const base = await listen((req, res) => {
      res.writeHead(301, { location: `/${Number(req.url!.slice(1)) + 1}` }).end();
    });
    await expect(safeFetch(`${base}/0`, { timeoutMs: 2000 })).rejects.toBeInstanceOf(TooManyRedirectsError);
  });

  it("re-validates every redirect hop", async () => {
    // The first hop is a public literal we never actually reach: assert the redirect check instead by
    // starting from loopback with private networks allowed, then disallowing mid-flight.
    const base = await listen((_req, res) => {
      config.podcastAllowPrivateNetworks = false;
      res.writeHead(302, { location: "http://10.0.0.1/feed.xml" }).end();
    });
    config.podcastAllowPrivateNetworks = true;
    await expect(safeFetch(`${base}/start`, { timeoutMs: 2000 })).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("refuses a private initial URL without connecting", async () => {
    let hit = false;
    const base = await listen((_req, res) => {
      hit = true;
      res.end("x");
    });
    await expect(safeFetch(base, { timeoutMs: 2000 })).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(hit).toBe(false);
  });

  it("times out waiting for response headers", async () => {
    config.podcastAllowPrivateNetworks = true;
    const base = await listen(() => {
      /* never answers */
    });
    await expect(safeFetch(base, { timeoutMs: 100 })).rejects.toBeInstanceOf(FetchTimeoutError);
  });
});

describe("readBodyCapped", () => {
  it("returns the body under the cap", async () => {
    expect((await readBodyCapped(new Response("hello"), 10)).toString()).toBe("hello");
  });

  it("rejects up front on a large Content-Length", async () => {
    const response = new Response("x", { headers: { "content-length": "100" } });
    await expect(readBodyCapped(response, 10)).rejects.toBeInstanceOf(FetchTooLargeError);
  });

  it("aborts a streamed body as soon as it passes the cap", async () => {
    config.podcastAllowPrivateNetworks = true;
    let closed = false;
    const base = await listen((_req, res) => {
      res.writeHead(200);
      const timer = setInterval(() => res.write(Buffer.alloc(1024)), 1);
      res.on("close", () => {
        closed = true;
        clearInterval(timer);
      });
    });
    const { response } = await safeFetch(base, { timeoutMs: 2000 });
    await expect(readBodyCapped(response, 10 * 1024)).rejects.toBeInstanceOf(FetchTooLargeError);
    await vi.waitFor(() => expect(closed).toBe(true));
  });
});
