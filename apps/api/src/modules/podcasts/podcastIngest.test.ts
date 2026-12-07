import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParsedEpisode } from "./feedParser.js";

const config = { podcastAllowPrivateNetworks: true };
vi.mock("../../config/env.js", () => ({ config }));
vi.mock("@spectado/database", () => ({ prisma: {} }));
vi.mock("../../lib/storage.js", () => ({
  deleteObject: vi.fn(),
  extensionFor: vi.fn(),
  podcastImageKey: vi.fn(),
  uploadObject: vi.fn(),
}));
vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const { FeedFetchError, decodeFeedBody, fetchFeed, prepareEpisodes } = await import("./podcastIngest.js");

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

const episode = (guid: string, publishedAt: Date | null): ParsedEpisode => ({
  guid,
  title: guid,
  description: null,
  publishedAt,
  enclosureUrl: `https://cdn.example.com/${guid}.mp3`,
  mimeType: "audio/mpeg",
  enclosureLength: null,
  durationMs: 60_000,
  durationEstimated: false,
});

describe("prepareEpisodes", () => {
  const now = new Date("2026-12-07T12:00:00Z");

  it("sorts newest first regardless of feed order", () => {
    const out = prepareEpisodes(
      [episode("old", new Date("2026-01-01")), episode("new", new Date("2026-12-01")), episode("mid", new Date("2026-06-01"))],
      new Map(),
      now,
    );
    expect(out.map((e) => e.guid)).toEqual(["new", "mid", "old"]);
  });

  it("keeps a stored publishedAt for a known guid without pubDate", () => {
    const stored = new Date("2025-05-05T00:00:00Z");
    const out = prepareEpisodes([episode("known", null)], new Map([["known", stored]]), now);
    expect(out[0]!.publishedAt).toEqual(stored);
  });

  it("dates new undated episodes by feed order, newest first", () => {
    const out = prepareEpisodes([episode("a", null), episode("b", null), episode("dated", new Date("2026-01-01"))], new Map(), now);
    expect(out.map((e) => e.guid)).toEqual(["a", "b", "dated"]);
    expect(out[0]!.publishedAt.getTime()).toBe(now.getTime());
    expect(out[1]!.publishedAt.getTime()).toBe(now.getTime() - 1);
  });

  it("nudges episodes with the same publishedAt 1 ms apart in feed order (feed-first = newest)", () => {
    const sameDay = new Date("2026-12-01T00:00:00Z");
    const feed = [episode("evening", sameDay), episode("morning", sameDay), episode("yesterday", new Date("2026-11-30T00:00:00Z"))];
    const out = prepareEpisodes(feed, new Map(), now);
    expect(out.map((e) => e.guid)).toEqual(["evening", "morning", "yesterday"]);
    expect(out[0]!.publishedAt.getTime()).toBe(sameDay.getTime());
    expect(out[1]!.publishedAt.getTime()).toBe(sameDay.getTime() - 1);
    // Deterministic: a refresh of the unchanged feed derives the same dates (no update churn).
    expect(prepareEpisodes(feed, new Map(), now).map((e) => e.publishedAt.getTime())).toEqual(
      out.map((e) => e.publishedAt.getTime()),
    );
  });

  it("keeps only the newest 1000", () => {
    const many = Array.from({ length: 1005 }, (_, i) => episode(`e${i}`, new Date(Date.UTC(2020, 0, 1) + i * 60_000)));
    const out = prepareEpisodes(many, new Map(), now);
    expect(out).toHaveLength(1000);
    expect(out[0]!.guid).toBe("e1004");
    expect(out.at(-1)!.guid).toBe("e5");
  });
});

describe("decodeFeedBody", () => {
  it("defaults to UTF-8", () => {
    expect(decodeFeedBody(Buffer.from("<rss>Příliš</rss>", "utf8"), "application/rss+xml")).toBe("<rss>Příliš</rss>");
  });

  it("honours a windows-1250 XML declaration", () => {
    // "š" is 0x9A in windows-1250
    const body = Buffer.concat([Buffer.from('<?xml version="1.0" encoding="windows-1250"?><rss>'), Buffer.from([0x9a]), Buffer.from("</rss>")]);
    expect(decodeFeedBody(body, "text/xml")).toContain("<rss>š</rss>");
  });

  it("honours a Content-Type charset", () => {
    expect(decodeFeedBody(Buffer.from([0xe9]), "text/xml; charset=ISO-8859-1")).toBe("é");
  });
});

describe("fetchFeed", () => {
  const xml = readFileSync(new URL("./__fixtures__/itunes-standard.xml", import.meta.url), "utf8");

  it("fetches and parses, returning the cache validators", async () => {
    const base = await listen((req, res) => {
      if (req.headers["if-none-match"] === '"v1"') {
        res.writeHead(304).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/rss+xml", etag: '"v1"' }).end(xml);
    });
    const first = await fetchFeed(`${base}/feed.xml`);
    expect(first.notModified).toBe(false);
    if (!first.notModified) {
      expect(first.feed.episodes).toHaveLength(3);
      expect(first.etag).toBe('"v1"');
    }
    expect(await fetchFeed(`${base}/feed.xml`, { etag: '"v1"', lastModified: null })).toEqual({ notModified: true });
  });

  it("maps failures to user-facing FeedFetchErrors", async () => {
    const base = await listen((req, res) => {
      if (req.url === "/404") res.writeHead(404).end();
      else res.writeHead(200, { "content-type": "text/html" }).end("<html><body>not a feed</body></html>");
    });
    await expect(fetchFeed(`${base}/404`)).rejects.toThrow(new FeedFetchError("feed returned HTTP 404"));
    await expect(fetchFeed(`${base}/html`)).rejects.toThrow(new FeedFetchError("not an RSS 2.0 feed"));

    config.podcastAllowPrivateNetworks = false;
    await expect(fetchFeed(`${base}/feed.xml`)).rejects.toThrow(
      new FeedFetchError("feed URL points to a private/internal address"),
    );
  });
});
