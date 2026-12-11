import { describe, expect, it } from "vitest";
import { DEFAULT_PLAYER_THEME } from "@spectado/shared-types";
import { DEFAULT_THEME, themeColors, themeStyle } from "./theme";

describe("themeColors", () => {
  it("keeps the player's copy of the defaults equal to the shared ones", () => {
    expect(DEFAULT_THEME).toEqual(DEFAULT_PLAYER_THEME);
  });

  it("uses the station's colours of the asked scheme", () => {
    const theme = { ...DEFAULT_THEME, embed: { surface: "#000000", text: "#FFFFFF", accent: "#00ff00", onAccent: "#101010" } };
    expect(themeColors(theme, "embed")).toEqual(theme.embed);
    expect(themeColors(theme, "window")).toEqual(DEFAULT_THEME.window);
  });

  it("falls back per colour on anything that is not #rrggbb", () => {
    const hostile = { window: { surface: "red;background:url(//evil)", text: "#12345", accent: "var(--x)", onAccent: "#abcdef" } };
    expect(themeColors(hostile, "window")).toEqual({ ...DEFAULT_THEME.window, onAccent: "#abcdef" });
    for (const junk of [null, undefined, "x", 5, [], { window: null }]) {
      expect(themeColors(junk, "window")).toEqual(DEFAULT_THEME.window);
    }
  });

  it("writes only the four custom properties", () => {
    expect(themeStyle(DEFAULT_THEME.window)).toBe("--sp-s:#ffffff;--sp-t:#111114;--sp-a:#d94f37;--sp-oa:#ffffff");
  });
});
