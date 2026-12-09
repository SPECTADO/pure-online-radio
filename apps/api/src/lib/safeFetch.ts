import dnsCallback, { promises as dns, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Readable, type Transform } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import zlib from "node:zlib";
import { config } from "../config/env.js";
import { MAX_REDIRECTS } from "../modules/podcasts/constants.js";
import { HTTP_USER_AGENT } from "./appVersion.js";

/**
 * Outbound HTTP for URLs that come from outside the station (podcast feed URLs entered by a manager,
 * and enclosure / cover-image URLs taken from arbitrary third-party feeds). The api sits on the
 * internal `data` network next to Postgres/Redis/Garage/NATS, so every hop of every request is checked
 * against private/loopback/link-local ranges unless PODCAST_ALLOW_PRIVATE_NETWORKS=true.
 *
 * The check runs twice: assertPublicHttpUrl before a hop (a clear error, and the only check for an IP literal,
 * which is never looked up), and guardedLookup at connect time. The second one is what defeats DNS rebinding: the
 * addresses the socket is about to connect to are the ones that are checked, so a host cannot answer "public" to
 * our lookup and "10.0.0.5" to the connection's own. That is why the request goes through node:http(s) with a
 * `lookup` option and not through fetch(), whose resolver cannot be hooked without an extra dependency.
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
  ["fec0::", 10], // deprecated site-local
  ["ff00::", 8],
  // Ranges that carry an IPv4 address inside (which could be a private one) to a translator or tunnel:
  ["::ffff:0:0:0", 96], // IPv4-translated (SIIT)
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48], // local-use NAT64
  ["2002::", 16], // 6to4
  ["2001::", 32], // Teredo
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

/** Throws UnsafeUrlError unless http(s), no userinfo (unless `allowCredentials`: a relay's password-protected
 * mount), and (unless private networks are allowed: config.podcastAllowPrivateNetworks, or the caller's own
 * `allowPrivateNetworks`) every address the host resolves to is public. */
export async function assertPublicHttpUrl(
  url: URL,
  opts: { allowCredentials?: boolean; allowPrivateNetworks?: boolean } = {},
): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeUrlError(`only http(s) URLs are allowed (got ${url.protocol})`);
  }
  if (!opts.allowCredentials && (url.username || url.password)) {
    throw new UnsafeUrlError("URLs with credentials are not allowed");
  }
  if (opts.allowPrivateNetworks ?? config.podcastAllowPrivateNetworks) return;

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

/**
 * dns.lookup for the connection itself: fails with UnsafeUrlError when any address the host resolves to is
 * private (unless config.podcastAllowPrivateNetworks). The socket connects only to addresses returned here.
 */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsCallback.lookup(hostname, { ...options, all: true }, (err, result) => {
    if (err) {
      callback(err, "", 4);
      return;
    }
    const addresses = result as LookupAddress[];
    if (addresses.length === 0) {
      callback(new UnsafeUrlError(`could not resolve host ${hostname}`), "", 4);
      return;
    }
    if (!config.podcastAllowPrivateNetworks && addresses.some((a) => isPrivateAddress(a.address))) {
      callback(new UnsafeUrlError(`${hostname} resolves to a private/internal address`), "", 4);
      return;
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function decoderFor(contentEncoding: string | undefined): Transform | null {
  switch ((contentEncoding ?? "").trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return zlib.createGunzip();
    case "br":
      return zlib.createBrotliDecompress();
    default:
      return null;
  }
}

/**
 * One GET without following redirects, as a WHATWG Response (what fetch() would give with redirect: "manual"),
 * connecting only to addresses that pass guardedLookup. Resolves when the response headers arrive; `signal`
 * aborts the request and, later, the body stream.
 */
function requestOnce(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    let done = false;
    const settle = (response: Response) => {
      if (done) {
        void response.body?.cancel().catch(() => undefined);
        return;
      }
      done = true;
      resolve(response);
    };
    const fail = (err: Error) => {
      if (done) return;
      done = true;
      reject(err);
    };
    const transport = url.protocol === "https:" ? https : http;
    const req = transport.request(
      url,
      {
        method: "GET",
        // A byte range must be a range of the file itself, so no compression then; otherwise like fetch().
        // (No "deflate": servers disagree on whether that means zlib or raw deflate.)
        headers: { "Accept-Encoding": "Range" in headers || "range" in headers ? "identity" : "gzip, br", ...headers },
        lookup: guardedLookup,
        // One connection per request: no pooled socket outlives the address check that allowed it.
        agent: false,
        signal,
      },
      (message) => {
        // Everything in here runs on what a remote server sent. A throw would be an uncaught exception in an event
        // callback -- the whole api down -- so it becomes this request's rejection instead.
        try {
          settle(buildResponse(message));
        } catch (err) {
          message.destroy();
          fail(err as Error);
        }
      },
    );
    // A server may answer "101 Switching Protocols" (or CONNECT-style) instead of a response: never a feed.
    req.once("upgrade", (_message, socket) => {
      socket.destroy();
      fail(new Error("unexpected protocol upgrade"));
    });
    req.once("error", fail);
    // Whatever else ends the request without a response (so the caller is never left waiting forever).
    req.once("close", () => fail(new Error("connection closed before a response")));
    req.end();
  });
}

function buildResponse(message: http.IncomingMessage): Response {
  const responseHeaders = new Headers();
  for (let i = 0; i + 1 < message.rawHeaders.length; i += 2) {
    try {
      responseHeaders.append(message.rawHeaders[i]!, message.rawHeaders[i + 1]!);
    } catch {
      // a header fetch() would not expose either (invalid name or value) -- skip it
    }
  }
  const status = message.statusCode ?? 502;
  if (NULL_BODY_STATUSES.has(status) || status < 200 || status > 599) {
    message.resume();
    return new Response(null, { status: status < 200 || status > 599 ? 502 : status, headers: responseHeaders });
  }
  let body: Readable = message;
  const decoder = decoderFor(message.headers["content-encoding"]);
  if (decoder) {
    // Like fetch(): the caller sees the decoded body, so the encoded length no longer describes it.
    responseHeaders.delete("content-encoding");
    responseHeaders.delete("content-length");
    message.once("error", (err) => decoder.destroy(err));
    body = message.pipe(decoder);
    body.once("close", () => message.destroy());
  }
  // No statusText: nobody reads it, and the Response constructor throws on a reason phrase it dislikes.
  return new Response(Readable.toWeb(body) as WebReadableStream<Uint8Array> as unknown as ConstructorParameters<typeof Response>[0], {
    status,
    headers: responseHeaders,
  });
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * A GET that follows up to MAX_REDIRECTS hops itself, calling assertPublicHttpUrl on the initial URL and on
 * every Location, and connecting each hop only to addresses that pass the same check (guardedLookup). Sends User-Agent: HTTP_USER_AGENT plus `headers`.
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
        response = await requestOnce(url, { "User-Agent": HTTP_USER_AGENT, ...opts.headers }, controller.signal);
      } catch (err) {
        if (err instanceof UnsafeUrlError) throw err;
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
