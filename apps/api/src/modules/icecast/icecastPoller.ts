import { LISTENER_READING_INTERVAL_MS } from "@spectado/shared-types";
import { pollIcecast, type IcecastPoll } from "./icecastClient.js";

/**
 * The api's one shared poll of Icecast's `/admin/stats` (v0.6.0, README "Listener counting"). It runs every
 * LISTENER_READING_INTERVAL_MS whichever outputs run and feeds two readers without doubling the request rate:
 * - the Icecast listener source (listeners/icecastListenerSource.ts), through `onIcecastPoll`;
 * - System Status, through `currentIcecastPoll`, which reuses a fresh result and only calls Icecast itself when
 *   the poller has nothing recent (not started, or its last poll is older than STATUS_MAX_AGE_MS).
 * Polls are single-flight: a status request arriving while a poll is in flight waits for that poll, and every call
 * is bounded by the client's request timeout, so a hung Icecast never blocks System Status for longer than that.
 *
 * Polls run POLL_OFFSET_MS after each :00/:10/... boundary, so the listener reading taken on the boundary sees a
 * count at most ~5 s old. With no admin password `pollIcecast` answers "not-configured" without any request.
 */

/** Offset of each poll from the 10-second boundary the listener readings are taken on. */
export const ICECAST_POLL_OFFSET_MS = 5000;
/** A cached poll older than this is not reused by System Status (two missed polls plus slack). */
export const STATUS_MAX_AGE_MS = 25_000;

export interface TimedIcecastPoll {
  poll: IcecastPoll;
  /** When the result arrived (ms). */
  at: number;
}

type PollListener = (poll: IcecastPoll, at: number) => void;

let latest: TimedIcecastPoll | null = null;
let inFlight: Promise<TimedIcecastPoll> | null = null;
let timer: NodeJS.Timeout | null = null;
let running = false;
const listeners = new Set<PollListener>();
let pollImpl: () => Promise<IcecastPoll> = () => pollIcecast();
let clock: () => number = () => Date.now();

/** Called with every poll result (scheduled or on demand). Returns an unsubscribe function. */
export function onIcecastPoll(listener: PollListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** One poll, shared with any already in flight. Never rejects. */
export function pollIcecastNow(): Promise<TimedIcecastPoll> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    let poll: IcecastPoll;
    try {
      poll = await pollImpl();
    } catch (err) {
      poll = { state: "unreachable", error: err instanceof Error ? err.message : "unknown error" };
    }
    const result = { poll, at: clock() };
    latest = result;
    for (const listener of listeners) {
      try {
        listener(poll, result.at);
      } catch {
        // A reader's bug must not stop the others or the poller.
      }
    }
    return result;
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** For System Status: the poller's latest result when it is fresh, otherwise a poll now. */
export async function currentIcecastPoll(now: number = clock()): Promise<IcecastPoll> {
  if (latest && now - latest.at <= STATUS_MAX_AGE_MS) return latest.poll;
  return (await pollIcecastNow()).poll;
}

function delayToNextPoll(now: number): number {
  const phase = (now - ICECAST_POLL_OFFSET_MS) % LISTENER_READING_INTERVAL_MS;
  return LISTENER_READING_INTERVAL_MS - (phase < 0 ? phase + LISTENER_READING_INTERVAL_MS : phase);
}

/** Starts the scheduled polls; the first one runs at once. Call once at bootstrap. */
export function startIcecastPoller(): void {
  if (running) return;
  running = true;
  const schedule = () => {
    if (!running) return;
    timer = setTimeout(() => {
      timer = null;
      void pollIcecastNow().finally(schedule);
    }, delayToNextPoll(clock()));
  };
  void pollIcecastNow().finally(schedule);
}

export function stopIcecastPoller(): void {
  running = false;
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Test hook: fresh state, an injectable poll and clock. */
export function resetIcecastPoller(
  impl: () => Promise<IcecastPoll> = () => pollIcecast(),
  now: () => number = () => Date.now(),
): void {
  stopIcecastPoller();
  latest = null;
  inFlight = null;
  listeners.clear();
  pollImpl = impl;
  clock = now;
}
