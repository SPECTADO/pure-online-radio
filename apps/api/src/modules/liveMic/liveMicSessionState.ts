import {
  HEARTBEAT_STALE_MS,
  type CommandAckStatus,
  type LiveSessionInfo,
  type LiveStateSnapshot,
} from "@spectado/shared-types";
import { logger } from "../../logger.js";

/**
 * The api's mirror of the encoder's live-mic state. The encoder is the only authority on whether a
 * broadcast is on air; this module remembers the last `live.state` / heartbeat snapshot it received, so it
 * adopts whatever is on air after an api restart (the next heartbeat repopulates it) and never guesses a
 * session's lifetime from wall-clock time. In-process memory is enough: docker-compose.yml runs a single `api`
 * instance.
 *
 * The only time-based rule is encoder liveness: if no snapshot has arrived for HEARTBEAT_STALE_MS (the same
 * threshold GET /status uses to call the encoder offline), the encoder is presumed down and nothing it last
 * reported can still be on air, so the session reads as null.
 */
let snapshot: LiveStateSnapshot | null = null;
/** Encoder timestamp (ms) of the snapshot held, used to drop out-of-order deliveries. */
let snapshotTs = 0;
/** Local receipt time (ms) of the last accepted snapshot, for the liveness rule above. */
let receivedAtMs = 0;

/**
 * An older encoder timestamp than the one held is only treated as a reordered delivery when it is this close
 * to it; a bigger step backwards means the encoder's clock was adjusted, and refusing every snapshot until the
 * clock caught up would freeze the mirror.
 */
const MAX_REORDER_MS = 60_000;

export type LiveStartOutcome =
  | { kind: "reported" }
  | { kind: "rejected"; error: string }
  | { kind: "timeout" };

interface StartWaiter {
  sessionId: string;
  commandId: string;
  settle: (outcome: LiveStartOutcome) => void;
}
const waiters = new Set<StartWaiter>();
/** Called after every accepted snapshot (see waitForBlockingLiveSession). */
const snapshotListeners = new Set<() => void>();

/** Applies a snapshot from `live.state` or a heartbeat. Reordered (older) snapshots are ignored. */
export function applyLiveSnapshot(next: LiveStateSnapshot, ts: string): void {
  const tsMs = Date.parse(ts);
  if (Number.isFinite(tsMs)) {
    if (tsMs < snapshotTs && snapshotTs - tsMs <= MAX_REORDER_MS) return;
    snapshotTs = tsMs;
  }
  const prevId = snapshot?.session?.sessionId ?? null;
  const nextId = next.session?.sessionId ?? null;
  snapshot = next;
  receivedAtMs = Date.now();
  if (prevId !== nextId) {
    logger.info({ sessionId: nextId, previous: prevId, state: next.session?.state }, "[live-mic] encoder session changed");
  }
  for (const listener of [...snapshotListeners]) listener();
  if (nextId === null) return;
  for (const w of [...waiters]) {
    if (w.sessionId === nextId) w.settle({ kind: "reported" });
  }
}

/** Feeds a CommandAck from the encoder: a refused `live.start` settles its pending start immediately. */
export function applyCommandAck(ack: CommandAckStatus): void {
  if (ack.ok) return; // success is confirmed by the session appearing in live.state, not by the ack
  for (const w of [...waiters]) {
    if (w.commandId === ack.commandId) w.settle({ kind: "rejected", error: ack.error ?? "rejected by the encoder" });
  }
}

function isFresh(): boolean {
  return snapshot !== null && Date.now() - receivedAtMs <= HEARTBEAT_STALE_MS;
}

/** The mirrored snapshot, or null if the encoder has not reported recently. */
export function getLiveSnapshot(): LiveStateSnapshot | null {
  return isFresh() ? snapshot : null;
}

/** The session the encoder currently reports (any state, including `ending`), or null. */
export function getActiveLiveSession(): LiveSessionInfo | null {
  return getLiveSnapshot()?.session ?? null;
}

/**
 * The session that blocks a new start: like getActiveLiveSession, but a session that is `ending` (draining
 * its last buffered audio) does not count -- the encoder accepts a new start then and fades the old one out.
 */
export function getBlockingLiveSession(): LiveSessionInfo | null {
  const s = getActiveLiveSession();
  return s && s.state !== "ending" ? s : null;
}

/**
 * The blocking session, waiting up to `timeoutMs` for a snapshot that reports one. Used after the encoder refused
 * a start because a session is active: it publishes its live.state just before that ack, but the two arrive on
 * different subjects, so the state may land a moment after the ack.
 */
export function waitForBlockingLiveSession(timeoutMs: number): Promise<LiveSessionInfo | null> {
  const now = getBlockingLiveSession();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = (value: LiveSessionInfo | null) => {
      clearTimeout(timer);
      snapshotListeners.delete(listener);
      resolve(value);
    };
    const listener = () => {
      const s = getBlockingLiveSession();
      if (s) done(s);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    snapshotListeners.add(listener);
  });
}

export interface PendingLiveStart {
  /** Settles with the first of: the encoder reports the session, the encoder refuses the command, timeout. */
  readonly outcome: Promise<LiveStartOutcome>;
  /** Abandons the wait (e.g. the publish itself failed); `outcome` then settles as a timeout. */
  cancel(): void;
}

/**
 * Starts waiting for the encoder's answer to a `live.start`. Call it BEFORE publishing the command so a
 * report or ack that arrives while the publish is still being audited cannot be missed.
 */
export function awaitLiveStart(sessionId: string, commandId: string, timeoutMs: number): PendingLiveStart {
  let settle!: (outcome: LiveStartOutcome) => void;
  const outcome = new Promise<LiveStartOutcome>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => settle({ kind: "timeout" }), timeoutMs);
    settle = (o) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      waiters.delete(waiter);
      resolve(o);
    };
  });
  const waiter: StartWaiter = { sessionId, commandId, settle };
  waiters.add(waiter);
  if (snapshot?.session?.sessionId === sessionId) settle({ kind: "reported" });
  return { outcome, cancel: () => settle({ kind: "timeout" }) };
}

/** Test helper: forget everything and settle any pending waits as timeouts. */
export function resetLiveMicState(): void {
  snapshot = null;
  snapshotTs = 0;
  receivedAtMs = 0;
  for (const w of [...waiters]) w.settle({ kind: "timeout" });
  waiters.clear();
}
