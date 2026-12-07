import { describe, expect, it } from "vitest";
import { AirplayQuerySchema } from "./reports.js";

describe("AirplayQuerySchema", () => {
  it("defaults: songs only, plays view", () => {
    expect(AirplayQuerySchema.parse({ month: "2026-12" })).toEqual({ month: "2026-12", kinds: ["SONG"], view: "plays" });
  });

  it("kinds as a comma list or repeated, case-insensitive, de-duplicated", () => {
    expect(AirplayQuerySchema.parse({ month: "2026-12", kinds: "song,JINGLE,SONG" }).kinds).toEqual(["SONG", "JINGLE"]);
    expect(AirplayQuerySchema.parse({ month: "2026-12", kinds: ["AD", "LIVE_MIC"] }).kinds).toEqual(["AD", "LIVE_MIC"]);
  });

  it("rejects unknown kinds, bad months and views", () => {
    expect(AirplayQuerySchema.safeParse({ month: "2026-12", kinds: "SONG,NOPE" }).success).toBe(false);
    expect(AirplayQuerySchema.safeParse({ month: "2026-13" }).success).toBe(false);
    expect(AirplayQuerySchema.safeParse({ month: "2026-1" }).success).toBe(false);
    expect(AirplayQuerySchema.safeParse({ month: "2026-12", view: "all" }).success).toBe(false);
  });
});
