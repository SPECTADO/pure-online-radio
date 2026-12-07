/**
 * API-relative URL of a song's cover art for anything listeners see (now-playing in the public player). The
 * library's own `/library/songs/:id/cover-art` route requires a manager login, so the player got a 401 for it;
 * this path is served by the public `/public/songs/:id/cover-art` route (public.routes.ts) instead.
 */
export function publicSongCoverArtUrl(songId: string): string {
  return `/public/songs/${encodeURIComponent(songId)}/cover-art`;
}
