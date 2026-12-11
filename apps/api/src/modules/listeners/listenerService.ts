import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import { prisma } from "@spectado/database";
import {
  HEARTBEAT_STALE_MS,
  LISTENER_READING_INTERVAL_MS,
  ListenersControlBroadcastSchema,
  NATS_SUBJECTS,
  type ListenerCountDTO,
} from "@spectado/shared-types";
import { logger } from "../../logger.js";
import { isNatsConnected, publish } from "../../nats/client.js";
import { onIcecastPoll } from "../icecast/icecastPoller.js";
import { setListenerCountProvider } from "../internal/historySnapshot.js";
import { getActiveOutputs } from "../settings/activeOutputs.js";
import { getLatestHeartbeat } from "../status/heartbeatCache.js";
import { IcecastListenerSource } from "./icecastListenerSource.js";
import { ListenerTracker, parsePlaylistHit } from "./listenerCollector.js";
import { ListenerCounting, type RunningOutputs, type SplitMinuteSample } from "./listenerCounting.js";
import { LogFileTailer } from "./logTailer.js";

/**
 * Listener counting, the wiring (v0.5.0 brief §2, ADR-0020; v0.6.0 ADR-0030; v0.7.0 summed count). Two sources, both
 * always running: the HLS tracker and the Icecast source (fed by the shared `/admin/stats` poll,
 * icecast/icecastPoller.ts). The outputs the encoder is RUNNING (a fresh heartbeat, else the saved settings,
 * settings/activeOutputs.ts) decide what is counted: the published and served count and every ListenerSample minute
 * are the sum of the running outputs, with the split in `hlsListeners` / `icecastListeners` (listenerCounting.ts).
 *
 * HLS: a tailer following the rolling file Caddy writes its `.m3u8` access-log lines to (a tmpfs volume shared with the webserver -- Caddy's write is a local append, so the stream
 * never depends on the api, and there is no address for Caddy to resolve, so an api recreated onto a new IP keeps
 * counting), the 10-second reading that is published on `radio.control.listeners`, and the per-minute
 * ListenerSample upsert. All state is in memory: after an api restart the count starts from zero (the tailer starts
 * at the file's end), and the minute in progress is upserted from what the new process saw (a partial, undercounted
 * row). Single api instance.
 */

/** Where Caddy writes the playlist log (Caddyfile `log hls_listeners`); the `listener_log_v2` volume in both compose
 * files is mounted at this directory on the webserver (read-write) and the api (read-only). */
export const LISTENER_LOG_FILE = "/var/log/listeners/playlists.log";
/** How often the log file is polled for new lines. Well inside the 10 s reading and the 60 s window. */
export const LISTENER_LOG_POLL_MS = 1000;

let tracker = new ListenerTracker();
let icecastSource = new IcecastListenerSource();
let counting = new ListenerCounting({ hls: tracker, icecast: icecastSource });
/** The running outputs as of the last reading; the fallback when no fresh heartbeat says otherwise. */
let lastRunning: RunningOutputs = { hls: true, icecast: false };
let unsubscribeIcecast: (() => void) | null = null;
let tailer: LogFileTailer | null = null;
/**
 * True when the webserver cannot be writing the playlist log: its directory belongs to another uid than the one
 * this stack runs as, or its owner may not write it (a compose file older than 0.9.0 mounts that tmpfs root-owned,
 * and since 0.9.0 nothing runs as root to hand it over; the webserver then keeps serving without the shared log). HLS listeners are unknown
 * then, not zero: no live count for the history, and no minute rows while HLS runs.
 */
let hlsLogUnusable = false;
let pollTimer: NodeJS.Timeout | null = null;
let lastPollError: string | null = null;
let alignTimer: NodeJS.Timeout | null = null;
let intervalTimer: NodeJS.Timeout | null = null;
let running = false;
/** Bumped by every start and stop, so a start that was stopped while it awaited installs nothing. */
let generation = 0;

/** Feeds one or more newline-separated JSON log lines into the tracker. Never logs the line itself: it holds
 * client IPs and User-Agents. */
export function ingestLines(text: string, now: number = Date.now()): void {
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const hit = parsePlaylistHit(line);
    if (hit) tracker.record(hit, now);
  }
}

/** Feeds one Icecast `/admin/stats` poll result into the Icecast source (the poller calls this). */
export function ingestIcecastPoll(...args: Parameters<IcecastListenerSource["record"]>): void {
  icecastSource.record(...args);
}

/** The running outputs without waiting: a fresh heartbeat's, else the ones the last reading used. */
function runningNow(now: number): RunningOutputs {
  const heartbeat = getLatestHeartbeat();
  if (heartbeat && now - heartbeat.receivedAt <= HEARTBEAT_STALE_MS) {
    const { hls, icecast } = heartbeat.status.outputs;
    return { hls: hls.running, icecast: icecast.running };
  }
  return lastRunning;
}

/**
 * The live count of the running outputs, or null while one of them is unavailable (HLS: log file not followed;
 * Icecast: no good poll) -- a partial sum would undercount. No output running is a known zero.
 */
function availableCount(now: number): number | null {
  const running = runningNow(now);
  if (running.hls && (hlsLogUnusable || !tailer?.isFollowing())) return null;
  if (running.icecast && !icecastSource.isAvailable(now)) return null;
  return (running.hls ? tracker.activeCount(now) : 0) + (running.icecast ? icecastSource.activeCount(now) : 0);
}

