import { ICECAST_MOUNTS, type IcecastQuality, type NowPlayingDTO } from "@spectado/shared-types";
import { config } from "../../config/env.js";

/**
 * Track titles for Icecast (v0.6.0, README "Track titles in Icecast mode"): the text shown to listeners of the
 * two mounts (ICY metadata, `StreamTitle`) and the call that sets it. ffmpeg cannot change a title mid-stream, so
 * the api tells Icecast over its admin interface: `GET /admin/metadata?mount=/high&mode=updinfo&song=...`.
 *
 * The text only ever comes from what `GET /public/now-playing` already shows listeners (title and artist, or the
 * station name), never from anything the public endpoint withholds. The admin password only goes into the
 * Authorization header: it is never put in a URL, logged, or returned.
 */

/** Icecast is on the same host's network; anything slower than this is as good as down. */
const REQUEST_TIMEOUT_MS = 3000;
/** Longest title sent (characters). ICY metadata blocks are limited to ~4 KB and players show far less. */
export const SONG_TEXT_MAX_LENGTH = 200;

/** Control characters (newlines included) to one space, runs of whitespace collapsed, trimmed, capped in length. */
export function cleanSongText(text: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(flat); // by code point, so a cut never splits a surrogate pair
  return chars.length > SONG_TEXT_MAX_LENGTH ? `${chars.slice(0, SONG_TEXT_MAX_LENGTH - 1).join("").trimEnd()}…` : flat;
}

/**
 * What a mount's title should say for the item on air, mirroring what /public/now-playing shows:
 * - track (songs, podcast episodes, ads, voice tracks): "Artist - Title", or just the title / the artist;
 * - external relay: the relay's name (it is the now-playing title);
 * - jingle, filler, silence, or an item with no usable title: the station name. A jingle's title is an internal
 *   label ("jingle-03"), and the jingle is the station announcing itself.
 * A live presenter does not change now-playing, so the title stays that of the last item.
 */
export function songTextFor(
  nowPlaying: Pick<NowPlayingDTO, "type" | "title" | "artist"> | null,
  stationName: string,
): string {
  const fallback = cleanSongText(stationName);
  if (!nowPlaying) return fallback;
  const title = cleanSongText(nowPlaying.title ?? "");
  const artist = cleanSongText(nowPlaying.artist ?? "");
  let text = "";
  switch (nowPlaying.type) {
    case "track":
      text = title && artist ? `${artist} - ${title}` : title || artist;
      break;
    case "external_relay":
      text = title;
      break;
    default: // jingle, filler, silence
      text = "";
  }
  return cleanSongText(text) || fallback;
}

/** Whether the title a mount reports is the one we want (Icecast stores what it was sent; whitespace-insensitive). */
export function titleMatches(current: string | null, wanted: string): boolean {
  return current !== null && cleanSongText(current) === cleanSongText(wanted);
}

/** The path and query of the metadata call: mount and song percent-encoded (UTF-8), charset declared. */
export function buildMetadataUrl(baseUrl: string, quality: IcecastQuality, song: string): string {
  const query = [
    `mount=${encodeURIComponent(ICECAST_MOUNTS[quality])}`,
    "mode=updinfo",
    "charset=UTF-8",
    `song=${encodeURIComponent(song)}`,
  ].join("&");
  return `${baseUrl}/admin/metadata?${query}`;
}

/** `noSource`: Icecast has no source on that mount (HTTP 404) -- expected while a source reconnects or the encoder is
 * not pushing, so callers do not treat it as a fault worth a warning. */
export type MetadataPushResult = { ok: true } | { ok: false; error: string; noSource?: boolean };

/** "fetch failed" alone says nothing; Node puts the real reason (ECONNREFUSED, ENOTFOUND...) in `cause.code`. */
function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return "unknown error";
  if (err.name === "TimeoutError" || err.name === "AbortError") return `no answer within ${REQUEST_TIMEOUT_MS / 1000} s`;
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? `${err.message} (${code})` : err.message;
}

/**
 * Sets one mount's title. Never throws and never retries: the caller decides when to try again. The error is a
 * short description, never the request (the URL carries the title, the headers the password).
 */
export async function pushIcecastTitle(
  quality: IcecastQuality,
  song: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MetadataPushResult> {
  const { url, adminUser, adminPassword } = config.icecast;
  if (!adminPassword) return { ok: false, error: "Icecast admin password is not configured" };
  try {
    const res = await fetchImpl(buildMetadataUrl(url, quality, song), {
      headers: { Authorization: `Basic ${Buffer.from(`${adminUser}:${adminPassword}`).toString("base64")}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 401) return { ok: false, error: "Icecast rejected the admin password (HTTP 401)" };
    if (res.status === 404) return { ok: false, error: "the mount has no source connected (HTTP 404)", noSource: true };
    if (!res.ok) return { ok: false, error: `Icecast answered HTTP ${res.status}` };
    // Icecast answers 200 with `<return>1</return>` on success.
    if (!/<return>\s*1\s*<\/return>/.test(await res.text())) return { ok: false, error: "Icecast refused the title (is the mount live?)" };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: describeFetchError(err) };
  }
}
