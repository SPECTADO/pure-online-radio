import { logger } from "../../logger.js";
import { publishLiveStopCommand } from "../../nats/publishers.js";
import { liveSessionIdsOf } from "./liveMicSessionState.js";

/**
 * Stops every live-mic session of `userId`: the ones the encoder reports and the ones this api issued that may
 * still be starting (the issuance map, brief amendment 6). Called when the user may no longer broadcast
 * (deactivation, `live.broadcast` taken away) and, since 0.8.1, whenever all of the user's sessions are revoked
 * (log out everywhere, a password change or reset): the mic websocket has its own bearer token, which the session
 * version does not reach, so without this a stolen session stayed on air for up to its 6 h lifetime.
 * Best effort: a failure is logged, the change itself already committed. A start still in flight that the encoder
 * only reports later is caught by users/liveMicRevocation.ts (for a user who may no longer broadcast).
 */
export async function stopLiveSessionsOf(userId: string, actorId: string | null): Promise<void> {
  for (const sessionId of liveSessionIdsOf(userId)) {
    try {
      await publishLiveStopCommand({ sessionId, userId: actorId });
    } catch (err) {
      logger.warn({ err, userId, sessionId }, "[liveMic] could not stop the live-mic session of a revoked user");
    }
  }
}
