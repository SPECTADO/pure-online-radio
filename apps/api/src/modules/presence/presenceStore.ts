import { prisma } from "@spectado/database";
import {
  effectivePermissions,
  NATS_SUBJECTS,
  PRESENCE_MAX_TABS_PER_USER,
  PRESENCE_TTL_SECONDS,
  PresenceControlBroadcastSchema,
  PresenceMicReadySchema,
  strongestMicReady,
  type PresenceMicReady,
  type PresenceSnapshotDTO,
  type PresenceUserDTO,
} from "@spectado/shared-types";
import { logger } from "../../logger.js";
import { publish } from "../../nats/client.js";
import { redis } from "../../redis/client.js";

/**
 * Presence (brief §3, amendment 12). One Redis entry per panel tab:
 *
 *   presence:tab:<userId>:<tabId>   JSON {micReady}, EX PRESENCE_TTL_SECONDS (refreshed by every heartbeat)
 *   presence:index                  ZSET, member "<userId>:<tabId>", score = expiry time (epoch ms)
 *
 * The index is what the snapshot is built from (no KEYS/SCAN); the per-tab key holds the tab's state and expires
 * by itself, so a tab whose key is gone counts as gone even before the sweeper trims the index. Snapshots carry
 * the user's CURRENT name/role/permissions from the DB (never the JWT), and inactive users are left out.
 * The browser cannot publish on NATS (shared subscribe-only credential), which is why presence is an HTTP
 * heartbeat at all. Single api instance: the "last published" signature lives in memory.
 */
export const PRESENCE_INDEX_KEY = "presence:index";
const TAB_KEY_PREFIX = "presence:tab:";

function tabKey(member: string): string {
  return `${TAB_KEY_PREFIX}${member}`;
}

function memberOf(userId: string, tabId: string): string {
  // cuid user ids contain no ':' and tab ids are [A-Za-z0-9_-] (PresenceTabIdSchema).
  return `${userId}:${tabId}`;
}

function userIdOf(member: string): string {
  return member.slice(0, member.indexOf(":"));
}

function parseMicReady(raw: string | null): PresenceMicReady | null {
  if (raw === null) return null;
  try {
    const parsed = PresenceMicReadySchema.safeParse((JSON.parse(raw) as { micReady?: unknown }).micReady);
    return parsed.success ? parsed.data : "off";
  } catch {
    return "off";
  }
}

/** Thrown by recordHeartbeat when a NEW tab would exceed PRESENCE_MAX_TABS_PER_USER (the route answers 429). */
export class PresenceTabLimitError extends Error {
  constructor() {
    super(`at most ${PRESENCE_MAX_TABS_PER_USER} open panel tabs per user`);
    this.name = "PresenceTabLimitError";
  }
}

/** Live (unexpired) index members of one user. */
async function liveMembersOf(userId: string, now: number): Promise<string[]> {
  await redis.zremrangebyscore(PRESENCE_INDEX_KEY, "-inf", now);
  return (await redis.zrange(PRESENCE_INDEX_KEY, 0, -1)).filter((m) => userIdOf(m) === userId);
}

/**
 * Records a heartbeat of one tab and refreshes its expiry. Returns true when the tab is new or its Mic ready state
 * changed, i.e. when the snapshot needs publishing now rather than at the next sweep. A new tab beyond
 * PRESENCE_MAX_TABS_PER_USER throws PresenceTabLimitError (best effort: not atomic, so concurrent first beats can
 * overshoot by the number of requests in flight).
 */
export async function recordHeartbeat(
  userId: string,
  tabId: string,
  micReady: PresenceMicReady,
  now: number = Date.now(),
): Promise<boolean> {
  const member = memberOf(userId, tabId);
  const previous = parseMicReady(await redis.get(tabKey(member)));
  if (previous === null) {
    const others = (await liveMembersOf(userId, now)).filter((m) => m !== member);
    if (others.length >= PRESENCE_MAX_TABS_PER_USER) throw new PresenceTabLimitError();
  }
  await redis.set(tabKey(member), JSON.stringify({ micReady }), "EX", PRESENCE_TTL_SECONDS);
  await redis.zadd(PRESENCE_INDEX_KEY, now + PRESENCE_TTL_SECONDS * 1000, member);
  return previous !== micReady;
}

/**
 * Closes the race between a heartbeat that passed requireAuth and a revocation (session-version bump, deactivation)
 * whose dropUserPresence ran before the heartbeat's Redis write: called AFTER the write, it re-reads the user and,
 * if the session the heartbeat was authorized with is no longer current, removes the tab again and returns false.
 * Either the revocation's drop ran after the write (and removed it), or this read runs after the revocation's DB
 * write (dropUserPresence always follows it) and sees it.
 */
