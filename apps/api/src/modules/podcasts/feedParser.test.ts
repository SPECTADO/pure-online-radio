import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FeedParseError,
  estimateDurationMs,
  htmlToPlainText,
  parseItunesDuration,
  parsePodcastFeed,
} from "./feedParser.js";

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

describe("parsePodcastFeed", () => {
  it("parses channel fields and episodes in feed order (itunes-standard)", () => {
    const feed = parsePodcastFeed(fixture("itunes-standard.xml"));
    expect(feed.title).toBe("Planet Money");
    expect(feed.description).toBe("The economy, explained & made fun.");
    expect(feed.author).toBe("NPR");
    expect(feed.siteUrl).toBe("https://www.npr.org/podcasts/510289/planet-money");
    // itunes:image wins over <image><url>
    expect(feed.imageUrl).toBe("https://media.npr.org/images/podcasts/planet-money.jpg");

    expect(feed.episodes.map((e) => e.guid)).toEqual(["ep-3", "ep-2", "ep-1"]);
    const [three, two, one] = feed.episodes;
    expect(three).toMatchObject({
      title: "Episode three",
      description: "Third <episode> — link",
      enclosureUrl: "https://play.podtrac.com/npr-510289/ep3.mp3?d=1218",
      mimeType: "audio/mpeg",
      enclosureLength: 19_499_116,
      durationMs: 1_218_000,
      durationEstimated: false,
    });
    expect(three!.publishedAt?.toISOString()).toBe("2026-12-05T02:00:00.000Z");
    expect(two).toMatchObject({ mimeType: "audio/x-m4a", durationMs: 1_530_000, description: "Second episode" });
    // itunes:title / itunes:summary fallbacks, H:MM:SS duration
    expect(one).toMatchObject({
      title: "Episode one",
      description: "First episode summary",
      durationMs: 3_723_000,
      enclosureLength: null,
    });
  });

  it("falls back to the normalized enclosure URL when there is no guid", () => {
    const feed = parsePodcastFeed(fixture("no-guid.xml"));
    expect(feed.episodes).toHaveLength(1);
    expect(feed.episodes[0]!.guid).toBe("https://cdn.example.com/audio/ep%201.mp3");
    expect(feed.episodes[0]!.enclosureUrl).toBe("https://cdn.example.com/audio/ep%201.mp3");
    // length="0" is not a length
    expect(feed.episodes[0]!.enclosureLength).toBeNull();
  });

  it("ignores a per-request query token in the enclosure URL when there is no guid", () => {
    const item = (sig: string, title = "Ep 1") =>
      `<rss><channel><title>T</title><item><title>${title}</title><pubDate>Mon, 30 Nov 2026 06:00:00 GMT</pubDate>
       <enclosure url="https://cdn.example.com/ep1.mp3?sig=${sig}" type="audio/mpeg"/></item></channel></rss>`;
    const a = parsePodcastFeed(item("aaa")).episodes[0]!.guid;
    expect(parsePodcastFeed(item("bbb")).episodes[0]!.guid).toBe(a);
    expect(a).toMatch(/^noguid:[0-9a-f]{64}$/);
    // ...but still tells apart different episodes behind the same path (`download?id=`).
    expect(parsePodcastFeed(item("aaa", "Ep 2")).episodes[0]!.guid).not.toBe(a);
  });

  it("hashes a guid longer than 1000 chars", () => {
    const longGuid = "x".repeat(1001);
    const xml = `<rss><channel><title>T</title><item><guid>${longGuid}</guid>
      <enclosure url="https://cdn.example.com/a.mp3" type="audio/mpeg"/></item></channel></rss>`;
    expect(parsePodcastFeed(xml).episodes[0]!.guid).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps the first of duplicate guids", () => {
    const feed = parsePodcastFeed(fixture("duplicate-guid.xml"));
    expect(feed.episodes).toHaveLength(1);
    expect(feed.episodes[0]!.title).toBe("First copy");
  });

  it("returns publishedAt null for a missing or invalid pubDate", () => {
    const feed = parsePodcastFeed(fixture("missing-pubdate.xml"));
    expect(feed.episodes.map((e) => e.publishedAt)).toEqual([null, null]);
  });

  it("ignores non-audio enclosures and picks the first audio one", () => {
    const feed = parsePodcastFeed(fixture("video-and-audio.xml"));
    expect(feed.episodes.map((e) => [e.guid, e.enclosureUrl, e.mimeType])).toEqual([
      ["both", "https://cdn.example.com/both.mp3", "audio/mpeg"],
      ["untyped", "https://cdn.example.com/untyped.opus", "audio/mpeg"],
    ]);
  });

  it("estimates durations without itunes:duration", () => {
    const feed = parsePodcastFeed(fixture("no-duration.xml"));
    expect(feed.episodes[0]).toMatchObject({ durationMs: 1_218_695, durationEstimated: true });
    expect(feed.episodes[1]).toMatchObject({ durationMs: 1_800_000, durationEstimated: true });
  });

  it("refuses feeds that declare entities", () => {
    expect(() => parsePodcastFeed(fixture("entity.xml"))).toThrow(FeedParseError);
    expect(() => parsePodcastFeed(fixture("entity.xml"))).toThrow(/entities/);
  });

  it("rejects Atom and non-feed documents", () => {
    expect(() => parsePodcastFeed(fixture("atom.xml"))).toThrow("not an RSS 2.0 feed");
    expect(() => parsePodcastFeed("<html><body>hello</body></html>")).toThrow("not an RSS 2.0 feed");
  });

  it("requires a channel title", () => {
    expect(() => parsePodcastFeed("<rss><channel><description>x</description></channel></rss>")).toThrow(
      "feed has no title",
    );
  });

  it("is not an error to have zero playable items", () => {
    expect(parsePodcastFeed("<rss><channel><title>Empty</title></channel></rss>").episodes).toEqual([]);
  });
});

