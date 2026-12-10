import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import {
  ESTIMATED_DURATION_MAX_MS,
  ESTIMATED_DURATION_MIN_MS,
  MAX_ITUNES_DURATION_MS,
  PODCAST_ASSUMED_BITRATE_BPS,
  PODCAST_FALLBACK_DURATION_MS,
} from "./constants.js";

/**
 * Pure RSS 2.0 (+ iTunes namespace) podcast feed parser -- no I/O, no DB. Atom is out of scope (v1).
 * Everything here is defensive about real-world feeds: text nodes may be strings, numbers, CDATA merged
 * into `#text`, or repeated elements; enclosures may be video, relative or missing; durations come in
 * half a dozen formats.
 */

export interface ParsedEpisode {
  guid: string;
  title: string;
  description: string | null;
  publishedAt: Date | null; // null = missing/invalid pubDate (ingest resolves it)
  enclosureUrl: string;
  mimeType: string;
  enclosureLength: number | null;
  durationMs: number;
  durationEstimated: boolean;
}

export interface ParsedFeed {
  title: string;
  description: string | null;
  author: string | null;
  siteUrl: string | null;
  imageUrl: string | null;
  episodes: ParsedEpisode[]; // feed order, deduped by guid (first wins)
}

export class FeedParseError extends Error {}

const MAX_GUID_LENGTH = 1000;
const MAX_TITLE_LENGTH = 500;
const MAX_CHANNEL_DESCRIPTION = 4000;
const MAX_EPISODE_DESCRIPTION = 2000;
const MAX_INT32 = 2_147_483_647;
const AUDIO_EXTENSION = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  htmlEntities: true,
  isArray: (name) => name === "item" || name === "enclosure",
});

type Node = unknown;

function first(node: Node): Node {
  return Array.isArray(node) ? node[0] : node;
}

/** Text content of an element: a string, a number, or `{ "#text": ..., "@_attr": ... }`. */
function text(node: Node): string | null {
  const value = first(node);
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number") return String(value);
  if (value && typeof value === "object" && "#text" in value) {
    const inner = (value as Record<string, unknown>)["#text"];
    if (typeof inner === "string") return inner.trim() || null;
    if (typeof inner === "number") return String(inner);
  }
  return null;
}

function attr(node: Node, name: string): string | null {
  const value = first(node);
  if (!value || typeof value !== "object") return null;
  const raw = (value as Record<string, unknown>)[`@_${name}`];
  if (typeof raw === "string") return raw.trim() || null;
  if (typeof raw === "number") return String(raw);
  return null;
}

function asRecord(node: Node): Record<string, unknown> | null {
  const value = first(node);
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** Normalized absolute http(s) URL, else null. */
function httpUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** htmlToPlainText reads at most maxChars * this of its input. */
const HTML_INPUT_CHARS_PER_OUTPUT_CHAR = 20;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Plain text from (possibly HTML) feed text: tags -> spaces, common + numeric entities decoded (in
 * one pass, so "&amp;lt;" stays "&lt;"), whitespace collapsed, cut to `maxChars`. The output is only
 * ever rendered as React text, never as HTML. */
export function htmlToPlainText(html: string, maxChars: number): string {
  // Feed text is untrusted and synchronous work here blocks the whole api (the encoder's claim, the
  // schedulers): cut the input BEFORE any regex (markup can't need 20x the visible text we keep), and
  // match tags with [^<>] -- `<[^>]*>` backtracks to the end of the string from every '<' that has no
  // '>' after it, which is quadratic (minutes for a 1-2 MB description of raw '<').
  const input = html.length > maxChars * HTML_INPUT_CHARS_PER_OUTPUT_CHAR ? html.slice(0, maxChars * HTML_INPUT_CHARS_PER_OUTPUT_CHAR) : html;
  const decoded = input.replace(/<[^<>]*>/g, " ").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1] === "x" || entity[1] === "X" ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
  // Tags become spaces (so "<p>a</p><p>b</p>" doesn't read "ab"), which leaves "<b>x</b>, y" as "x , y" --
  // drop the space a removed tag left before punctuation.
  return decoded
    .replace(/\s+/g, " ")
    .replace(/ ([,.;:!?)])/g, "$1")
    .trim()
    .slice(0, maxChars)
    .trim();
}

/** itunes:duration in ms, or null when missing/invalid/zero/> 48 h. Accepts integer or fractional
 * seconds, M:SS, H:MM:SS (fractional last component allowed; every component after the leading one
 * must be < 60) and the ISO 8601 subset PT#H#M#S. */
export function parseItunesDuration(raw: unknown): number | null {
  let seconds: number | null = null;

  if (typeof raw === "number") {
    seconds = Number.isFinite(raw) ? raw : null;
  } else {
    const value = text(raw);
    if (value === null) return null;

    if (/^\d+(\.\d+)?$/.test(value)) {
      seconds = Number(value);
    } else if (/^\d+(:\d+){1,2}(\.\d+)?$/.test(value)) {
      const parts = value.split(":").map(Number);
      if (parts.slice(1).some((part) => part >= 60)) return null;
      seconds = parts.reduce((total, part) => total * 60 + part, 0);
    } else {
      const iso = /^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(value);
      if (iso && (iso[1] ?? iso[2] ?? iso[3]) !== undefined) {
        seconds = Number(iso[1] ?? 0) * 3600 + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0);
      }
    }
  }

  if (seconds === null || !(seconds > 0)) return null;
  const ms = Math.round(seconds * 1000);
  return ms > 0 && ms <= MAX_ITUNES_DURATION_MS ? ms : null;
}

