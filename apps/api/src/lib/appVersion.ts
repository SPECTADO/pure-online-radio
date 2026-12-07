import { createRequire } from "node:module";

// src/lib/ and dist/lib/ are both two levels below apps/api/package.json (also in the runner image,
// which copies apps/api/package.json next to dist/).
function readVersion(): string {
  try {
    return (createRequire(import.meta.url)("../../package.json") as { version: string }).version;
  } catch {
    return "0.0.0";
  }
}

export const APP_VERSION = readVersion();

/** Sent on every outbound request to third parties (podcast feeds, cover images, episode audio proxy).
 * No station name or personal data -- just the software and its public project URL. */
export const HTTP_USER_AGENT = `SpectadoRadio/${APP_VERSION} (+https://github.com/SPECTADO/pure-online-radio)`;
