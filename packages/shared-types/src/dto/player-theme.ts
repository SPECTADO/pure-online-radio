import { z } from "zod";

/**
 * The public web player's colours (v0.9.0). Four colours per scheme, everything else (muted text, hairlines, tinted
 * backgrounds, the standalone page's background) is derived from them in the player's CSS with `color-mix()`.
 * Two schemes: `window` for the card (the player page, a popup, an embed in the window layout) and `embed` for the
 * bar.
 *
 * A colour is exactly `#rrggbb`: the value goes into a CSS custom property on other people's websites, so nothing
 * looser (names, `rgb()`, `var()`, `url()`) is accepted, here or in the player (which checks again).
 */
export const PLAYER_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

export const PlayerColorSchema = z.string().regex(PLAYER_COLOR_PATTERN, { message: "a colour is #rrggbb" });

export const PlayerColorsSchema = z.object({
  /** The player's background. */
  surface: PlayerColorSchema,
  /** Main text and icons. */
  text: PlayerColorSchema,
  /** The Play button, the LIVE dot, the equalizer. */
  accent: PlayerColorSchema,
  /** The icon inside the Play button. */
  onAccent: PlayerColorSchema,
});
export type PlayerColorsDTO = z.infer<typeof PlayerColorsSchema>;

export const PlayerThemeSchema = z.object({ window: PlayerColorsSchema, embed: PlayerColorsSchema });
export type PlayerThemeDTO = z.infer<typeof PlayerThemeSchema>;

/** The designed defaults: a light window, a dark embed bar. */
export const DEFAULT_PLAYER_THEME: PlayerThemeDTO = {
  window: { surface: "#ffffff", text: "#111114", accent: "#d94f37", onAccent: "#ffffff" },
  embed: { surface: "#18181b", text: "#ffffff", accent: "#ee6a4b", onAccent: "#ffffff" },
};

/** A stored value as a theme: anything that is not a complete, valid theme reads as the defaults. */
export function parsePlayerTheme(value: unknown): PlayerThemeDTO {
  const parsed = PlayerThemeSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_PLAYER_THEME;
}
