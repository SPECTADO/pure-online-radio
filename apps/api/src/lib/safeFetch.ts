import { promises as dns } from "node:dns";
import { BlockList, isIP } from "node:net";
import { config } from "../config/env.js";
import { MAX_REDIRECTS } from "../modules/podcasts/constants.js";
import { HTTP_USER_AGENT } from "./appVersion.js";

/**
 * Outbound HTTP for URLs that come from outside the station (podcast feed URLs entered by a manager,
 * and enclosure / cover-image URLs taken from arbitrary third-party feeds). The api sits on the
 * internal `data` network next to Postgres/Redis/Garage/NATS, so every hop of every request is checked
 * against private/loopback/link-local ranges unless PODCAST_ALLOW_PRIVATE_NETWORKS=true.
 *
 * Residual risk (accepted, ADR-0010): DNS rebinding between our lookup and undici's own resolution.
 */

export class UnsafeUrlError extends Error {}
export class FetchTooLargeError extends Error {}
export class FetchTimeoutError extends Error {}
export class TooManyRedirectsError extends Error {}

/** Every range a third-party URL must not reach. BlockList matches IPv4-mapped IPv6 addresses
 * (::ffff:a.b.c.d) against the IPv4 rules itself; ::/96 covers ::, ::1 and the deprecated
 * IPv4-compatible form (::a.b.c.d). */
const PRIVATE_RANGES = new BlockList();
for (const [base, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  PRIVATE_RANGES.addSubnet(base, prefix, "ipv4");
}
for (const [base, prefix] of [
  ["::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  PRIVATE_RANGES.addSubnet(base, prefix, "ipv6");
}

/** True for every address that must not be reachable from a third-party URL (see the module doc). */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return PRIVATE_RANGES.check(ip, "ipv4");
  if (family === 6) return PRIVATE_RANGES.check(ip, "ipv6");
  return true; // not an IP at all -- refuse rather than guess
}

/** Throws UnsafeUrlError unless http(s), no userinfo, and (unless config.podcastAllowPrivateNetworks)
 * every address the host resolves to is public. */
export async function assertPublicHttpUrl(url: URL): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeUrlError(`only http(s) URLs are allowed (got ${url.protocol})`);
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError("URLs with credentials are not allowed");
  }
  if (config.podcastAllowPrivateNetworks) return;

  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address);
    } catch {
      throw new UnsafeUrlError(`could not resolve host ${host}`);
    }
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new UnsafeUrlError(`${host} resolves to a private/internal address`);
  }
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * fetch() with redirect: "manual"; follows up to MAX_REDIRECTS hops itself, calling assertPublicHttpUrl
 * on the initial URL and on every Location. Sends User-Agent: HTTP_USER_AGENT plus `headers`.
 * `timeoutMs` bounds only the time until the final response's headers arrive -- the body is then
 * bounded by the caller (its `signal`, or readBodyCapped's size cap). Returns the final Response and URL.
 */
export async function safeFetch(
  input: string,
  opts: { headers?: Record<string, string>; timeoutMs: number; signal?: AbortSignal },
): Promise<{ response: Response; finalUrl: URL }> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new FetchTimeoutError(`no response within ${Math.round(opts.timeoutMs / 1000)} s`));
  }, opts.timeoutMs);
  const onCallerAbort = () => controller.abort(opts.signal?.reason);
  if (opts.signal) {
    if (opts.signal.aborted) onCallerAbort();
    else opts.signal.addEventListener("abort", onCallerAbort, { once: true });
  }

  try {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw new UnsafeUrlError("invalid URL");
    }

    for (let hop = 0; ; hop++) {
      await assertPublicHttpUrl(url);
      let response: Response;
      try {
        response = await fetch(url, {
          redirect: "manual",
          signal: controller.signal,
          headers: { "User-Agent": HTTP_USER_AGENT, ...opts.headers },
        });
      } catch (err) {
        if (timedOut) throw new FetchTimeoutError(`no response within ${Math.round(opts.timeoutMs / 1000)} s`);
        throw err;
      }

      if (!isRedirect(response.status)) {
        return { response, finalUrl: url };
      }
      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      if (!location) return { response, finalUrl: url };
      if (hop + 1 > MAX_REDIRECTS) throw new TooManyRedirectsError(`more than ${MAX_REDIRECTS} redirects`);
      try {
        url = new URL(location, url);
      } catch {
        throw new UnsafeUrlError("invalid redirect location");
      }
    }
  } finally {
    // The caller-abort listener deliberately stays attached: a later abort (e.g. the audio proxy's
    // client going away) must still cancel the body stream, which is bound to controller.signal.
    clearTimeout(timer);
  }
}

/** Reads the body, aborting with FetchTooLargeError as soon as it exceeds maxBytes (also rejects up
 * front when Content-Length > maxBytes). */
export async function readBodyCapped(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new FetchTooLargeError(`response is larger than ${maxBytes} bytes`);
  }
  if (!response.body) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new FetchTooLargeError(`response is larger than ${maxBytes} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}
