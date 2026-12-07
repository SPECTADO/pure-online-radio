import { prisma } from "@spectado/database";
import { effectivePermissions, type LiveSessionInfo } from "@spectado/shared-types";
import { logger } from "../../logger.js";
import { publishLiveStopCommand } from "../../nats/publishers.js";
import { onNewLiveSession } from "../liveMic/liveMicSessionState.js";

/**
 * Closes the gap left by users.routes.ts's stop-on-revoke, which only sees sessions already in the api's
 * mirror of the encoder state: a session whose start was still being confirmed when its user was
 * deactivated (or lost `live.broadcast`), and any session on air while the mirror was empty (just after an
 * api restart). Whenever the mirror learns of a new session, the owner is re-read from the database and the
 * session is stopped if they may no longer broadcast. A session without a user id (pre-0.4.0 encoder
 * command) is left alone. Best effort: errors are logged. Complements stopLiveSessionsOf, which also covers
 * sessions this api issued (its sessionId -> userId map, brief amendment 6) but cannot stop a start the encoder
 * has not received yet -- the encoder ignores a stop for a session it does not know.
 */
export async function stopIfOwnerRevoked(session: LiveSessionInfo): Promise<boolean> {
  if (!session.userId || session.state === "ending") return false;
  try {
    const user = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { isActive: true, role: true, permissions: true },
    });
    const mayBroadcast =
      !!user && user.isActive && effectivePermissions(user.role, user.permissions).includes("live.broadcast");
    if (mayBroadcast) return false;
    logger.warn({ sessionId: session.sessionId, userId: session.userId }, "[users] stopping the live session of a revoked user");
    await publishLiveStopCommand({ sessionId: session.sessionId, userId: null });
    return true;
  } catch (err) {
    logger.warn({ err, sessionId: session.sessionId }, "[users] could not check the owner of a live session");
    return false;
  }
}

export function startLiveMicRevocationGuard(): () => void {
  return onNewLiveSession((session) => void stopIfOwnerRevoked(session));
}
