import { logger } from "../../logger.js";
import { publishLiveMusicVolumeCommand } from "../../nats/publishers.js";
import { ensureStationSettings } from "../settings/stationSettings.js";

/**
 * Keeps the encoder's live-mic music volume equal to the persisted `StationSettings.liveMusicVolume`.
 *
 * The encoder keeps the value only in memory, so after an encoder restart it reports its default (0.3) in
 * `live.state` and the heartbeat until the next `live.start` / `live.musicVolume`. Every tab's music slider
 * follows that feed, so without this the panel would show (and the encoder would hold) a value nobody chose.
 * Whenever a snapshot reports a different value than the persisted one, the api re-sends the persisted value.
 *
 * The persisted value is cached (POST /live-mic/music-volume updates it) so a matching heartbeat costs no
 * database read; a mismatch re-reads it before acting, and corrections are rate-limited.
 */
const EPSILON = 1e-6;
export const MUSIC_VOLUME_SYNC_MIN_INTERVAL_MS = 10_000;

let persisted: number | null = null;
let lastSyncAtMs = 0;
let inFlight = false;
/** Bumped by every saved change, so a reconcile whose DB read raced a newer save drops its stale result. */
let generation = 0;

/** Called by POST /live-mic/music-volume after it saved a new value. */
export function rememberPersistedMusicVolume(volume: number): void {
  generation++;
  persisted = volume;
}

/** Compares the encoder-reported music volume with the persisted one and corrects the encoder if they differ. */
export async function reconcileEncoderMusicVolume(reported: number): Promise<void> {
  if (inFlight) return;
  if (persisted !== null && Math.abs(reported - persisted) < EPSILON) return;
  if (Date.now() - lastSyncAtMs < MUSIC_VOLUME_SYNC_MIN_INTERVAL_MS) return;
  inFlight = true;
  const startedGeneration = generation;
  try {
    const volume = (await ensureStationSettings()).liveMusicVolume;
    // A save landed while we were reading: it already updated the cache and sent its value to the encoder, and
    // what we read may predate it. Acting on it could re-send the older value after the newer one.
    if (generation !== startedGeneration) return;
    persisted = volume;
    if (Math.abs(reported - volume) < EPSILON) return;
    lastSyncAtMs = Date.now();
    logger.info({ reported, persisted: volume }, "[live-mic] encoder music volume differs from the saved one; re-sending it");
    await publishLiveMusicVolumeCommand({ volume, userId: null });
  } catch (err) {
    logger.warn({ err }, "[live-mic] could not sync the encoder's music volume");
  } finally {
    inFlight = false;
  }
}

/** Test helper. */
export function resetMusicVolumeSync(): void {
  persisted = null;
  lastSyncAtMs = 0;
  inFlight = false;
  generation = 0;
}
