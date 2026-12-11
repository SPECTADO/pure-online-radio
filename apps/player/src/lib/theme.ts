import type { PlayerColorsDTO, PlayerThemeDTO } from "@spectado/shared-types";

/** shared-types' PLAYER_COLOR_PATTERN and DEFAULT_PLAYER_THEME, repeated (see the note in stream.ts). */
const COLOR = /^#[0-9a-f]{6}$/i;

export const DEFAULT_THEME: PlayerThemeDTO = {
  window: { surface: "#ffffff", text: "#111114", accent: "#d94f37", onAccent: "#ffffff" },
  embed: { surface: "#18181b", text: "#ffffff", accent: "#ee6a4b", onAccent: "#ffffff" },
};

const KEYS = ["surface", "text", "accent", "onAccent"] as const;

/**
 * One scheme of the station's theme, checked again: every colour must be exactly #rrggbb before it is written into
 * a style (the player runs on other websites and must not carry anything but colours there). A colour that is
 * missing or malformed falls back to the default of that scheme.
 */
export function themeColors(theme: unknown, scheme: keyof PlayerThemeDTO): PlayerColorsDTO {
  const defaults = DEFAULT_THEME[scheme];
  const stored =
    typeof theme === "object" && theme !== null ? (theme as Record<string, unknown>)[scheme] : undefined;
  const source = typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
  const out = { ...defaults };
  for (const key of KEYS) {
    const value = source[key];
    if (typeof value === "string" && COLOR.test(value)) out[key] = value;
  }
  return out;
}

/** The four colours as the custom properties the stylesheet builds everything else from. */
export function themeStyle(colors: PlayerColorsDTO): string {
  return `--sp-s:${colors.surface};--sp-t:${colors.text};--sp-a:${colors.accent};--sp-oa:${colors.onAccent}`;
}
