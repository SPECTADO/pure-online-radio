import { randomBytes, randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { prisma } from "@spectado/database";
import {
  LIVE_MIC_DEFAULT_MUSIC_VOLUME,
  LIVE_MIC_MAX_SESSIONS,
  LIVE_MIC_SESSION_TTL_MS,
  LIVE_MIC_START_CAP_REACHED_ERROR,
  LiveMicConflictSchema,
  LiveMicMusicVolumeRequestSchema,
  LiveMicSessionSchema,
  LiveMicStartRequestSchema,
  LiveMicStateSchema,
  type LiveMicConflictDTO,
  type LiveMicSessionDTO,
  type LiveMicStateDTO,
  type LiveSessionInfo,
} from "@spectado/shared-types";
import { logger } from "../../logger.js";
import {
  publishLiveMusicVolumeCommand,
  publishLiveStartCommand,
  publishLiveStopCommand,
} from "../../nats/publishers.js";
import { ensureStationSettings } from "../settings/stationSettings.js";
import {
  awaitLiveStart,
  forgetIssuedLiveSession,
  getLiveSession,
  getLiveSessions,
  getLiveSnapshot,
  getOnAirLiveSessions,
  liveSessionOwner,
  rememberIssuedLiveSession,
  waitForOnAirLiveSessions,
} from "./liveMicSessionState.js";
import { rememberPersistedMusicVolume } from "./musicVolumeSync.js";
import { can, ensurePermission } from "../../middleware/auth.js";
import { allow, authOnly } from "../../middleware/routeAccess.js";

export const liveMicRoutes = Router();

/** How long POST /session waits for the encoder to report the new session before giving up. */
export const SESSION_CONFIRM_TIMEOUT_MS = 3_000;
/** After a "cap reached" refusal, how long to wait for the live.state the encoder sends with it. */
const REFUSAL_STATE_WAIT_MS = 1_000;

/** Persisted music level, falling back to the default if the settings row can't be read. */
async function readMusicVolume(): Promise<number> {
  try {
    return (await ensureStationSettings()).liveMusicVolume;
  } catch (err) {
    logger.warn({ err }, "[live-mic] could not read persisted music volume");
    return getLiveSnapshot()?.musicVolume ?? LIVE_MIC_DEFAULT_MUSIC_VOLUME;
  }
}

function conflictSession(s: LiveSessionInfo) {
  return { sessionId: s.sessionId, userId: s.userId, userName: s.userName, startedAt: s.startedAt };
}

/** 409 body: the cap is reached (every on-air session listed, so the panel can offer to replace one). */
function capReachedBody(sessions: LiveSessionInfo[]): LiveMicConflictDTO {
  const list = sessions.map(conflictSession);
  return LiveMicConflictSchema.parse({
    error:
      list.length > 0
        ? `${list.length} presenters are already on air (${list.map((s) => s.userName).join(", ")}); the limit is ${LIVE_MIC_MAX_SESSIONS}`
        : "the live mic session limit is reached",
    reason: "capReached",
    max: LIVE_MIC_MAX_SESSIONS,
    sessions: list,
  });
}

/**
 * Ownership rule (ADR-0014, brief amendment 6): every live-mic write needs live.broadcast (route guard); acting on a
 * session that belongs to SOMEONE ELSE (stop it, replace it) also needs live.manageOthers. The owner comes from
 * the api's own issuance map, else from the userId the encoder reports (which this api put into the live.start
 * command). A session nobody knows the owner of counts as someone else's (fail closed).
 */
function isOwnSession(req: Request, sessionId: string): boolean {
  const owner = liveSessionOwner(sessionId);
  return owner !== undefined && owner !== null && owner === req.user?.id;
}

/** Sends the 403 and returns false when `req.user` may not act on `sessionId`. */
function mayActOnSession(req: Request, res: Response, sessionId: string): boolean {
  if (isOwnSession(req, sessionId) || can(req.user, "live.manageOthers")) return true;
  return ensurePermission(req, res, "live.manageOthers");
}

// Start requests are serialized so two near-simultaneous clicks can't both pass the cap check before the encoder
// has reported the first session.
let startQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = startQueue.then(fn, fn);
  startQueue = run.catch(() => undefined);
  return run;
}

