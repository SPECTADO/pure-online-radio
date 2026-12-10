import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../config/env.js", () => ({ config: { musicBrainzUserAgent: "test-agent/1.0" } }));
vi.mock("../../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const {
  MusicBrainzUnavailableError,
  musicBrainzTiming,
  normalizeSearchArtist,
  resetMusicBrainzThrottleForTests,
  searchSongMetadata,
} = await import("./musicBrainzProvider.js");

const RECORDING = {
  id: "rec-1",
  title: "The Scientist",
  "artist-credit": [{ name: "Coldplay" }],
  releases: [{ id: "rel-1", title: "A Rush of Blood to the Head", date: "2002-08-26" }],
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

const busy = () => json({ error: "The MusicBrainz web server is currently busy." }, 503, { "retry-after": "1" });

let fetchMock: ReturnType<typeof vi.fn>;
let sleeps: number[];
const realTiming = { ...musicBrainzTiming };

beforeEach(() => {
  resetMusicBrainzThrottleForTests();
  sleeps = [];
  musicBrainzTiming.sleep = async (ms: number) => {
    sleeps.push(ms);
  };
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  Object.assign(musicBrainzTiming, realTiming);
  vi.unstubAllGlobals();
});

/** Routes MusicBrainz search calls to `search`, Cover Art Archive HEADs to 404. */
function route(search: (url: URL) => Response) {
  fetchMock.mockImplementation(async (input: URL | string) => {
    const url = new URL(String(input));
    if (url.hostname === "coverartarchive.org") return new Response(null, { status: 404 });
    return search(url);
  });
}

const searchCalls = () =>
  fetchMock.mock.calls.map(([u]) => new URL(String(u))).filter((u) => u.hostname === "musicbrainz.org");

describe("normalizeSearchArtist", () => {
  it.each(["Unknown Artist", "unknown", " <Unknown> ", "[unknown artist]", "Various Artists", "Neznámý interpret", "n/a", "", "  "])(
    "drops the placeholder %j",
    (value) => expect(normalizeSearchArtist(value)).toBeUndefined(),
  );

  it("keeps a real artist, trimmed", () => {
    expect(normalizeSearchArtist("  Adele ")).toBe("Adele");
    expect(normalizeSearchArtist(undefined)).toBeUndefined();
  });

  it("keeps an artist that is only brackets around a real name", () => {
    expect(normalizeSearchArtist("(Hed) P.E.")).toBe("(Hed) P.E.");
    expect(normalizeSearchArtist("((( )))")).toBe("((( )))");
  });

  it("stays linear on a long run of closing brackets (user input)", () => {
    const started = performance.now();
    expect(normalizeSearchArtist(">".repeat(100_000) + "x")).toBe(">".repeat(100_000) + "x");
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("searchSongMetadata", () => {
  it("retries a busy 503 and returns the results", async () => {
    let n = 0;
    route(() => (++n < 3 ? busy() : json({ recordings: [RECORDING] })));

    const results = await searchSongMetadata({ title: "The Scientist", artist: "Coldplay" });

    expect(results).toEqual([
      {
        source: "musicbrainz",
        externalId: "rec-1",
        title: "The Scientist",
        artist: "Coldplay",
        album: "A Rush of Blood to the Head",
        year: 2002,
        coverArtUrl: null,
      },
    ]);
    expect(searchCalls()).toHaveLength(3);
    expect(sleeps.filter((ms) => ms === 1_000)).toHaveLength(2); // Retry-After: 1
  });

  it("throws MusicBrainzUnavailableError when MusicBrainz stays busy", async () => {
    route(() => busy());
    await expect(searchSongMetadata({ title: "The Scientist" })).rejects.toBeInstanceOf(MusicBrainzUnavailableError);
    expect(searchCalls()).toHaveLength(5);
  });

  it("does not retry a 400", async () => {
    route(() => json({ error: "bad query" }, 400));
    await expect(searchSongMetadata({ title: "x" })).rejects.not.toBeInstanceOf(MusicBrainzUnavailableError);
    expect(searchCalls()).toHaveLength(1);
  });

  it("leaves a placeholder artist out of the query", async () => {
    route(() => json({ recordings: [RECORDING] }));
    await searchSongMetadata({ title: "The Scientist", artist: "Unknown Artist" });
    expect(searchCalls().map((u) => u.searchParams.get("query"))).toEqual(['recording:"The Scientist"']);
  });

  it("falls back to a title-only search when the artist finds nothing", async () => {
    route((url) =>
      json({ recordings: url.searchParams.get("query")!.includes("artist:") ? [] : [RECORDING] }),
    );
    const results = await searchSongMetadata({ title: "The Scientist", artist: "Coldpaly" });
    expect(results).toHaveLength(1);
    expect(searchCalls().map((u) => u.searchParams.get("query"))).toEqual([
      'recording:"The Scientist" AND artist:"Coldpaly"',
      'recording:"The Scientist"',
    ]);
  });

  it("spaces consecutive MusicBrainz requests at least ~1 s apart", async () => {
    let now = 10_000;
    musicBrainzTiming.now = () => now;
    musicBrainzTiming.sleep = async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    };
    route(() => json({ recordings: [] }));

    await searchSongMetadata({ title: "a" });
    await searchSongMetadata({ title: "b" });

    expect(sleeps).toEqual([1_100]);
  });
});
