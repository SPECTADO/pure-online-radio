import { describe, expect, it } from "vitest";
import { HELP_PAGES, HELP_SECTIONS, helpPathForRoute } from "./manifest";

describe("helpPathForRoute", () => {
  it.each([
    ["/", "/help/getting-started"],
    ["/library/songs", "/help/songs-library"],
    ["/library/ads", "/help/jingles-ads-voice-tracks"],
    ["/library/voice-tracks/", "/help/jingles-ads-voice-tracks"],
    ["/clock-wheels", "/help/clock-wheels"],
    ["/clock-wheels/abc-123", "/help/clock-wheels"],
    ["/settings/scratch-pad", "/help/station-and-web-player"],
    ["/settings/audit", "/help/users-and-permissions"],
    ["/account/security", "/help/account-security"],
    ["/system-status", "/help/reports-and-status"],
  ])("%s -> %s", (pathname, expected) => {
    expect(helpPathForRoute(pathname)).toBe(expected);
  });

  it("falls back to the help index for routes without a page", () => {
    expect(helpPathForRoute("/clock-wheels/abc/extra")).toBe("/help");
    expect(helpPathForRoute("/no-such-page")).toBe("/help");
    expect(helpPathForRoute("/library")).toBe("/help");
  });
});

describe("HELP_PAGES", () => {
  it("has unique slugs, kept in section order", () => {
    const slugs = HELP_PAGES.map((p) => p.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    const order = HELP_PAGES.map((p) => HELP_SECTIONS.indexOf(p.section));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("maps every route at most once", () => {
    const routes = HELP_PAGES.flatMap((p) => p.routes);
    expect(new Set(routes).size).toBe(routes.length);
  });
});
