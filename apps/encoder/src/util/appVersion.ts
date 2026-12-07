import { createRequire } from "node:module";

/**
 * The encoder's own version, read from apps/encoder/package.json at runtime. `src/util/` (tsx in dev) and
 * `/app/dist/util/` (the runtime image, which copies package.json to /app) are both two levels below it.
 * Falls back to "0.0.0" rather than failing boot over a cosmetic string.
 */
function readVersion(): string {
  try {
    return (createRequire(import.meta.url)("../../package.json") as { version: string }).version;
  } catch {
    return "0.0.0";
  }
}

export const APP_VERSION = readVersion();

/** Sent to podcast publishers when streaming an enclosure (ADR-0010). No station name or personal data. */
export const HTTP_USER_AGENT = `SpectadoRadio/${APP_VERSION} (+https://github.com/SPECTADO/pure-online-radio)`;