/** The live count (GET /status/listeners): the running outputs summed, with the split. An output that is off, or
 * whose source is unavailable, reads 0. */
export function currentListeners(now: number = Date.now()): ListenerCountDTO {
  const running = runningNow(now);
  const hls = running.hls ? tracker.activeCount(now) : 0;
  const icecast = running.icecast ? icecastSource.activeCount(now) : 0;
  return { listeners: hls + icecast, hls, icecast, at: new Date(now).toISOString() };
}

async function persistSamples(samples: SplitMinuteSample[]): Promise<void> {
  for (const sample of samples) {
    await prisma.listenerSample.upsert({
      where: { at: sample.at },
      create: sample,
      update: {
        listeners: sample.listeners,
        peak: sample.peak,
        hlsListeners: sample.hlsListeners,
        icecastListeners: sample.icecastListeners,
      },
    });
  }
}

function outputsRunning(active: { hls: unknown; icecast: unknown }): RunningOutputs {
  return { hls: active.hls !== null, icecast: active.icecast !== null };
}

/** One 10-second reading: publish the summed count, write any finished minute. Never throws. `running` defaults to
 * the outputs the encoder runs (heartbeat, else saved settings). */
export async function listenerTick(now: number = Date.now(), running?: RunningOutputs): Promise<void> {
  const active = running ?? outputsRunning(await getActiveOutputs(now));
  lastRunning = active;
  const reading = counting.tick(now, active);
  if (isNatsConnected()) {
    try {
      publish(NATS_SUBJECTS.control.listeners, ListenersControlBroadcastSchema, {
        listeners: reading.listeners,
        hls: reading.hls,
        icecast: reading.icecast,
        at: reading.at.toISOString(),
      });
    } catch (err) {
      logger.warn({ err }, "[listeners] failed to publish the listener count");
    }
  }
  // A minute in which HLS ran but could not be counted is left out of the reports, not written as an undercount.
  // Judged per finished minute, not by this tick: HLS may have been switched on or off since.
  const countable = hlsLogUnusable
    ? reading.finished.filter((s) => !reading.finishedWithHls.includes(s.at.getTime()))
    : reading.finished;
  try {
    await persistSamples(countable);
  } catch (err) {
    logger.error({ err }, "[listeners] failed to write listener samples");
  }
}

/** Starts following the playlist log file, takes the Icecast poller's results (the poller itself is started in
 * index.ts) and the 10-second readings (aligned to :00/:10/...). Call once at bootstrap; resolves after the first
 * log poll. A missing file (webserver not up yet, volume not mounted) is retried every poll and leaves
 * listenersAtStart null meanwhile while HLS runs, never fatal; while Icecast runs a failed `/admin/stats` poll does the
 * same. */
export async function startListenerCollector(
  path: string = LISTENER_LOG_FILE,
  pollMs: number = LISTENER_LOG_POLL_MS,
  ownUid: number | undefined = process.getuid?.(),
): Promise<void> {
  if (running) return;
  running = true;
  const started = ++generation;
  const unusable = await logDirectoryIsUnusable(path, ownUid);
  // Stopped (shutdown) while the lookup ran: install nothing after the stop.
  if (started !== generation) return;
  hlsLogUnusable = unusable;
  if (hlsLogUnusable) {
    logger.warn(
      { path },
      "[listeners] the playlist log directory is not writable by this stack's user: HLS listeners are NOT counted. " +
        "The compose file is older than 0.9.0; take the current deploy/docker-compose.yml",
    );
  }
  const own = new LogFileTailer({ path, onLine: (line) => ingestLines(line) });
  tailer = own;
  unsubscribeIcecast = onIcecastPoll((poll, at) => ingestIcecastPoll(poll, at));
  setListenerCountProvider(() => availableCount(Date.now()));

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

/** Whether the webserver (the same uid as ours) cannot write the log's directory: it belongs to another uid, or its
 * owner has no write bit. The mode is read rather than tried, because the api mounts the volume read-only. Root
 * (the dev stack's api) and a platform without uids never say so; neither does a directory that is not there yet. */
async function logDirectoryIsUnusable(path: string, ownUid: number | undefined): Promise<boolean> {
  if (ownUid === undefined || ownUid === 0) return false;
  try {
    const dir = await stat(dirname(path));
    return dir.uid !== ownUid || (dir.mode & 0o200) === 0;
  } catch {
    return false;
  }
}

export function stopListenerCollector(): void {
  running = false;
  generation++;
  hlsLogUnusable = false;
  if (alignTimer) clearTimeout(alignTimer);
  if (intervalTimer) clearInterval(intervalTimer);
  if (pollTimer) clearTimeout(pollTimer);
  alignTimer = intervalTimer = pollTimer = null;
  void tailer?.close();
  tailer = null;
  unsubscribeIcecast?.();
  unsubscribeIcecast = null;
  setListenerCountProvider(() => null);
}

/** Test hook: fresh state (and an injectable salt). */
export function resetListenerState(newTracker: ListenerTracker = new ListenerTracker()): void {
  tracker = newTracker;
  icecastSource = new IcecastListenerSource();
  counting = new ListenerCounting({ hls: tracker, icecast: icecastSource });
  lastRunning = { hls: true, icecast: false };
}