describe("parseItunesDuration", () => {
  it.each([
    ["3600", 3_600_000],
    [3600, 3_600_000],
    [" 90 ", 90_000],
    ["3600.5", 3_600_500],
    ["1:02:03", 3_723_000],
    ["01:02:03", 3_723_000],
    ["02:03", 123_000],
    ["2:03", 123_000],
    ["75:30", 4_530_000],
    ["01:02:03.500", 3_723_500],
    ["PT1H2M3S", 3_723_000],
    ["PT45M", 2_700_000],
  ])("%j -> %d ms", (input, expected) => {
    expect(parseItunesDuration(input)).toBe(expected);
  });

  it.each(["", "abc", "0", "-5", "1:2:3:4", "1:60", "1:60:00", "PT", "49:00:00", 172_801, undefined, null])(
    "%j -> null",
    (input) => {
      expect(parseItunesDuration(input)).toBeNull();
    },
  );

  it("reads the text of an element object", () => {
    expect(parseItunesDuration({ "#text": "1:00" })).toBe(60_000);
  });
});

describe("estimateDurationMs", () => {
  it("derives from bytes at 128 kbps, clamped to 1 min .. 6 h", () => {
    expect(estimateDurationMs(19_499_116)).toEqual({ durationMs: 1_218_695, durationEstimated: true });
    expect(estimateDurationMs(1000)).toEqual({ durationMs: 60_000, durationEstimated: true });
    expect(estimateDurationMs(2_000_000_000)).toEqual({ durationMs: 21_600_000, durationEstimated: true });
  });

  it("falls back to 30 min without a length", () => {
    expect(estimateDurationMs(null)).toEqual({ durationMs: 1_800_000, durationEstimated: true });
  });
});

describe("htmlToPlainText", () => {
  it("strips tags, decodes entities once and collapses whitespace", () => {
    expect(htmlToPlainText("<p>Tom &amp; Jerry&nbsp;&lt;3</p>\n\n<br/>&#39;quoted&#x27; &quot;x&quot; &amp;lt;", 100)).toBe(
      "Tom & Jerry <3 'quoted' \"x\" &lt;",
    );
  });

  it("caps the length", () => {
    expect(htmlToPlainText("abcdef", 3)).toBe("abc");
  });

  it("keeps unknown entities verbatim", () => {
    expect(htmlToPlainText("a &bogus; b", 100)).toBe("a &bogus; b");
  });

  it("stays linear on a huge run of unclosed '<' (no event-loop freeze)", () => {
    // `<[^>]*>` took seconds on 80k of these (quadratic backtracking); 2 MB must be near-instant now.
    const hostile = "<".repeat(2_000_000);
    const startedAt = performance.now();
    expect(htmlToPlainText(hostile, 2000)).toBe("<".repeat(2000));
    expect(htmlToPlainText(`x${"<a".repeat(200_000)}`, 100_000_000).startsWith("x<a<a")).toBe(true);
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });

  it("still strips tags whose text contains a stray '<'", () => {
    expect(htmlToPlainText("a < b <b>bold</b>", 100)).toBe("a < b bold");
  });
});
