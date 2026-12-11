import { describe, expect, it } from "vitest";
import { onStation, safeHref, stationOrigin } from "./api";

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
