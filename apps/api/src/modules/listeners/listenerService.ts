import { prisma } from "@spectado/database";
import {
  LISTENER_READING_INTERVAL_MS,
  ListenersControlBroadcastSchema,
  NATS_SUBJECTS,
  type ListenerCountDTO,
} from "@spectado/shared-types";
import { logger } from "../../logger.js";
import { isNatsConnected, publish } from "../../nats/client.js";
import { setListenerCountProvider } from "../internal/historySnapshot.js";
import { ListenerTracker, parsePlaylistHit } from "./listenerCollector.js";
import { ListenerSampler, type MinuteSample } from "./listenerSampler.js";
import { LogFileTailer } from "./logTailer.js";

/**
 * Listener counting, the wiring (brief §2, ADR-0020): a tailer following the rolling file Caddy writes its `.m3u8`
 * access-log lines to (a tmpfs volume shared with the webserver -- Caddy's write is a local append, so the stream
 * never depends on the api, and there is no address for Caddy to resolve, so an api recreated onto a new IP keeps
 * counting), the 10-second reading that is published on `radio.control.listeners`, and the per-minute
 * ListenerSample upsert. All state is in memory: after an api restart the count starts from zero (the tailer starts
 * at the file's end), and the minute in progress is upserted from what the new process saw (a partial, undercounted
 * row). Single api instance.
 */

/** Where Caddy writes the playlist log (Caddyfile `log hls_listeners`); the `listener_log` volume in both compose
 * files is mounted at this directory on the webserver (read-write) and the api (read-only). */
export const LISTENER_LOG_FILE = "/var/log/listeners/playlists.log";
/** How often the log file is polled for new lines. Well inside the 10 s reading and the 60 s window. */
export const LISTENER_LOG_POLL_MS = 1000;

let tracker = new ListenerTracker();
let sampler = new ListenerSampler(tracker);
let tailer: LogFileTailer | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let lastPollError: string | null = null;
let alignTimer: NodeJS.Timeout | null = null;
let intervalTimer: NodeJS.Timeout | null = null;
let running = false;

/** Feeds one or more newline-separated JSON log lines into the tracker. Never logs the line itself: it holds
 * client IPs and User-Agents. */
export function ingestLines(text: string, now: number = Date.now()): void {
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const hit = parsePlaylistHit(line);
    if (hit) tracker.record(hit, now);
  }
}

/** The live count (GET /status/listeners). */
export function currentListeners(now: number = Date.now()): ListenerCountDTO {
  return { listeners: tracker.activeCount(now), at: new Date(now).toISOString() };
}

async function persistSamples(samples: MinuteSample[]): Promise<void> {
  for (const sample of samples) {
    await prisma.listenerSample.upsert({
      where: { at: sample.at },
      create: sample,
      update: { listeners: sample.listeners, peak: sample.peak },
    });
  }
}

/** One 10-second reading: publish the count, write any finished minute. Never throws. */
export async function listenerTick(now: number = Date.now()): Promise<void> {
  const reading = sampler.tick(now);
  if (isNatsConnected()) {
    try {
      publish(NATS_SUBJECTS.control.listeners, ListenersControlBroadcastSchema, {
        listeners: reading.listeners,
        at: reading.at.toISOString(),
      });
    } catch (err) {
      logger.warn({ err }, "[listeners] failed to publish the listener count");
    }
  }
  try {
    await persistSamples(reading.finished);
  } catch (err) {
    logger.error({ err }, "[listeners] failed to write listener samples");
  }
}

/** Starts following the playlist log file and the 10-second readings (aligned to :00/:10/...). Call once at
 * bootstrap; resolves after the first poll. A missing file (webserver not up yet, volume not mounted) is retried
 * every poll and leaves listenersAtStart null meanwhile, never fatal. */
export async function startListenerCollector(
  path: string = LISTENER_LOG_FILE,
  pollMs: number = LISTENER_LOG_POLL_MS,
): Promise<void> {
  if (running) return;
  running = true;
  const own = new LogFileTailer({ path, onLine: (line) => ingestLines(line) });
  tailer = own;
  setListenerCountProvider(() => (tailer?.isFollowing() ? tracker.activeCount(Date.now()) : null));

  let ticking = false;
  const tick = () => {
    if (ticking) return;
    ticking = true;
    void listenerTick().finally(() => {
      ticking = false;
    });
  };
  const untilNext = LISTENER_READING_INTERVAL_MS - (Date.now() % LISTENER_READING_INTERVAL_MS);
  alignTimer = setTimeout(() => {
    alignTimer = null;
    tick();
    intervalTimer = setInterval(tick, LISTENER_READING_INTERVAL_MS);
  }, untilNext);

  let wasFollowing = false;
  const poll = async () => {
    try {
      await own.poll();
      lastPollError = null;
    } catch (err) {
      // Logged once per distinct error, not every second.
      const message = err instanceof Error ? err.message : String(err);
      if (message !== lastPollError) logger.error({ err, path }, "[listeners] failed to read the playlist log");
      lastPollError = message;
    }
    if (own.isFollowing() !== wasFollowing) {
      wasFollowing = own.isFollowing();
      if (wasFollowing) logger.info({ path }, "[listeners] following Caddy's playlist log");
      else logger.warn({ path }, "[listeners] playlist log not found yet -- listener count unavailable");
    }
  };
  const schedule = () => {
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void poll().finally(() => {
        if (running && tailer === own) schedule();
      });
    }, pollMs);
  };
  await poll();
  if (!own.isFollowing()) logger.warn({ path }, "[listeners] playlist log not found yet -- listener count unavailable");
  if (running && tailer === own) schedule();
}

export function stopListenerCollector(): void {
  running = false;
  if (alignTimer) clearTimeout(alignTimer);
  if (intervalTimer) clearInterval(intervalTimer);
  if (pollTimer) clearTimeout(pollTimer);
  alignTimer = intervalTimer = pollTimer = null;
  void tailer?.close();
  tailer = null;
  setListenerCountProvider(() => null);
}

/** Test hook: fresh state (and an injectable salt). */
export function resetListenerState(newTracker: ListenerTracker = new ListenerTracker()): void {
  tracker = newTracker;
  sampler = new ListenerSampler(tracker);
}
