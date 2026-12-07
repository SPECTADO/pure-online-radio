/** localStorage key of the listener's last volume (0..1). */
export const VOLUME_STORAGE_KEY = "spectado-player-volume";

/**
 * The volume to start with, from the raw localStorage value. A first visit has no stored value (`null`), which must
 * mean full volume: `Number(null)` is 0, so checking the parsed number alone started every new listener muted.
 */
export function parseStoredVolume(raw: string | null): number {
  if (raw === null || raw.trim() === "") return 1;
  const stored = Number(raw);
  return Number.isFinite(stored) && stored >= 0 && stored <= 1 ? stored : 1;
}
