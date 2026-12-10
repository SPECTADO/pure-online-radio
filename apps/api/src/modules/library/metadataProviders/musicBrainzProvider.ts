import type { MetadataSearchQueryDTO, MetadataSearchResultDTO } from "@spectado/shared-types";
import { config } from "../../../config/env.js";
import { logger } from "../../../logger.js";

/**
 * Song metadata auto-import, backed by MusicBrainz + the Cover Art Archive.
 * Picked over Spotify/Discogs/Last.fm: fully open data, no API key or app
 * registration, no request-quota approval process -- the only requirement is
 * a descriptive User-Agent header (MUSICBRAINZ_USER_AGENT), which is exactly
 * what self-hosting operators can set themselves without going through a
 * vendor developer portal.
 *
 * This only covers search-by-text (title/artist -> candidate matches). True
 * "auto-import" via audio fingerprinting would use AcoustID, which requires
 * generating a fingerprint with the Chromaprint `fpcalc` binary before ever
 * calling an HTTP API -- that's a real background-job/native-binary feature,
 * intentionally left as a future enhancement rather than built here.
 */

const MUSICBRAINZ_BASE_URL = "https://musicbrainz.org/ws/2";
const COVER_ART_BASE_URL = "https://coverartarchive.org";
const MAX_RESULTS = 8;

interface MusicBrainzRecording {
  id: string;
  title: string;
  length?: number;
  "artist-credit"?: Array<{ name: string }>;
  releases?: Array<{ id: string; title?: string; date?: string }>;
}

interface MusicBrainzSearchResponse {
  recordings?: MusicBrainzRecording[];
}

/** Artist values that mean "we don't know" (tag placeholders from rippers/encoders). Searching
 * MusicBrainz with `artist:"Unknown Artist"` matches nothing, so these are dropped from the query. */
const PLACEHOLDER_ARTISTS = new Set([
  "unknown",
  "unknown artist",
  "artist unknown",
  "various",
  "various artists",
  "va",
  "n/a",
  "na",
  "none",
  "null",
  "-",
  "?",
  "neznamy",
  "neznamy interpret",
  "neznamy umelec",
]);

export function normalizeSearchArtist(artist: string | undefined): string | undefined {
  const trimmed = artist?.trim();
  if (!trimmed) return undefined;
  const key = trimmed
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return PLACEHOLDER_ARTISTS.has(stripEnclosingBrackets(key).trim()) ? undefined : trimmed;
}

const OPENING_BRACKETS = "<[(";
const CLOSING_BRACKETS = ">])";

/** Drops a leading run of `<[(` and a trailing run of `>])`. A loop, not a regex: an
 * unanchored `[>\])]+$` is quadratic on a long run of brackets, and the artist is user input. */
function stripEnclosingBrackets(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && OPENING_BRACKETS.includes(value.charAt(start))) start++;
  while (end > start && CLOSING_BRACKETS.includes(value.charAt(end - 1))) end--;
  return value.slice(start, end);
}

function buildLuceneQuery(title: string, artist: string | undefined): string {
  const escape = (value: string) => value.replace(/["\\]/g, "\\$&");
  const clauses = [`recording:"${escape(title.trim())}"`];
  if (artist) clauses.push(`artist:"${escape(artist)}"`);
  return clauses.join(" AND ");
}

function extractYear(date: string | undefined): number | null {
  const match = date ? /^\d{4}/.exec(date) : null;
  return match ? Number(match[0]) : null;
}

/** HEAD-checks the Cover Art Archive so results don't advertise a cover image
 * that 404s once the manager tries to apply it. */
async function findCoverArtUrl(releases: MusicBrainzRecording["releases"]): Promise<string | null> {
  for (const release of releases ?? []) {
    const url = `${COVER_ART_BASE_URL}/release/${release.id}/front-250`;
    try {
      const res = await fetch(url, {
        method: "HEAD",
        headers: { "User-Agent": config.musicBrainzUserAgent },
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) return url;
    } catch {
      // Cover Art Archive being unreachable shouldn't fail the whole search.
    }
  }
  return null;
}

/** MusicBrainz stayed busy (503/429) or unreachable after the retries; the route maps it to a 503. */
export class MusicBrainzUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MusicBrainzUnavailableError";
  }
}

// MusicBrainz allows ~1 request/second per client and, when its global limiter is saturated,
// answers 503 "server is currently busy" with `Retry-After: 1` -- in practice to a large share of
// requests (measured 2026-12-07: about 2 in 3). So requests are spaced out per api process and a
// busy answer is retried a few times before giving up.
const MIN_REQUEST_SPACING_MS = 1_100;
const MAX_ATTEMPTS = 5;
const MAX_RETRY_DELAY_MS = 3_000;
const SEARCH_TIMEOUT_MS = 10_000;

const timing = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};
/** Test seam: lets tests replace the clock/sleep so retries run instantly. */
export const musicBrainzTiming = timing;

let lastRequestAt = 0;
let queue: Promise<unknown> = Promise.resolve();

/** Serializes MusicBrainz requests in this process and keeps them MIN_REQUEST_SPACING_MS apart. */
function throttled<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastRequestAt + MIN_REQUEST_SPACING_MS - timing.now();
    if (wait > 0) await timing.sleep(wait);
    lastRequestAt = timing.now();
    return task();
  });
  queue = run.catch(() => undefined);
  return run;
}

