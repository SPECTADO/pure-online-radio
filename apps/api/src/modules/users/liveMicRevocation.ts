import { prisma } from "@spectado/database";
import { effectivePermissions, type LiveSessionInfo } from "@spectado/shared-types";
import { logger } from "../../logger.js";
import { publishLiveStopCommand } from "../../nats/publishers.js";
import { getLiveSessions, onNewLiveSession } from "../liveMic/liveMicSessionState.js";

/** How often every mirrored live session is checked against its owner again (see startLiveMicRevocationGuard). */
export const LIVE_MIC_REVOCATION_SWEEP_MS = 15_000;

/**
 * The durable check behind every live-mic revocation. users.routes.ts and stopLiveSessionsOf stop sessions when a
 * user is revoked, but only the ones the api knows of at that moment (its mirror of the encoder state and its
 * issuance map, both in memory), and a stop can be lost (NATS, an api restart). So every session the encoder
 * reports is checked against the database: the session is stopped when its owner is gone, inactive, no longer
 * has `live.broadcast`, or has a different sessionVersion than the one that authorized the session (log out
 * everywhere, a password change or reset since). A session without a user id, or without a reported
 * sessionVersion (older encoder or api), is checked for the first three only. Best effort: errors are logged.
 */
type Owner = { isActive: boolean; role: Parameters<typeof effectivePermissions>[0]; permissions: string[]; sessionVersion: number };

function revocationReason(session: LiveSessionInfo, owner: Owner | null): string | null {
  if (!owner) return "the user no longer exists";
  if (!owner.isActive) return "the user is inactive";
  if (!effectivePermissions(owner.role, owner.permissions).includes("live.broadcast")) return "the user may no longer broadcast";
  if (session.sessionVersion != null && session.sessionVersion !== owner.sessionVersion) return "the user's sessions were revoked";
  return null;
}

async function stopRevoked(session: LiveSessionInfo, reason: string): Promise<void> {
  logger.warn({ sessionId: session.sessionId, userId: session.userId, reason }, "[users] stopping the live session of a revoked user");
  await publishLiveStopCommand({ sessionId: session.sessionId, userId: null });
}

export async function stopIfOwnerRevoked(session: LiveSessionInfo): Promise<boolean> {
  if (!session.userId || session.state === "ending") return false;
  try {
    const owner = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { isActive: true, role: true, permissions: true, sessionVersion: true },
    });
    const reason = revocationReason(session, owner);
    if (!reason) return false;
    await stopRevoked(session, reason);
    return true;
  } catch (err) {
    logger.warn({ err, sessionId: session.sessionId }, "[users] could not check the owner of a live session");
    return false;
  }
}

/** Checks every session the encoder reports (one query); returns how many were sent a stop. A stop that got lost
 * is sent again on the next sweep, as long as the encoder still reports the session. */
export async function sweepLiveSessions(): Promise<number> {
  const sessions = getLiveSessions().filter((s) => s.userId && s.state !== "ending");
  if (sessions.length === 0) return 0;
  let owners: Map<string, Owner>;
  try {
    const rows = await prisma.user.findMany({
      where: { id: { in: [...new Set(sessions.map((s) => s.userId!))] } },
      select: { id: true, isActive: true, role: true, permissions: true, sessionVersion: true },
    });
    owners = new Map(rows.map((r) => [r.id, r]));
  } catch (err) {
    logger.warn({ err }, "[users] could not check the owners of the live sessions");
    return 0;
  }
  let stopped = 0;
  for (const session of sessions) {
    const reason = revocationReason(session, owners.get(session.userId!) ?? null);
    if (!reason) continue;
    try {
      await stopRevoked(session, reason);
      stopped++;
    } catch (err) {
      logger.warn({ err, sessionId: session.sessionId }, "[users] could not stop the live session of a revoked user");
    }
  }
  return stopped;
}

/** Checks a session as soon as the mirror learns of it, and every session again every LIVE_MIC_REVOCATION_SWEEP_MS. */
export function startLiveMicRevocationGuard(sweepMs: number = LIVE_MIC_REVOCATION_SWEEP_MS): () => void {
  const off = onNewLiveSession((session) => void stopIfOwnerRevoked(session));
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void sweepLiveSessions().finally(() => {
      running = false;
    });
  }, sweepMs);
  timer.unref?.();
  return () => {
    off();
    clearInterval(timer);
  };
}
