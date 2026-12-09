import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { prisma, type Prisma } from "@spectado/database";
import {
  AdvanceCommandSchema,
  JinglePlayCommandSchema,
  JingleStopCommandSchema,
  LiveMusicVolumeCommandSchema,
  LiveStartCommandSchema,
  LiveStopCommandSchema,
  NATS_SUBJECTS,
  OutputReloadCommandSchema,
  QueueUpdatedBroadcastSchema,
  RelayStartCommandSchema,
  RelayStopCommandSchema,
  SetModeCommandSchema,
  type AdvanceCommand,
  type JinglePlayCommand,
  type JingleStopCommand,
  type LiveMusicVolumeCommand,
  type LiveStartCommand,
  type LiveStopCommand,
  type OutputReloadCommand,
  type PlaybackMode,
  type RelayStartCommand,
  type RelayStopCommand,
  type SetModeCommand,
} from "@spectado/shared-types";
import { getPresignedGetUrl } from "../lib/storage.js";
import { logger } from "../logger.js";
import { publish } from "./client.js";

const JINGLE_URL_BUFFER_SECONDS = 120;

/**
 * Publishes to NATS and writes a CommandAuditLog row. `redact` strips secrets from the payload before it is
 * persisted. The audit write is best-effort once the command is published: a failing audit insert is logged
 * but never fails (or masks the error of) the command itself.
 */
async function auditAndPublish<T extends Record<string, unknown>>(
  subject: string,
  schema: z.ZodType<T>,
  payload: T,
  userId: string | null,
  redact?: (payload: T) => Record<string, unknown>,
): Promise<void> {
  let result = "published";
  let failure: unknown = null;
  try {
    publish(subject, schema, payload);
  } catch (err) {
    result = `rejected: ${err instanceof Error ? err.message : String(err)}`;
    failure = err;
  }
  try {
    const audited = redact ? redact(payload) : payload;
    await prisma.commandAuditLog.create({
      data: { userId, commandSubject: subject, payload: audited as unknown as Prisma.InputJsonValue, result },
    });
  } catch (err) {
    logger.error({ err, subject }, "[nats] failed to write command audit log");
  }
  if (failure) throw failure;
}

export async function publishAdvanceCommand(params: {
  requestedBy: string | null;
  reason: AdvanceCommand["reason"];
  userId: string | null;
}): Promise<AdvanceCommand> {
  const command: AdvanceCommand = {
    commandId: randomUUID(),
    requestedBy: params.requestedBy,
    reason: params.reason,
  };
  await auditAndPublish(NATS_SUBJECTS.cmd.advance, AdvanceCommandSchema, command, params.userId);
  return command;
}

export async function publishSetModeCommand(params: {
  mode: PlaybackMode;
  userId: string | null;
}): Promise<SetModeCommand> {
  const command: SetModeCommand = {
    commandId: randomUUID(),
    mode: params.mode,
  };
  await auditAndPublish(NATS_SUBJECTS.cmd.setMode, SetModeCommandSchema, command, params.userId);
  return command;
}

export async function publishJinglePlayCommand(params: {
  jingle: { id: string; title: string; fileKey: string; durationMs: number };
  userId: string | null;
}): Promise<JinglePlayCommand> {
  const ttlSeconds = Math.ceil(params.jingle.durationMs / 1000) + JINGLE_URL_BUFFER_SECONDS;
  const url = await getPresignedGetUrl(params.jingle.fileKey, ttlSeconds);
  const command: JinglePlayCommand = {
    commandId: randomUUID(),
    jingleId: params.jingle.id,
    title: params.jingle.title,
    durationMs: params.jingle.durationMs,
    url,
    duckDb: -14,
    fadeInMs: 300,
    fadeOutMs: 800,
  };
  await auditAndPublish(NATS_SUBJECTS.cmd.jinglePlay, JinglePlayCommandSchema, command, params.userId);
  return command;
}

export async function publishJingleStopCommand(params: {
  userId: string | null;
}): Promise<JingleStopCommand> {
  const command: JingleStopCommand = { commandId: randomUUID() };
  await auditAndPublish(NATS_SUBJECTS.cmd.jingleStop, JingleStopCommandSchema, command, params.userId);
  return command;
}