liveMicRoutes.get("/state", authOnly(), async (_req, res, next) => {
  try {
    const body: LiveMicStateDTO = {
      sessions: getLiveSessions(),
      musicVolume: await readMusicVolume(),
    };
    res.json(LiveMicStateSchema.parse(body));
  } catch (err) {
    next(err);
  }
});

/**
 * Starts a session for the caller. Several presenters may be on air at once (LIVE_MIC_MAX_SESSIONS), one session per
 * user: the caller's own session on air (another tab or device) is replaced by the encoder without any flag. When
 * the cap is reached by others, the answer is 409 `capReached` listing them, unless `replaceSessionId` names one
 * to end -- someone else's needs live.manageOthers.
 */
liveMicRoutes.post("/session", allow("live.broadcast"), async (req, res, next) => {
  const parsed = LiveMicStartRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request body", issues: parsed.error.issues });
    return;
  }
  const replaceSessionId = parsed.data.replaceSessionId ?? null;

  try {
    await serialized(async () => {
      const userId = req.user?.id ?? null;
      const onAir = getOnAirLiveSessions();
      const own = onAir.filter((s) => userId !== null && s.userId === userId);
      let replace: LiveSessionInfo | null = null;
      if (replaceSessionId) {
        replace = onAir.find((s) => s.sessionId === replaceSessionId) ?? null;
        if (!replace) {
          res.status(409).json(
            LiveMicConflictSchema.parse({
              ...capReachedBody(onAir),
              error: "the session to replace is no longer on air",
              reason: "replaceGone",
            }),
          );
          return;
        }
        // Your own session is replaced anyway; someone else's needs live.manageOthers.
        if (!own.includes(replace) && !mayActOnSession(req, res, replace.sessionId)) return;
      }
      const others = onAir.filter((s) => !own.includes(s) && s !== replace);
      if (others.length >= LIVE_MIC_MAX_SESSIONS) {
        res.status(409).json(capReachedBody(onAir));
        return;
      }

      const sessionId = randomUUID();
      const commandId = randomUUID();
      const token = randomBytes(24).toString("hex");
      const expiresAt = new Date(Date.now() + LIVE_MIC_SESSION_TTL_MS);
      const musicVolume = await readMusicVolume();
      // Registered before publishing so neither the encoder's report nor its refusal can slip past.
      rememberIssuedLiveSession(sessionId, userId, expiresAt.getTime());
      const pending = awaitLiveStart(sessionId, commandId, SESSION_CONFIRM_TIMEOUT_MS);
      try {
        await publishLiveStartCommand({
          commandId,
          sessionId,
          token,
          expiresAt,
          userId,
          sessionVersion: req.user?.sessionVersion ?? null,
          userName: req.user?.displayName || req.user?.username || "unknown",
          musicVolume,
          replaceSessionId: replace?.sessionId ?? null,
        });
      } catch (err) {
        pending.cancel();
        forgetIssuedLiveSession(sessionId);
        throw err;
      }

      const outcome = await pending.outcome;
      if (outcome.kind === "rejected") {
        // Typically the cap was reached and this api's mirror had not heard of every session yet (e.g. moments
        // after an api restart). Nothing was started, so there is nothing to stop.
        forgetIssuedLiveSession(sessionId);
        logger.warn({ sessionId, error: outcome.error }, "[live-mic] encoder refused the live session");
        if (outcome.error.startsWith(LIVE_MIC_START_CAP_REACHED_ERROR)) {
          // The encoder publishes its live.state right before such a refusal; it may arrive just after the ack, and
          // this api's mirror may be stale (e.g. just after an api restart). A cap refusal guarantees
          // LIVE_MIC_MAX_SESSIONS sessions on air, so wait for all of them (bounded by the timeout) so the 409 lists
          // every presenter the caller could replace.
          const nowOnAir = await waitForOnAirLiveSessions(LIVE_MIC_MAX_SESSIONS, REFUSAL_STATE_WAIT_MS);
          res.status(409).json(capReachedBody(nowOnAir));
        } else {
          res.status(503).json({ error: `the encoder refused the live session: ${outcome.error}` });
        }
        return;
      }
      if (outcome.kind === "timeout") {
        // The command may still arrive late (NATS reconnect buffering): stop it so it cannot go on air
        // without a presenter who holds its token.
        logger.warn({ sessionId }, "[live-mic] encoder did not report the new session in time; stopping it");
        await publishLiveStopCommand({ sessionId, userId }).catch((err) =>
          logger.warn({ err, sessionId }, "[live-mic] stop after unconfirmed start failed"),
        );
        res.status(503).json({ error: "the encoder did not confirm the live session" });
        return;
      }

      // The caller's sessions may have been revoked while this start was under way (log out everywhere, a
      // password change or reset). The stop sent then found nothing: the encoder ignores a stop for a session it
      // has not started yet. Now that the session exists, check once more and take it off air again.
      if (userId !== null && req.user) {
        const fresh = await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, sessionVersion: true } });
        if (!fresh || !fresh.isActive || fresh.sessionVersion !== req.user.sessionVersion) {
          logger.warn({ sessionId, userId }, "[live-mic] the user's sessions were revoked during the start; stopping it");
          await publishLiveStopCommand({ sessionId, userId: null }).catch((err) =>
            logger.warn({ err, sessionId }, "[live-mic] stop after a revoked start failed"),
          );
          res.status(401).json({ error: "session revoked or user no longer active" });
          return;
        }
      }

      const session: LiveMicSessionDTO = {
        sessionId,
        wsPath: `/live-mic/${sessionId}`,
        token,
        expiresAt: expiresAt.toISOString(),
        musicVolume,
      };
      res.status(201).json(LiveMicSessionSchema.parse(session));
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Stops EVERY session on air. Allowed when all of them are the caller's own; otherwise it needs live.manageOthers
 * (403, nothing stopped). The panel stops one session with /session/:id/stop instead.
 */
liveMicRoutes.post("/stop", allow("live.broadcast"), async (req, res, next) => {
  const onAir = getOnAirLiveSessions();
  if (onAir.length === 0) {
    res.status(404).json({ error: "no live mic session is active" });
    return;
  }
  const foreign = onAir.find((s) => !isOwnSession(req, s.sessionId));
  if (foreign && !mayActOnSession(req, res, foreign.sessionId)) return;
  try {
    for (const s of onAir) await publishLiveStopCommand({ sessionId: s.sessionId, userId: req.user?.id ?? null });
    res.json({ ok: true, sessionIds: onAir.map((s) => s.sessionId), ...(onAir[0] ? { sessionId: onAir[0].sessionId } : {}) });
  } catch (err) {
    next(err);
  }
});

/**
 * Stops one session: your own (any tab, incl. the panel's pagehide keepalive stop) with live.broadcast, someone
 * else's with live.manageOthers. A session the api issued but the encoder has not reported yet can still be
 * stopped by its owner (the issuance map knows it).
 */
liveMicRoutes.post("/session/:id/stop", allow("live.broadcast"), async (req, res, next) => {
  const sessionId = String(req.params.id);
  const reported = getLiveSession(sessionId);
  if (!reported && liveSessionOwner(sessionId) === undefined) {
    res.status(404).json({ error: "that live mic session is not on air" });
    return;
  }
  if (!mayActOnSession(req, res, sessionId)) return;
  if (reported?.state === "ending") {
    res.json({ ok: true });
    return;
  }
  try {
    await publishLiveStopCommand({ sessionId, userId: req.user?.id ?? null });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

liveMicRoutes.post("/music-volume", allow("live.broadcast"), async (req, res, next) => {
  const parsed = LiveMicMusicVolumeRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request body", issues: parsed.error.issues });
    return;
  }

  try {
    const settings = await ensureStationSettings();
    await prisma.stationSettings.update({
      where: { id: settings.id },
      data: { liveMusicVolume: parsed.data.volume, updatedById: req.user?.id ?? null },
    });
    rememberPersistedMusicVolume(parsed.data.volume);
    const command = await publishLiveMusicVolumeCommand({
      volume: parsed.data.volume,
      userId: req.user?.id ?? null,
    });
    res.json({ ok: true, commandId: command.commandId, volume: parsed.data.volume });
  } catch (err) {
    next(err);
  }
});
