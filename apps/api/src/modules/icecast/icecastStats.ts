import { XMLParser, XMLValidator } from "fast-xml-parser";
// The two fixed mounts (README "Icecast output"), shared with the encoder that pushes them.
import { ICECAST_MOUNTS } from "@spectado/shared-types";

/**
 * The pure part of the Icecast stats client (v0.6.0, README "Icecast output"): turns the XML of Icecast's
 * `GET /admin/stats` into the two numbers per mount the api cares about. No I/O, so it is unit-tested directly;
 * icecastClient.ts does the HTTP call.
 *
 * The XML (Icecast 2.5) is one `<icestats>` element holding server-wide totals plus one `<source mount="/high">`
 * element per mount that has a source connected, each with its own `<listeners>` and `<listener_peak>`. A mount
 * with no source has no element at all, and fast-xml-parser turns a single `<source>` into an object but several
 * into an array -- both are handled.
 */

export interface IcecastMountStats {
  /** A source is connected to the mount (Icecast only lists a mount while one is). */
  connected: boolean;
  /** Clients listening right now; 0 when the mount is not connected. */
  listeners: number;
  /** Highest listener count since the mount's source connected. */
  listenerPeak: number;
  /** The track title the mount currently carries (what listeners see in the ICY metadata), null when none is set. */
  title: string | null;
}

export interface IcecastStats {
  low: IcecastMountStats;
  high: IcecastMountStats;
  /** When Icecast itself started, or null if the response does not say. */
  serverStart: Date | null;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  // Keep every value a string and convert the few numbers we use ourselves: "unlimited" and uuids are not numbers.
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  // Icecast writes non-ASCII text (track titles) as numeric character references (`&#x159;`): decode them. Only the
  // fixed HTML table is added; entities declared in the document are refused above.
  htmlEntities: true,
});

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A non-negative integer from an XML text value; anything else (missing, "unlimited", negative) is 0. */
function count(value: unknown): number {
  if (typeof value !== "string") return 0;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/**
 * The title a mount carries. Icecast 2.5 keeps it in `<metadata><x_icy_title>` (what `/admin/metadata` sets and the
 * ICY stream sends) and mirrors it into the XSPF playlist's track; Icecast 2.4 had a plain `<title>` on the source.
 * Absent or empty = no title (a fresh source connection has none).
 */
function mountTitle(source: Record<string, unknown>): string | null {
  const metadata = asRecord(source.metadata);
  const track = asRecord(asRecord(asRecord(source.playlist)?.trackList)?.track);
  for (const candidate of [metadata?.x_icy_title, source.title, track?.title]) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim();
  }
  return null;
}

const NOT_CONNECTED: IcecastMountStats = { connected: false, listeners: 0, listenerPeak: 0, title: null };

/**
 * Parses an `/admin/stats` response body. Returns null when it is not Icecast stats at all (malformed XML, another
 * root element, an entity declaration); a response that is valid but has fewer mounts or fields than expected
 * still parses, with those mounts reported as not connected and missing numbers as 0.
 */
export function parseIcecastStats(xml: string): IcecastStats | null {
  // No legitimate stats response declares entities; refuse rather than let them expand (billion laughs).
  if (/<!ENTITY/i.test(xml)) return null;
  if (XMLValidator.validate(xml) !== true) return null;

  let document: Record<string, unknown>;
  try {
    document = parser.parse(xml) as Record<string, unknown>;
  } catch {
    return null;
  }
  const root = asRecord(document.icestats);
  if (!root) return null;

  const sources = (Array.isArray(root.source) ? root.source : [root.source]).map(asRecord);
  const mountStats = (mount: string): IcecastMountStats => {
    const source = sources.find((s) => s?.["@_mount"] === mount);
    if (!source) return { ...NOT_CONNECTED };
    return {
      connected: true,
      listeners: count(source.listeners),
      listenerPeak: count(source.listener_peak),
      title: mountTitle(source),
    };
  };

  const startText = root.server_start_iso8601;
  const start = typeof startText === "string" ? new Date(startText) : null;
  return {
    low: mountStats(ICECAST_MOUNTS.low),
    high: mountStats(ICECAST_MOUNTS.high),
    serverStart: start && !Number.isNaN(start.getTime()) ? start : null,
  };
}
