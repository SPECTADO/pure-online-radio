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
 * Several presenters can be on air at once (v0.4.0): the snapshot holds `sessions[]`. A pre-0.4.0 encoder's
 * single `session` is upgraded to a one-element list by the shared schema, so nothing here reads `session`.
 *
 * The only time-based rule is encoder liveness: if no snapshot has arrived for HEARTBEAT_STALE_MS (the same
 * threshold GET /status uses to call the encoder offline), the encoder is presumed down and nothing it last
 * reported can still be on air, so the session list reads as empty.
 *
 * Separately, the api keeps its OWN `sessionId -> userId` map from issuance (POST /live-mic/session, brief
 * amendment 6): ownership checks use it first, so they do not depend on the encoder having reported the session
 * yet. It is in memory too (lost on an api restart, when the mirrored `userId` -- which this api put into the
 * live.start command itself -- is the fallback).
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
/** Called once per session id the mirror sees for the first time (see onNewLiveSession). */
const newSessionListeners = new Set<(session: LiveSessionInfo) => void>();

/**
 * Registers `listener` for every session the mirror newly learns of: a fresh start, and -- after an api
 * restart -- whatever the first snapshot reports as already on air. Used to re-check that the session's
 * user may still broadcast (users/liveMicRevocation.ts). Returns an unsubscribe function.
 */
export function onNewLiveSession(listener: (session: LiveSessionInfo) => void): () => void {
  newSessionListeners.add(listener);
  return () => newSessionListeners.delete(listener);
}

/** Applies a snapshot from `live.state` or a heartbeat. Reordered (older) snapshots are ignored. */
export function applyLiveSnapshot(next: LiveStateSnapshot, ts: string): void {
  const tsMs = Date.parse(ts);
  if (Number.isFinite(tsMs)) {
    if (tsMs < snapshotTs && snapshotTs - tsMs <= MAX_REORDER_MS) return;
    snapshotTs = tsMs;
  }
  const prevIds = new Set((snapshot?.sessions ?? []).map((s) => s.sessionId));
  const nextIds = new Set(next.sessions.map((s) => s.sessionId));
  snapshot = next;
  receivedAtMs = Date.now();
  const changed = prevIds.size !== nextIds.size || [...nextIds].some((id) => !prevIds.has(id));
  if (changed) {
    logger.info(
      { sessions: next.sessions.map((s) => ({ sessionId: s.sessionId, userId: s.userId, state: s.state })), previous: [...prevIds] },
      "[live-mic] encoder sessions changed",
    );
  }
  for (const listener of [...snapshotListeners]) listener();
  for (const session of next.sessions) {
    if (prevIds.has(session.sessionId)) continue;
    for (const listener of [...newSessionListeners]) listener(session);
  }
  for (const w of [...waiters]) {
    if (nextIds.has(w.sessionId)) w.settle({ kind: "reported" });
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

/** Every session the encoder currently reports (any state, including `ending`), oldest first. */
export function getLiveSessions(): LiveSessionInfo[] {
  return getLiveSnapshot()?.sessions ?? [];
}

/**
 * The sessions on air: like getLiveSessions, but without the ones that are `ending` (draining their last buffered
 * audio) -- those count neither toward LIVE_MIC_MAX_SESSIONS nor as "on air".
 */
export function getOnAirLiveSessions(): LiveSessionInfo[] {
  return getLiveSessions().filter((s) => s.state !== "ending");
}

/** The reported session with this id (any state), or null. */
export function getLiveSession(sessionId: string): LiveSessionInfo | null {
  return getLiveSessions().find((s) => s.sessionId === sessionId) ?? null;
}

/**
 * The on-air sessions, waiting up to `timeoutMs` for a snapshot that reports at least `minCount` of them. Used after
 * the encoder refused a start because the cap is reached: it publishes its live.state just before that ack, but the
 * two arrive on different subjects, so the state may land a moment after the ack. Resolves with whatever is known
 * at the timeout.
 */
export function waitForOnAirLiveSessions(minCount: number, timeoutMs: number): Promise<LiveSessionInfo[]> {
  const now = getOnAirLiveSessions();
  if (now.length >= minCount) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      snapshotListeners.delete(listener);
      resolve(getOnAirLiveSessions());
    };
    const listener = () => {
      if (getOnAirLiveSessions().length >= minCount) done();
    };
    const timer = setTimeout(done, timeoutMs);
    snapshotListeners.add(listener);
  });
}

// --- the api's own issuance map (brief amendment 6) ---

interface IssuedSession {
  userId: string | null;
  expiresAtMs: number;
}
const issued = new Map<string, IssuedSession>();

/** Records who a session was issued to. Called by POST /live-mic/session BEFORE the live.start is published. */
export function rememberIssuedLiveSession(sessionId: string, userId: string | null, expiresAtMs: number): void {
  const now = Date.now();
  for (const [id, entry] of issued) if (entry.expiresAtMs <= now) issued.delete(id);
  issued.set(sessionId, { userId, expiresAtMs });
}

/** Forgets an issued session that never went on air (the encoder refused it). */
export function forgetIssuedLiveSession(sessionId: string): void {
  issued.delete(sessionId);
}

/**
 * Who owns `sessionId`: the api's own issuance record first, else the userId the encoder reports for it (it came
 * from this api's live.start in the first place). `undefined` when neither knows the session.
 */
export function liveSessionOwner(sessionId: string): string | null | undefined {
  const entry = issued.get(sessionId);
  if (entry && entry.expiresAtMs > Date.now()) return entry.userId;
  const reported = getLiveSession(sessionId);
  return reported ? reported.userId : undefined;
}

/**
 * Session ids issued to `userId` that may still be (or soon become) on air: the reported ones that are not `ending`
 * plus unexpired issued ones the encoder has not reported as ending. Used to stop a revoked user's sessions,
 * including one whose start is still being confirmed.
 */
export function liveSessionIdsOf(userId: string): string[] {
  const ids = new Set<string>();
  for (const s of getOnAirLiveSessions()) if (s.userId === userId) ids.add(s.sessionId);
  const now = Date.now();
  for (const [id, entry] of issued) {
    if (entry.userId !== userId || entry.expiresAtMs <= now) continue;
    const reported = getLiveSession(id);
    if (reported?.state === "ending") continue;
    ids.add(id);
  }
  return [...ids];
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
  if (snapshot?.sessions.some((s) => s.sessionId === sessionId)) settle({ kind: "reported" });
  return { outcome, cancel: () => settle({ kind: "timeout" }) };
}

/** Test helper: forget everything and settle any pending waits as timeouts. */
export function resetLiveMicState(): void {
  snapshot = null;
  snapshotTs = 0;
  receivedAtMs = 0;
  issued.clear();
  for (const w of [...waiters]) w.settle({ kind: "timeout" });
  waiters.clear();
}
