import dns from "node:dns";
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
  guardedLookup,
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

describe("safeFetch against DNS rebinding", () => {
  afterEach(() => vi.restoreAllMocks());

  it("checks the addresses the connection itself resolves, not only the earlier lookup", async () => {
    let hits = 0;
    const base = await listen((_req, res) => {
      hits++;
      res.end("internal");
    });
    // The rebinding host: "public" to the pre-check's lookup, loopback (really: localhost) to the connection's.
    vi.spyOn(dns.promises, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
    const url = base.replace("127.0.0.1", "localhost");
    await expect(safeFetch(url, { timeoutMs: 2000 })).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(hits).toBe(0);
  });

  it("guardedLookup refuses a host with any private address and passes it when private networks are allowed", async () => {
    const lookup = (options: object) =>
      new Promise((resolve) => guardedLookup("localhost", options, (err, address) => resolve(err ?? address)));
    expect(await lookup({})).toBeInstanceOf(UnsafeUrlError);
    expect(await lookup({ all: true })).toBeInstanceOf(UnsafeUrlError);
    config.podcastAllowPrivateNetworks = true;
    expect(await lookup({ family: 4 })).toBe("127.0.0.1");
    // The resolver may list the same address more than once (GitHub's runners have two hosts entries for it).
    const all = (await lookup({ all: true, family: 4 })) as { address: string; family: number }[];
    expect(all.length).toBeGreaterThan(0);
    for (const entry of all) expect(entry).toEqual({ address: "127.0.0.1", family: 4 });
  });
});

describe("safeFetch transport", () => {
  it("decodes a gzip body and drops the headers that described the encoded one", async () => {
    config.podcastAllowPrivateNetworks = true;
    const { gzipSync } = await import("node:zlib");
    const packed = gzipSync("<rss>feed</rss>");
    const base = await listen((req, res) => {
      expect(req.headers["accept-encoding"]).toContain("gzip");
      res.writeHead(200, { "Content-Encoding": "gzip", "Content-Length": packed.length, "Content-Type": "text/xml", ETag: '"v1"' });
      res.end(packed);
    });
    const { response } = await safeFetch(`${base}/feed.xml`, { timeoutMs: 2000 });
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("etag")).toBe('"v1"');
    expect(await response.text()).toBe("<rss>feed</rss>");
  });

  it("asks for the plain bytes on a Range request and hands back a 304 without a body", async () => {
    config.podcastAllowPrivateNetworks = true;
    const base = await listen((req, res) => {
      if (req.url === "/304") {
        res.writeHead(304, { ETag: '"v1"' });
        res.end();
        return;
      }
      res.writeHead(206, { "Content-Range": "bytes 2-4/10", "X-Seen-Encoding": String(req.headers["accept-encoding"]) });
      res.end("cde");
    });
    const { response } = await safeFetch(`${base}/ep.mp3`, { timeoutMs: 2000, headers: { Range: "bytes=2-4" } });
    expect(response.status).toBe(206);
    expect(response.headers.get("x-seen-encoding")).toBe("identity");
    expect(await response.text()).toBe("cde");

    const notModified = await safeFetch(`${base}/304`, { timeoutMs: 2000 });
    expect(notModified.response.status).toBe(304);
    expect(notModified.response.body).toBeNull();
  });

  it("turns a response it cannot represent into a rejection, never an uncaught exception", async () => {
    config.podcastAllowPrivateNetworks = true;
    const net = await import("node:net");
    const raw = (reply: string) =>
      new Promise<string>((resolve) => {
        const sockets = new Set<import("node:net").Socket>();
        const server = net.createServer((socket) => {
          sockets.add(socket);
          socket.once("data", () => socket.write(reply));
          socket.on("error", () => undefined);
        });
        // The shared afterEach closes http servers; give this raw one the same method.
        Object.assign(server, { closeAllConnections: () => sockets.forEach((socket) => socket.destroy()) });
        servers.push(server as unknown as http.Server);
        server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`));
      });

    // A reason phrase the Response constructor refuses as statusText.
    const odd = await safeFetch(await raw("HTTP/1.1 200 \x01bad\r\nContent-Length: 2\r\n\r\nok"), { timeoutMs: 2000 });
    expect(odd.response.status).toBe(200);
    expect(await odd.response.text()).toBe("ok");

    // A protocol upgrade instead of a response must settle, not hang.
    await expect(
      safeFetch(await raw("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n"), { timeoutMs: 2000 }),
    ).rejects.toThrow();
  });

  it("refuses IPv6 forms that carry an IPv4 address to a translator or tunnel", () => {
    for (const ip of ["64:ff9b::7f00:1", "64:ff9b:1::7f00:1", "2002:7f00:1::", "2001:0:1::1", "fec0::1", "::ffff:0:7f00:1"]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    expect(isPrivateAddress("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
    expect(isPrivateAddress("2001:4860:4860::8888")).toBe(false);
  });

  it("cancelling the body closes the connection", async () => {
    config.podcastAllowPrivateNetworks = true;
    let closed = false;
    const base = await listen((req, res) => {
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      res.write("x".repeat(1024));
      req.socket.once("close", () => (closed = true));
    });
    const { response } = await safeFetch(`${base}/live`, { timeoutMs: 2000 });
    await response.body!.cancel();
    await vi.waitFor(() => expect(closed).toBe(true));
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
