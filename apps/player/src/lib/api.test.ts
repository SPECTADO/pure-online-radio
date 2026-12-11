import { afterEach, describe, expect, it, vi } from "vitest";
import { getJson, onStation, safeHref, stationOrigin } from "./api";
import { dictionaryFor } from "./i18n";
import { fetchPublicStream } from "./stream";

afterEach(() => vi.unstubAllGlobals());

describe("stationOrigin", () => {
  it("is the site the player script was loaded from", () => {
    expect(stationOrigin("https://radio.example.com/embed/player.js", null)).toBe("https://radio.example.com");
    expect(stationOrigin("http://localhost:5174/src/main.ts", "")).toBe("http://localhost:5174");
  });

  it("can be overridden by the element, with an http(s) address only", () => {
    expect(stationOrigin("https://cdn.example/x.js", "https://radio.example.com/anything")).toBe("https://radio.example.com");
    expect(stationOrigin("https://radio.example.com/embed/player.js", "javascript:alert(1)")).toBe("https://radio.example.com");
    expect(stationOrigin("https://radio.example.com/embed/player.js", "not a url")).toBe("https://radio.example.com");
  });
});

describe("onStation", () => {
  it("puts a station path on the station and leaves an absolute address alone", () => {
    expect(onStation("https://r.example", "/master.m3u8")).toBe("https://r.example/master.m3u8");
    expect(onStation("https://r.example", "https://other.example/x")).toBe("https://other.example/x");
  });
});

describe("safeHref", () => {
  it("lets through http, https and mailto, and turns a bare address into mailto", () => {
    expect(safeHref(" https://example.com/a ")).toBe("https://example.com/a");
    expect(safeHref("http://example.com")).toBe("http://example.com/");
    expect(safeHref("mailto:studio@example.com")).toBe("mailto:studio@example.com");
    expect(safeHref("studio@example.com")).toBe("mailto:studio@example.com");
  });

  it("drops everything else", () => {
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "example.com", "", "//example.com"]) {
      expect(safeHref(bad)).toBeNull();
    }
  });
});

describe("getJson and fetchPublicStream", () => {
  const answer = (status: number, body: unknown) =>
    vi.fn(async () => ({ ok: status < 400, status, json: async () => body }) as Response);

  it("returns the parsed body and throws on an error status", async () => {
    vi.stubGlobal("fetch", answer(200, { a: 1 }));
    await expect(getJson("https://r.example/api/public/station")).resolves.toEqual({ a: 1 });
    vi.stubGlobal("fetch", answer(503, {}));
    await expect(getJson("https://r.example/api/public/station")).rejects.toThrow("503");
  });

  it("reads the stream answer from the station's api, past the cache when asked", async () => {
    const fetchMock = answer(200, { preferred: null });
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchPublicStream(true, "https://r.example/api")).resolves.toEqual({ preferred: null });
    expect(fetchMock).toHaveBeenCalledWith("https://r.example/api/public/stream", expect.objectContaining({ cache: "no-cache" }));
    vi.stubGlobal("fetch", answer(500, {}));
    await expect(fetchPublicStream(false)).rejects.toThrow("500");
  });
});

describe("dictionaryFor", () => {
  it("falls back to English for a language without a dictionary", () => {
    expect(dictionaryFor("xx")).toBe(dictionaryFor("en"));
  });
});
