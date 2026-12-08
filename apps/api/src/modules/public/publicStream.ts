import { buildPublicStream, type PublicStreamDTO } from "@spectado/shared-types";
import { config } from "../../config/env.js";
import { getLatestHeartbeat } from "../status/heartbeatCache.js";
import { pickActiveOutput } from "../settings/activeOutputMode.js";
import { ensureStreamSettings, toOutputMode } from "../settings/streamSettings.js";

/**
 * Every open player polls `GET /public/stream` (~every 30 s), so the settings row is read at most this often instead
 * of once per request. Short enough that an operator's save is visible well within the players' poll.
 */
const SETTINGS_CACHE_MS = 5_000;

let cached: { row: Awaited<ReturnType<typeof ensureStreamSettings>>; at: number } | null = null;

async function loadSettings(now: number) {
  if (cached && now - cached.at < SETTINGS_CACHE_MS) return cached.row;
  const row = await ensureStreamSettings();
  cached = { row, at: now };
  return row;
}

/**
 * What listeners should open right now: the ACTIVE output -- mode, codec and bitrates the running encoder reports in
 * its heartbeat, falling back to the saved settings while it is silent (activeOutputMode.ts) -- with the URLs on
 * this station's public address. A saved change that is not applied yet is not announced.
 */
export async function getPublicStream(now: number = Date.now()): Promise<PublicStreamDTO> {
  const settings = await loadSettings(now);
  const active = pickActiveOutput(
    getLatestHeartbeat(),
    {
      outputMode: toOutputMode(settings.outputMode),
      codec: settings.codec === "MP3" ? "MP3" : "AAC",
      lowBitrateKbps: settings.lowBitrateKbps,
      highBitrateKbps: settings.highBitrateKbps,
    },
    now,
  );
  return buildPublicStream(active.outputMode, active, config.publicBaseUrl);
}

/** Test hook: forget the cached settings row. */
export function resetPublicStreamCache(): void {
  cached = null;
}
