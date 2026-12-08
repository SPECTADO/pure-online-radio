import { prisma } from "@spectado/database";
import {
  CommandAckStatusSchema,
  HeartbeatStatusSchema,
  LiveStateStatusSchema,
  MonitorStateSchema,
  NATS_SUBJECTS,
  NATS_WILDCARDS,
  NowPlayingStatusSchema,
  RelayEndedStatusSchema,
} from "@spectado/shared-types";
import { logger } from "../logger.js";
import { notifyIcecastNowPlaying } from "../modules/icecast/icecastTitleSync.js";
import { setNowPlaying } from "../modules/nowPlaying/nowPlayingCache.js";
import { setLatestHeartbeat } from "../modules/status/heartbeatCache.js";
import { setMonitorState } from "../modules/status/monitorCache.js";
import { applyCommandAck, applyLiveSnapshot } from "../modules/liveMic/liveMicSessionState.js";
import { reconcileEncoderMusicVolume } from "../modules/liveMic/musicVolumeSync.js";
import { subscribeRaw } from "./client.js";
import { resolveCommandAck } from "./commandAcks.js";

/**
 * Boots the single encoder-status subscriber (radio.encoder.status.>). This
 * is the bridge from NATS into Redis that GET /public/now-playing reads from; while the Icecast output runs it also hands each
 * now-playing status to modules/icecast/icecastTitleSync.ts, which sets the title on both mounts.
 *
 * PlaybackHistoryEntry rows are NOT written here: they are
 * written at claim time by claimNextQueueItem (modules/internal/internal.routes.ts),
 * the only writer of that table. Redis is the now-playing source of truth.
 * heartbeat is kept in an in-memory cache (see
 * modules/status/heartbeatCache.ts) for the system status page and also
 * feeds the live-mic state mirror together with live.state (both also
 * drive musicVolumeSync, which re-sends the saved music volume to an
 * encoder that restarted and forgot it). commandAck
 * is passed to the live-mic mirror (a refused live.start fails POST
 * /live-mic/session at once), to a request waiting for it (nats/commandAcks.ts:
 * POST /settings/stream/apply) and logged. monitor (the resolved mix state
 * for the control panel's Realtime monitor) is cached in Redis for GET
 * /status/monitor. The remaining status subjects
 * (jingle started|ended, error) are only logged for now.
 */
export function startEncoderStatusSubscriber(): void {
  subscribeRaw(NATS_WILDCARDS.encoderStatus, async (subject, data) => {
    if (subject === NATS_SUBJECTS.encoderStatus.nowPlaying) {
      const parsed = NowPlayingStatusSchema.safeParse(data);
      if (!parsed.success) {
        logger.warn({ subject, issues: parsed.error.issues }, "[nats] invalid nowPlaying status payload");
        return;
      }
      await setNowPlaying(parsed.data);
      // While the Icecast output runs: put the title on both mounts. Fire and forget, never throws, no call otherwise.
      notifyIcecastNowPlaying(parsed.data);
      return;
    }

    if (subject === NATS_SUBJECTS.encoderStatus.monitor) {
      const parsed = MonitorStateSchema.safeParse(data);
      if (!parsed.success) {
        logger.warn({ subject, issues: parsed.error.issues }, "[nats] invalid monitor status payload");
        return;
      }
      await setMonitorState(parsed.data);
      return;
    }

    if (subject === NATS_SUBJECTS.encoderStatus.heartbeat) {
      const parsed = HeartbeatStatusSchema.safeParse(data);
      if (!parsed.success) {
        logger.warn({ subject, issues: parsed.error.issues }, "[nats] invalid heartbeat status payload");
        return;
      }
      setLatestHeartbeat(parsed.data);
      applyLiveSnapshot(parsed.data.live, parsed.data.ts);
      void reconcileEncoderMusicVolume(parsed.data.live.musicVolume);
      return;
    }

    // ExternalStream.endBehavior = NATURAL relies on this (rather than the scheduler
    // ticker) to know when a PLAYING relay actually stopped -- see
    // apps/api/src/scheduler/externalStreamScheduler.ts.
    if (subject === NATS_SUBJECTS.encoderStatus.relayEnded) {
      const parsed = RelayEndedStatusSchema.safeParse(data);
      if (!parsed.success) {
        logger.warn({ subject, issues: parsed.error.issues }, "[nats] invalid relayEnded status payload");
        return;
      }
      // A failed connect is terminal only for a ONE_TIME stream -- a recurring one goes back to
      // STOPPED so its next occurrence still fires (one bad upstream week must not kill a weekly
      // relay for good; FAILED is never re-evaluated by the scheduler).
      const stream = await prisma.externalStream.findUnique({
        where: { id: parsed.data.relayId },
        select: { triggerType: true },
      });
      const failedTerminally = parsed.data.reason === "failed" && stream?.triggerType === "ONE_TIME";
      if (parsed.data.reason === "failed") {
        logger.warn({ relayId: parsed.data.relayId, failedTerminally }, "[nats] external stream relay failed");
      }
      await prisma.externalStream.updateMany({
        where: { id: parsed.data.relayId, status: "PLAYING" },
        data: { status: failedTerminally ? "FAILED" : "STOPPED" },
      });
      return;
    }

    // The encoder is the source of truth for live-mic sessions; the api mirrors every change.
    // See modules/liveMic/liveMicSessionState.ts.
    if (subject === NATS_SUBJECTS.encoderStatus.liveState) {
      const parsed = LiveStateStatusSchema.safeParse(data);
      if (!parsed.success) {
        logger.warn({ subject, issues: parsed.error.issues }, "[nats] invalid live.state status payload");
        return;
      }
      applyLiveSnapshot({ sessions: parsed.data.sessions, musicVolume: parsed.data.musicVolume }, parsed.data.ts);
      void reconcileEncoderMusicVolume(parsed.data.musicVolume);
      return;
    }

    // Who is talking (~2 Hz, on change). Display only: the panel subscribes to it directly; nothing to mirror.
    if (subject === NATS_SUBJECTS.encoderStatus.liveLevels) return;

    if (subject === NATS_SUBJECTS.encoderStatus.commandAck) {
      const parsed = CommandAckStatusSchema.safeParse(data);
      if (!parsed.success) {
        logger.warn({ subject, issues: parsed.error.issues }, "[nats] invalid commandAck status payload");
        return;
      }
      applyCommandAck(parsed.data);
      resolveCommandAck(parsed.data);
      const level = parsed.data.ok ? "debug" : "warn";
      logger[level]({ ack: parsed.data }, "[nats] encoder command ack");
      return;
    }

    logger.info({ subject }, "[nats] encoder status received");
  });
}