export async function confirmHeartbeatSession(userId: string, tabId: string, sessionVersion: number): Promise<boolean> {
  const row = await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, sessionVersion: true } });
  if (row && row.isActive && row.sessionVersion === sessionVersion) return true;
  await removeTab(userId, tabId);
  return false;
}

/** A tab closed (pagehide) or logged out. Returns true when it was present. */
export async function removeTab(userId: string, tabId: string): Promise<boolean> {
  const member = memberOf(userId, tabId);
  const [deleted, removed] = await Promise.all([redis.del(tabKey(member)), redis.zrem(PRESENCE_INDEX_KEY, member)]);
  return deleted + removed > 0;
}

/** Every tab of a user (deactivation, "log out everywhere"; amendment 12). Returns true when any was present. */
export async function removeUserPresence(userId: string): Promise<boolean> {
  const members = (await redis.zrange(PRESENCE_INDEX_KEY, 0, -1)).filter((m) => userIdOf(m) === userId);
  if (members.length === 0) return false;
  await redis.del(...members.map(tabKey));
  await redis.zrem(PRESENCE_INDEX_KEY, ...members);
  return true;
}

/** Drops expired tabs from the index and builds the current snapshot. */
export async function buildPresenceSnapshot(now: number = Date.now()): Promise<PresenceSnapshotDTO> {
  await redis.zremrangebyscore(PRESENCE_INDEX_KEY, "-inf", now);
  const members = await redis.zrange(PRESENCE_INDEX_KEY, 0, -1);
  const ts = new Date(now).toISOString();
  if (members.length === 0) return { ts, users: [] };

  const values = await redis.mget(...members.map(tabKey));
  const tabsByUser = new Map<string, PresenceMicReady[]>();
  const vanished: string[] = [];
  members.forEach((member, i) => {
    const micReady = parseMicReady(values[i] ?? null);
    if (micReady === null) {
      // Key already expired (e.g. clock skew between api and Redis): gone.
      vanished.push(member);
      return;
    }
    const userId = userIdOf(member);
    const list = tabsByUser.get(userId) ?? [];
    list.push(micReady);
    tabsByUser.set(userId, list);
  });
  if (vanished.length > 0) await redis.zrem(PRESENCE_INDEX_KEY, ...vanished);
  if (tabsByUser.size === 0) return { ts, users: [] };

  const rows = await prisma.user.findMany({
    where: { id: { in: [...tabsByUser.keys()] }, isActive: true },
    select: { id: true, username: true, displayName: true, role: true, permissions: true },
  });
  const users: PresenceUserDTO[] = rows.map((row) => {
    const held = new Set(effectivePermissions(row.role, row.permissions));
    const tabs = tabsByUser.get(row.id) ?? [];
    return {
      userId: row.id,
      username: row.username,
      displayName: row.displayName,
      role: row.role,
      canControl: {
        playout: held.has("playout.control"),
        queue: held.has("queue.manage"),
        live: held.has("live.broadcast"),
      },
      tabs: tabs.length,
      micReady: strongestMicReady(tabs),
    };
  });
  users.sort((a, b) => (a.displayName ?? a.username).localeCompare(b.displayName ?? b.username) || a.userId.localeCompare(b.userId));
  return { ts, users };
}

let lastPublishedSignature: string | null = null;
let publishChain: Promise<unknown> = Promise.resolve();

/**
 * Builds the snapshot and publishes it on `radio.control.presence` if it differs from the last one published
 * (the `ts` is not compared). Serialized, so two concurrent triggers can't publish out of order. Never throws: a
 * failure is logged and retried by the next sweep (the signature is only remembered after a successful publish).
 */
export function publishPresenceIfChanged(now?: number): Promise<void> {
  const run = publishChain.then(async () => {
    try {
      const snapshot = await buildPresenceSnapshot(now);
      const signature = JSON.stringify(snapshot.users);
      if (signature === lastPublishedSignature) return;
      publish(NATS_SUBJECTS.control.presence, PresenceControlBroadcastSchema, snapshot);
      lastPublishedSignature = signature;
    } catch (err) {
      logger.warn({ err }, "[presence] failed to publish the presence snapshot");
    }
  });
  publishChain = run;
  return run;
}

/** Scheduler task (every PRESENCE_SWEEP_MS): expire stale tabs and publish if anything changed -- including a
 * user's name, role or permissions, which the snapshot reads from the DB. */
export function sweepPresence(now: Date): Promise<void> {
  return publishPresenceIfChanged(now.getTime());
}

/** Removes every tab of `userId` and publishes the result. Never throws (callers are user-management writes). */
export async function dropUserPresence(userId: string): Promise<void> {
  try {
    if (await removeUserPresence(userId)) await publishPresenceIfChanged();
  } catch (err) {
    logger.warn({ err, userId }, "[presence] failed to remove a user's presence");
  }
}

/** Test hook. */
export function resetPresencePublishState(): void {
  lastPublishedSignature = null;
  publishChain = Promise.resolve();
}
