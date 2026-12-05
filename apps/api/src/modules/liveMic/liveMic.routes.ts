import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import { prisma } from "@spectado/database";
import {
  LIVE_MIC_DEFAULT_MUSIC_VOLUME,
  LIVE_MIC_SESSION_TTL_MS,
  LIVE_MIC_START_ALREADY_ACTIVE_ERROR,
  LiveMicConflictSchema,
  LiveMicMusicVolumeRequestSchema,
  LiveMicSessionSchema,
  LiveMicStartRequestSchema,
  LiveMicStateSchema,
  type LiveMicConflictDTO,
  type LiveMicSessionDTO,
  type LiveMicStateDTO,
} from "@spectado/shared-types";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { logger } from "../../logger.js";
import {
  publishLiveMusicVolumeCommand,
  publishLiveStartCommand,
  publishLiveStopCommand,
} from "../../nats/publishers.js";
import { ensureStationSettings } from "../settings/stationSettings.js";
import {
  awaitLiveStart,
  getActiveLiveSession,
  getBlockingLiveSession,
  getLiveSnapshot,
  waitForBlockingLiveSession,
} from "./liveMicSessionState.js";
import { rememberPersistedMusicVolume } from "./musicVolumeSync.js";

export const liveMicRoutes = Router();

liveMicRoutes.use(requireAuth, requireRole("MANAGER", "ADMIN"));

/** How long POST /session waits for the encoder to report the new session before giving up. */
export const SESSION_CONFIRM_TIMEOUT_MS = 3_000;
/** After an "already active" refusal, how long to wait for the live.state the encoder sends with it. */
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

function conflictBody(active: NonNullable<ReturnType<typeof getActiveLiveSession>>): LiveMicConflictDTO {
  return LiveMicConflictSchema.parse({
    error: `${active.userName} is already on air`,
    active: { sessionId: active.sessionId, userName: active.userName, startedAt: active.startedAt },
  });
}

// Start requests are serialized so two near-simultaneous clicks can't both pass the "is anyone on air" check
// before the encoder has reported the first session.
let startQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = startQueue.then(fn, fn);
  startQueue = run.catch(() => undefined);
  return run;
}

liveMicRoutes.get("/state", async (_req, res, next) => {
  try {
    const body: LiveMicStateDTO = {
      session: getActiveLiveSession(),
      musicVolume: await readMusicVolume(),
    };
    res.json(LiveMicStateSchema.parse(body));
  } catch (err) {
    next(err);
  }
});

liveMicRoutes.post("/session", async (req, res, next) => {
  const parsed = LiveMicStartRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request body", issues: parsed.error.issues });
    return;
  }
  const takeOver = parsed.data.takeOver ?? false;

  try {
    await serialized(async () => {
      // A session that is only `ending` (draining) does not block: the encoder fades it out for the new one.
      const active = getBlockingLiveSession();
      if (active && !takeOver) {
        res.status(409).json(conflictBody(active));
        return;
      }

      const sessionId = randomUUID();
      const commandId = randomUUID();
      const token = randomBytes(24).toString("hex");
      const expiresAt = new Date(Date.now() + LIVE_MIC_SESSION_TTL_MS);
      const musicVolume = await readMusicVolume();
      const userId = req.user?.id ?? null;

      // Registered before publishing so neither the encoder's report nor its refusal can slip past.
      const pending = awaitLiveStart(sessionId, commandId, SESSION_CONFIRM_TIMEOUT_MS);
      try {
        await publishLiveStartCommand({
          commandId,
          sessionId,
          token,
          expiresAt,
          userId,
          userName: req.user?.username ?? "unknown",
          musicVolume,
          takeOver,
        });
      } catch (err) {
        pending.cancel();
        throw err;
      }

      const outcome = await pending.outcome;
      if (outcome.kind === "rejected") {
        // Typically someone is already on air and this api's mirror had not heard of it yet (e.g. moments
        // after an api restart). Nothing was started, so there is nothing to stop.
        logger.warn({ sessionId, error: outcome.error }, "[live-mic] encoder refused the live session");
        const busy = outcome.error.startsWith(LIVE_MIC_START_ALREADY_ACTIVE_ERROR);
        // The encoder publishes its live.state right before such a refusal; it may arrive just after the ack.
        const nowActive = busy ? await waitForBlockingLiveSession(REFUSAL_STATE_WAIT_MS) : getBlockingLiveSession();
        if (nowActive && !takeOver) {
          res.status(409).json(conflictBody(nowActive));
        } else if (busy) {
          // Should not happen (the state accompanies the refusal); still answer as a conflict, not a failure.
          res.status(409).json({ error: "another live mic session is already on air" });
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

liveMicRoutes.post("/stop", async (req, res, next) => {
  const active = getActiveLiveSession();
  if (!active) {
    res.status(404).json({ error: "no live mic session is active" });
    return;
  }
  try {
    await publishLiveStopCommand({ sessionId: active.sessionId, userId: req.user?.id ?? null });
    res.json({ ok: true, sessionId: active.sessionId });
  } catch (err) {
    next(err);
  }
});

liveMicRoutes.post("/session/:id/stop", async (req, res, next) => {
  const active = getActiveLiveSession();
  if (!active || active.sessionId !== req.params.id) {
    if (active) {
      res.status(409).json(conflictBody(active));
    } else {
      res.status(409).json({ error: "that session is not the active live mic session" });
    }
    return;
  }
  try {
    await publishLiveStopCommand({ sessionId: active.sessionId, userId: req.user?.id ?? null });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

liveMicRoutes.post("/music-volume", async (req, res, next) => {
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
