import { config } from "../../config/env.js";
import { assertPublicHttpUrl, UnsafeUrlError } from "../../lib/safeFetch.js";

/**
 * A relay URL is opened by the encoder's ffmpeg, which sits on the internal networks next to NATS, Garage, Icecast
 * and the api. So the api, which decides what the encoder plays, lets through only an http(s) URL whose host does
 * not resolve to a private/loopback/link-local address: when a relay is saved (the manager gets the reason) and
 * again right before it is started (the host may resolve differently by then, and rows saved before this check
 * existed are covered). RELAY_ALLOW_PRIVATE_NETWORKS=true lifts the address check for stations that relay a
 * source on their own LAN (its own switch: it does not open podcast fetches to the LAN as well). Credentials in the
 * URL are allowed (a password-protected mount).
 *
 * These are admission checks. The encoder's ffmpeg-relay binary checks each actual connection against the
 * same policy, including a newly resolved address, a redirect, or a resource named by a playlist.
 *
 * Returns null when the URL may be relayed, else the reason.
 */
export async function relayUrlProblem(rawUrl: string): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "invalid URL";
  }
  try {
    await assertPublicHttpUrl(url, { allowCredentials: true, allowPrivateNetworks: config.relayAllowPrivateNetworks });
    return null;
  } catch (err) {
    if (err instanceof UnsafeUrlError) return err.message;
    throw err;
  }
}