export function resetMusicBrainzThrottleForTests(): void {
  lastRequestAt = 0;
  queue = Promise.resolve();
}

function retryDelayMs(res: Response | null): number {
  const header = Number(res?.headers.get("retry-after"));
  const seconds = Number.isFinite(header) && header > 0 ? header : 1;
  return Math.min(seconds * 1_000, MAX_RETRY_DELAY_MS);
}

async function fetchRecordings(title: string, artist: string | undefined): Promise<MusicBrainzRecording[]> {
  const url = new URL(`${MUSICBRAINZ_BASE_URL}/recording`);
  url.searchParams.set("query", buildLuceneQuery(title, artist));
  url.searchParams.set("fmt", "json");
  url.searchParams.set("limit", String(MAX_RESULTS));

  let lastStatus: number | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res: Response | null = null;
    try {
      res = await throttled(() =>
        fetch(url, {
          headers: { "User-Agent": config.musicBrainzUserAgent, Accept: "application/json" },
          signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
        }),
      );
    } catch (err) {
      logger.warn({ err, attempt }, "MusicBrainz search request errored");
    }

    if (res?.ok) {
      const body = (await res.json()) as MusicBrainzSearchResponse;
      return body.recordings ?? [];
    }

    lastStatus = res?.status ?? null;
    const retriable = res === null || res.status === 503 || res.status === 429 || res.status >= 500;
    if (!retriable) {
      logger.warn({ status: res?.status }, "MusicBrainz search request failed");
      throw new Error(`MusicBrainz search failed with status ${res?.status}`);
    }
    if (attempt < MAX_ATTEMPTS) await timing.sleep(retryDelayMs(res));
  }

  logger.warn({ status: lastStatus, attempts: MAX_ATTEMPTS }, "MusicBrainz busy, giving up");
  throw new MusicBrainzUnavailableError(
    "MusicBrainz is busy right now (it rate-limits all clients). Try the search again in a few seconds.",
  );
}

export async function searchSongMetadata(
  query: MetadataSearchQueryDTO,
): Promise<MetadataSearchResultDTO[]> {
  const artist = normalizeSearchArtist(query.artist);
  let recordings = await fetchRecordings(query.title, artist);
  // The stored artist may be spelled differently or wrong; fall back to the title alone.
  if (recordings.length === 0 && artist) recordings = await fetchRecordings(query.title, undefined);

  return Promise.all(
    recordings.slice(0, MAX_RESULTS).map(async (recording) => {
      const release = recording.releases?.[0];
      return {
        source: "musicbrainz" as const,
        externalId: recording.id,
        title: recording.title,
        artist: recording["artist-credit"]?.map((c) => c.name).join(", ") || null,
        album: release?.title ?? null,
        year: extractYear(release?.date),
        coverArtUrl: await findCoverArtUrl(recording.releases),
      };
    }),
  );
}

const MAX_COVER_ART_BYTES = 10 * 1024 * 1024; // same cap as a manually uploaded cover (middleware/upload.ts)
const MAX_COVER_ART_REDIRECTS = 5;
const COVER_ART_FETCH_TIMEOUT_MS = 15_000;

/** The apply-metadata request echoes back whatever `coverArtUrl` the client sends, and the
 * fetched bytes become readable cover art -- so only ever fetch from where findCoverArtUrl's
 * results actually live (CAA redirects to archive.org), over https. Anything else would be a
 * full-read SSRF into the compose network (nats:8222, garage, ...). */
function isAllowedCoverArtUrl(url: URL): boolean {
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return host === "coverartarchive.org" || host === "archive.org" || host.endsWith(".archive.org");
}

export async function fetchCoverArtImage(
  rawUrl: string,
): Promise<{ data: Buffer; mimeType: string } | null> {
  try {
    const signal = AbortSignal.timeout(COVER_ART_FETCH_TIMEOUT_MS);
    let url = new URL(rawUrl);
    let res: Response | null = null;
    // Redirects followed by hand so every hop is re-checked against the allowlist.
    for (let hop = 0; hop <= MAX_COVER_ART_REDIRECTS; hop++) {
      if (!isAllowedCoverArtUrl(url)) {
        logger.warn({ url: url.toString() }, "refusing to fetch cover art from a non-allowlisted URL");
        return null;
      }
      res = await fetch(url, {
        headers: { "User-Agent": config.musicBrainzUserAgent },
        redirect: "manual",
        signal,
      });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) break;
      url = new URL(location, url);
      res = null;
    }
    if (!res?.ok || !res.body) return null;

    const mimeType = res.headers.get("content-type") ?? "";
    if (!mimeType.startsWith("image/")) return null;
    if (Number(res.headers.get("content-length") ?? 0) > MAX_COVER_ART_BYTES) return null;

    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.byteLength;
      if (total > MAX_COVER_ART_BYTES) return null;
      chunks.push(chunk);
    }
    return { data: Buffer.concat(chunks), mimeType };
  } catch (err) {
    logger.warn({ err, url: rawUrl }, "failed to fetch cover art image");
    return null;
  }
}
