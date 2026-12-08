import { config } from "../../config/env.js";
import { parseIcecastStats, type IcecastStats } from "./icecastStats.js";

/**
 * Reads the bundled Icecast's `/admin/stats` over the private `edge` network (README "Icecast output"). Called by
 * the shared poller (icecastPoller.ts), which feeds both the Icecast listener source and System Status.
 *
 * The admin password only ever goes into the Authorization header: it is never put in a URL, logged, or returned
 * (a failure carries a short description, never the request).
 */

/** Icecast is on the same host's network; anything slower than this is as good as down. */
const REQUEST_TIMEOUT_MS = 3000;

export type IcecastPoll =
  /** No admin password configured: the api does not call Icecast at all. */
  | { state: "not-configured" }
  /** Icecast did not answer with usable stats (down, wrong password, not Icecast). */
  | { state: "unreachable"; error: string }
  | { state: "ok"; stats: IcecastStats };

/** "fetch failed" alone says nothing; Node puts the real reason (ECONNREFUSED, ENOTFOUND...) in `cause.code`. */
function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return "unknown error";
  if (err.name === "TimeoutError" || err.name === "AbortError") return `no answer within ${REQUEST_TIMEOUT_MS / 1000} s`;
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? `${err.message} (${code})` : err.message;
}

export async function pollIcecast(fetchImpl: typeof fetch = fetch): Promise<IcecastPoll> {
  const { url, adminUser, adminPassword } = config.icecast;
  if (!adminPassword) return { state: "not-configured" };

  try {
    const res = await fetchImpl(`${url}/admin/stats`, {
      headers: { Authorization: `Basic ${Buffer.from(`${adminUser}:${adminPassword}`).toString("base64")}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 401) return { state: "unreachable", error: "Icecast rejected the admin password (HTTP 401)" };
    if (!res.ok) return { state: "unreachable", error: `Icecast answered HTTP ${res.status}` };
    const stats = parseIcecastStats(await res.text());
    if (!stats) return { state: "unreachable", error: "Icecast sent an unreadable stats response" };
    return { state: "ok", stats };
  } catch (err) {
    return { state: "unreachable", error: describeFetchError(err) };
  }
}
