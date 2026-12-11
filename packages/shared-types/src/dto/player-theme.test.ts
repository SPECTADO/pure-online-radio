import { describe, expect, it } from "vitest";
import { DEFAULT_PLAYER_THEME, parsePlayerTheme, PlayerThemeSchema } from "./player-theme.js";
import { UpdateStationSettingsRequestSchema } from "./station.js";

describe("PlayerThemeSchema", () => {
  it("accepts #rrggbb in both schemes, in either case", () => {
    expect(PlayerThemeSchema.safeParse(DEFAULT_PLAYER_THEME).success).toBe(true);
    const upper = { ...DEFAULT_PLAYER_THEME, embed: { ...DEFAULT_PLAYER_THEME.embed, accent: "#EE6A4B" } };
    expect(PlayerThemeSchema.safeParse(upper).success).toBe(true);
  });

  it("refuses anything that could carry CSS", () => {
    for (const bad of ["red", "#fff", "#12345g", "#ffffff;background:url(//x)", "var(--x)", "rgb(0,0,0)", "", " #ffffff"]) {
      const theme = { ...DEFAULT_PLAYER_THEME, window: { ...DEFAULT_PLAYER_THEME.window, surface: bad } };
      expect(PlayerThemeSchema.safeParse(theme).success, bad).toBe(false);
    }
    expect(PlayerThemeSchema.safeParse({ window: DEFAULT_PLAYER_THEME.window }).success).toBe(false);
  });
});

describe("parsePlayerTheme", () => {
  it("returns the stored theme, or the defaults for a missing or broken one", () => {
    const stored = { ...DEFAULT_PLAYER_THEME, window: { ...DEFAULT_PLAYER_THEME.window, accent: "#00aa00" } };
    expect(parsePlayerTheme(stored)).toEqual(stored);
    for (const broken of [null, undefined, "x", {}, { window: { surface: "red" } }]) {
      expect(parsePlayerTheme(broken)).toEqual(DEFAULT_PLAYER_THEME);
    }
  });
});

describe("UpdateStationSettingsRequestSchema.playerTheme", () => {
  it("is optional and validated when present", () => {
    const base = { name: "Radio", links: [] };
    expect(UpdateStationSettingsRequestSchema.safeParse(base).success).toBe(true);
    expect(UpdateStationSettingsRequestSchema.safeParse({ ...base, playerTheme: DEFAULT_PLAYER_THEME }).success).toBe(true);
    const bad = { ...DEFAULT_PLAYER_THEME, embed: { ...DEFAULT_PLAYER_THEME.embed, text: "white" } };
    expect(UpdateStationSettingsRequestSchema.safeParse({ ...base, playerTheme: bad }).success).toBe(false);
  });
});
