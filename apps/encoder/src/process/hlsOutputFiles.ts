import * as fs from "node:fs";
import * as path from "node:path";
import type { Logger } from "../util/logger.js";

/** What both HLS pipelines write under HLS_OUTPUT_DIR: the master playlist and one directory per variant. */
const HLS_OUTPUT_ENTRIES = ["master.m3u8", "low", "high"] as const;

/**
 * Removes the HLS playlists and segments when the HLS output is turned off (and at boot when it is off), so Caddy
 * answers 404 for /master.m3u8 instead of serving a frozen playlist, and nothing reads a stale "current segment".
 * The files would otherwise stay on the persistent hls_output volume. Anything else in the directory is left alone.
 * Never throws.
 */
export function removeHlsOutput(hlsOutputDir: string, logger: Logger): void {
  for (const entry of HLS_OUTPUT_ENTRIES) {
    try {
      fs.rmSync(path.join(hlsOutputDir, entry), { recursive: true, force: true });
    } catch (err) {
      logger.warn({ err, entry }, "could not remove the HLS output");
    }
  }
}

/** When the low variant's playlist was last written (ms since the epoch), or null if there is none. */
export function hlsPlaylistMtimeMs(hlsOutputDir: string): number | null {
  try {
    return fs.statSync(path.join(hlsOutputDir, "low", "playlist.m3u8")).mtimeMs;
  } catch {
    return null;
  }
}