export async function publishLiveStartCommand(params: {
  /** Lets the caller start waiting for the encoder's ack before the command is published. */
  commandId?: string;
  sessionId: string;
  token: string;
  expiresAt: Date;
  userId: string | null;
  /** The issuing user's sessionVersion (null without a user). */
  sessionVersion: number | null;
  userName: string;
  musicVolume: number;
  /** Another session to end to make room under the cap (already authorized by the route). */
  replaceSessionId?: string | null;
}): Promise<LiveStartCommand> {
  const command: LiveStartCommand = {
    commandId: params.commandId ?? randomUUID(),
    sessionId: params.sessionId,
    token: params.token,
    expiresAt: params.expiresAt.toISOString(),
    userId: params.userId,
    sessionVersion: params.sessionVersion,
    userName: params.userName,
    musicVolume: params.musicVolume,
    replaceSessionId: params.replaceSessionId ?? null,
  };
  // The token is a bearer credential for the mic websocket: it must never reach the audit log.
  await auditAndPublish(NATS_SUBJECTS.cmd.liveStart, LiveStartCommandSchema, command, params.userId, (c) => ({
    ...c,
    token: "[redacted]",
  }));
  return command;
}

export async function publishLiveStopCommand(params: {
  sessionId: string;
  userId: string | null;
}): Promise<LiveStopCommand> {
  const command: LiveStopCommand = { commandId: randomUUID(), sessionId: params.sessionId };
  await auditAndPublish(NATS_SUBJECTS.cmd.liveStop, LiveStopCommandSchema, command, params.userId);
  return command;
}

export async function publishLiveMusicVolumeCommand(params: {
  volume: number;
  userId: string | null;
}): Promise<LiveMusicVolumeCommand> {
  const command: LiveMusicVolumeCommand = { commandId: randomUUID(), volume: params.volume };
  await auditAndPublish(NATS_SUBJECTS.cmd.liveMusicVolume, LiveMusicVolumeCommandSchema, command, params.userId);
  return command;
}

export async function publishRelayStartCommand(params: {
  relayId: string;
  name: string;
  url: string;
  startAt: Date;
  endAt: Date | null;
  userId: string | null;
}): Promise<RelayStartCommand> {
  const command: RelayStartCommand = {
    commandId: randomUUID(),
    relayId: params.relayId,
    name: params.name,
    url: params.url,
    startAt: params.startAt.toISOString(),
    endAt: params.endAt ? params.endAt.toISOString() : null,
    onFailure: "fallbackToQueue",
  };
  await auditAndPublish(NATS_SUBJECTS.cmd.relayStart, RelayStartCommandSchema, command, params.userId);
  return command;
}

export async function publishRelayStopCommand(params: {
  relayId: string;
  userId: string | null;
}): Promise<RelayStopCommand> {
  const command: RelayStopCommand = { commandId: randomUUID(), relayId: params.relayId };
  await auditAndPublish(NATS_SUBJECTS.cmd.relayStop, RelayStopCommandSchema, command, params.userId);
  return command;
}

/**
 * "Apply and Restart": the encoder re-reads the saved stream settings and swaps its output pipeline. The caller picks the
 * commandId so it can register its ack waiter (nats/commandAcks.ts) before the command goes out.
 */
export async function publishOutputReloadCommand(params: {
  commandId: string;
  userId: string | null;
}): Promise<OutputReloadCommand> {
  const command: OutputReloadCommand = { commandId: params.commandId };
  await auditAndPublish(NATS_SUBJECTS.cmd.outputReload, OutputReloadCommandSchema, command, params.userId);
  return command;
}

/** UI-only broadcast (not an encoder command) -- no CommandAuditLog row, matching
 * why ModeControlBroadcast/AlertBroadcast aren't audited either. */
export async function publishQueueUpdated(reason: string): Promise<void> {
  publish(NATS_SUBJECTS.control.queueUpdated, QueueUpdatedBroadcastSchema, {
    ts: new Date().toISOString(),
    reason,
  });
}