/** Estimate for an episode without a usable itunes:duration: enclosure bytes at an assumed 128 kbps
 * (clamped to 1 min .. 6 h), else the 30 min fallback. The encoder ends a podcast on EOF anyway, so
 * this only drives planning and the on-air countdown. */
export function estimateDurationMs(enclosureLength: number | null): { durationMs: number; durationEstimated: true } {
  if (enclosureLength === null) return { durationMs: PODCAST_FALLBACK_DURATION_MS, durationEstimated: true };
  const ms = Math.round(((enclosureLength * 8) / PODCAST_ASSUMED_BITRATE_BPS) * 1000);
  return {
    durationMs: Math.min(ESTIMATED_DURATION_MAX_MS, Math.max(ESTIMATED_DURATION_MIN_MS, ms)),
    durationEstimated: true,
  };
}

function pickAudioEnclosure(item: Record<string, unknown>): { url: string; type: string | null; length: string | null } | null {
  const enclosures = Array.isArray(item.enclosure) ? item.enclosure : item.enclosure ? [item.enclosure] : [];
  for (const enclosure of enclosures) {
    const url = httpUrl(attr(enclosure, "url"));
    if (!url) continue;
    const type = attr(enclosure, "type")?.toLowerCase() ?? null;
    const isAudio =
      type?.startsWith("audio/") ||
      ((type === null || type === "application/octet-stream") && AUDIO_EXTENSION.test(new URL(url).pathname));
    if (isAudio) return { url, type, length: attr(enclosure, "length") };
  }
  return null;
}

function parseLength(raw: string | null): number | null {
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= MAX_INT32 ? n : null;
}

/**
 * Identity of an item without a <guid> (optional in RSS 2.0). The plain enclosure URL when it has no query
 * string. With one, the query is often a per-request tracking/signature token -- the same episode would
 * look new on every refresh (a fresh row each time, the old one marked unavailable, and skip-if-played
 * airing it again) -- so the identity is the URL without query/fragment plus title and raw pubDate (which
 * still tells apart `download?id=1` and `?id=2`).
 */
function fallbackGuid(enclosureUrl: string, title: string, pubDate: string | null): string {
  const url = new URL(enclosureUrl);
  if (!url.search) return enclosureUrl;
  const key = `${url.origin}${url.pathname}\n${title}\n${pubDate ?? ""}`;
  return `noguid:${createHash("sha256").update(key).digest("hex")}`;
}

function parseItem(item: Record<string, unknown>): ParsedEpisode | null {
  const enclosure = pickAudioEnclosure(item);
  if (!enclosure) return null; // no playable audio (video podcast, missing enclosure, ...)

  const title = (text(item.title) || text(item["itunes:title"]) || "Untitled episode").slice(0, MAX_TITLE_LENGTH);
  const description =
    htmlToPlainText(text(item.description) ?? text(item["itunes:summary"]) ?? "", MAX_EPISODE_DESCRIPTION) || null;

  const pubDate = text(item.pubDate);
  let guid = text(item.guid) || fallbackGuid(enclosure.url, title, pubDate);
  if (guid.length > MAX_GUID_LENGTH) guid = createHash("sha256").update(guid).digest("hex");
  const publishedAtCandidate = pubDate ? new Date(pubDate) : null;
  const publishedAt = publishedAtCandidate && !Number.isNaN(publishedAtCandidate.getTime()) ? publishedAtCandidate : null;

  const enclosureLength = parseLength(enclosure.length);
  const itunesDurationMs = parseItunesDuration(item["itunes:duration"]);
  const duration =
    itunesDurationMs !== null
      ? { durationMs: itunesDurationMs, durationEstimated: false }
      : estimateDurationMs(enclosureLength);

  return {
    guid,
    title,
    description,
    publishedAt,
    enclosureUrl: enclosure.url,
    mimeType: enclosure.type?.startsWith("audio/") ? enclosure.type : "audio/mpeg",
    enclosureLength,
    ...duration,
  };
}

export function parsePodcastFeed(xml: string): ParsedFeed {
  // fast-xml-parser never resolves external entities, but internal ones can still be used for
  // expansion ("billion laughs") attacks -- no legitimate podcast feed declares any.
  if (/<!ENTITY/i.test(xml)) throw new FeedParseError("feed declares XML entities -- refused");

  let document: Record<string, unknown>;
  try {
    document = parser.parse(xml) as Record<string, unknown>;
  } catch (err) {
    throw new FeedParseError(`feed is not valid XML: ${(err as Error).message}`.slice(0, 300));
  }

  const channel = asRecord(asRecord(document.rss)?.channel);
  if (!channel) throw new FeedParseError("not an RSS 2.0 feed");

  const title = text(channel.title);
  if (!title) throw new FeedParseError("feed has no title");

  const description =
    htmlToPlainText(text(channel.description) ?? text(channel["itunes:summary"]) ?? "", MAX_CHANNEL_DESCRIPTION) || null;
  const imageUrl = httpUrl(attr(channel["itunes:image"], "href")) ?? httpUrl(text(asRecord(channel.image)?.url));

  const items = Array.isArray(channel.item) ? channel.item : [];
  const seen = new Set<string>();
  const episodes: ParsedEpisode[] = [];
  for (const raw of items) {
    const item = asRecord(raw);
    if (!item) continue;
    const episode = parseItem(item);
    if (!episode || seen.has(episode.guid)) continue;
    seen.add(episode.guid);
    episodes.push(episode);
  }

  return {
    title: title.slice(0, MAX_TITLE_LENGTH),
    description,
    author: text(channel["itunes:author"]),
    siteUrl: httpUrl(text(channel.link)),
    imageUrl,
    episodes,
  };
}
