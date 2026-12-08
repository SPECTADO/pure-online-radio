import { beforeEach, describe, expect, it, vi } from "vitest";

const cfg = vi.hoisted(() => ({
  icecast: { url: "http://icecast:8000", adminUser: "admin", adminPassword: "pa$$w0rd-secret" as string | undefined },
}));
vi.mock("../../config/env.js", () => ({ config: cfg }));

const { SONG_TEXT_MAX_LENGTH, buildMetadataUrl, cleanSongText, pushIcecastTitle, songTextFor, titleMatches } =
  await import("./icecastMetadata.js");

const OK_BODY = '<?xml version="1.0"?><iceresponse><message>Metadata update successful</message><return>1</return></iceresponse>';
const respond = (body: string, status = 200) => vi.fn(async () => new Response(body, { status }));

beforeEach(() => {
  cfg.icecast.adminPassword = "pa$$w0rd-secret";
});

describe("cleanSongText", () => {
  it("flattens control characters and newlines, collapses spaces and trims", () => {
    expect(cleanSongText("  Artist\r\n-\tTitle \u0000 x  ")).toBe("Artist - Title x");
  });

  it("caps the length by code points without splitting a surrogate pair", () => {
    const long = "😀".repeat(SONG_TEXT_MAX_LENGTH + 50);
    const cut = cleanSongText(long);
    expect(Array.from(cut)).toHaveLength(SONG_TEXT_MAX_LENGTH);
    expect(cut.endsWith("…")).toBe(true);
    expect(cleanSongText("x".repeat(SONG_TEXT_MAX_LENGTH))).toHaveLength(SONG_TEXT_MAX_LENGTH);
  });
});

describe("songTextFor", () => {
  const station = "Spectado Radio";
  const item = (type: "track" | "jingle" | "external_relay" | "filler" | "silence", title: string | null, artist: string | null) => ({
    type,
    title,
    artist,
  });

  it("shows 'Artist - Title' for a song, the title or artist alone when the other is missing", () => {
    expect(songTextFor(item("track", "Žluťoučký kůň", "Kerová"), station)).toBe("Kerová - Žluťoučký kůň");
    expect(songTextFor(item("track", "Title only", null), station)).toBe("Title only");
    expect(songTextFor(item("track", null, "Artist only"), station)).toBe("Artist only");
    expect(songTextFor(item("track", "  ", ""), station)).toBe(station);
  });

  it("shows a podcast episode like any track (now-playing gives it as a track)", () => {
    expect(songTextFor(item("track", "Episode 12", "The Podcast"), station)).toBe("The Podcast - Episode 12");
  });

  it("shows the station name for a jingle, filler and silence, whatever their title", () => {
    expect(songTextFor(item("jingle", "jingle-03", "internal"), station)).toBe(station);
    expect(songTextFor(item("filler", "Filler", null), station)).toBe(station);
    expect(songTextFor(item("silence", null, null), station)).toBe(station);
  });

  it("shows a relay by its name (the now-playing title), without an artist", () => {
    expect(songTextFor(item("external_relay", "Friday Live", "ignored"), station)).toBe("Friday Live");
    expect(songTextFor(item("external_relay", null, null), station)).toBe(station);
  });

  it("falls back to the station name when nothing is cached", () => {
    expect(songTextFor(null, station)).toBe(station);
  });
});

describe("titleMatches", () => {
  it("is false for a missing title and ignores whitespace differences", () => {
    expect(titleMatches(null, "A - B")).toBe(false);
    expect(titleMatches("A  -  B ", "A - B")).toBe(true);
    expect(titleMatches("A - C", "A - B")).toBe(false);
  });
});

describe("buildMetadataUrl", () => {
  it("encodes the mount and a Czech title with quotes and reserved characters as UTF-8", () => {
    const url = buildMetadataUrl("http://icecast:8000", "high", `Kerová & Co - "Kůň" 100% #1 + ?x=y; 'q'`);
    expect(url.startsWith("http://icecast:8000/admin/metadata?mount=%2Fhigh&mode=updinfo&charset=UTF-8&song=")).toBe(true);
    const parsed = new URL(url);
    expect(parsed.searchParams.get("mount")).toBe("/high");
    expect(parsed.searchParams.get("mode")).toBe("updinfo");
    expect(parsed.searchParams.get("charset")).toBe("UTF-8");
    expect(parsed.searchParams.get("song")).toBe(`Kerová & Co - "Kůň" 100% #1 + ?x=y; 'q'`);
    // Nothing that would end the query or start another parameter survives unescaped.
    expect(url.split("song=")[1]).not.toMatch(/[&#?" ]/);
  });

  it("targets /low for the low mount", () => {
    expect(new URL(buildMetadataUrl("http://icecast:8000", "low", "x")).searchParams.get("mount")).toBe("/low");
  });
});

describe("pushIcecastTitle", () => {
  it("sends the title with basic auth in a header and never puts the password in the URL", async () => {
    const fetchImpl = respond(OK_BODY);
    expect(await pushIcecastTitle("high", "Kerová - Kůň", fetchImpl as unknown as typeof fetch)).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).searchParams.get("song")).toBe("Kerová - Kůň");
    expect(url).not.toContain("secret");
    expect(url).not.toContain("@");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from("admin:pa$$w0rd-secret").toString("base64")}`,
    );
  });

  it("does not call Icecast without an admin password", async () => {
    cfg.icecast.adminPassword = undefined;
    const fetchImpl = respond(OK_BODY);
    const result = await pushIcecastTitle("low", "x", fetchImpl as unknown as typeof fetch);
    expect(result.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("swallows a network error and describes it without the request", async () => {
    const err = Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const result = await pushIcecastTitle("low", "secret title", vi.fn(async () => Promise.reject(err)) as unknown as typeof fetch);
    expect(result).toEqual({ ok: false, error: "fetch failed (ECONNREFUSED)" });
  });

  it("swallows a timeout", async () => {
    const result = await pushIcecastTitle(
      "low",
      "x",
      vi.fn(async () => Promise.reject(new DOMException("timed out", "TimeoutError"))) as unknown as typeof fetch,
    );
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toContain("no answer");
  });

  it.each([
    [401, "rejected the admin password"],
    [404, "no source"],
    [500, "HTTP 500"],
  ])("reports HTTP %i as a failure, never as an exception", async (status, text) => {
    const result = await pushIcecastTitle("high", "x", respond("<x/>", status) as unknown as typeof fetch);
    expect(result.ok).toBe(false);
    const error = (result as { error: string }).error;
    expect(error).toContain(text);
    expect(error).not.toContain("secret");
  });

  it("flags a 404 as 'no source' so callers can stay quiet about it", async () => {
    expect(await pushIcecastTitle("high", "x", respond("<x/>", 404) as unknown as typeof fetch)).toMatchObject({ ok: false, noSource: true });
  });

  it("treats a 200 without <return>1</return> as a failure", async () => {
    const result = await pushIcecastTitle("high", "x", respond("<iceresponse><return>0</return></iceresponse>") as unknown as typeof fetch);
    expect(result.ok).toBe(false);
  });
});
