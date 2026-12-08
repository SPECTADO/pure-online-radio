import { randomUUID } from "node:crypto";
import { Router } from "express";
import { prisma } from "@spectado/database";
import {
  ApplyStreamSettingsResponseSchema,
  HEARTBEAT_STALE_MS,
  StreamSettingsResponseSchema,
  UpdateStreamSettingsRequestSchema,
  type ApplyStreamSettingsResult,
} from "@spectado/shared-types";
import { ensureStreamSettings, isIcecastAvailable, toStreamSettingsResponse } from "./streamSettings.js";
import { allow } from "../../middleware/routeAccess.js";
import { auditRequest } from "../../lib/audit.js";
import { logger } from "../../logger.js";
import { getLatestHeartbeat } from "../status/heartbeatCache.js";
import { publishOutputReloadCommand } from "../../nats/publishers.js";
import { waitForCommandAck } from "../../nats/commandAcks.js";

export const streamSettingsRoutes = Router();

/**
 * How long POST /apply waits for the encoder's ack. The encoder reads the settings (up to 3 s), stops the old output
 * (up to 3 s before SIGKILL) and waits up to 10 s for the new one to become healthy, plus 1.5 s for it to stay so --
 * so this leaves some slack.
 */
export const APPLY_ACK_TIMEOUT_MS = 25_000;

streamSettingsRoutes.get("/", allow("settings.stream"), async (_req, res) => {
  const settings = await ensureStreamSettings();
  res.json(StreamSettingsResponseSchema.parse(toStreamSettingsResponse(settings)));
});

// Save only saves: the encoder keeps running what it runs until "Apply and Restart" (POST /apply) or its next restart.
streamSettingsRoutes.patch("/", allow("settings.stream"), async (req, res) => {
  const existing = await ensureStreamSettings();

  const parsed = UpdateStreamSettingsRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }
  // Saving Icecast mode without the Icecast secrets would leave the encoder refusing it on its next start.
  if (parsed.data.outputMode === "ICECAST" && !isIcecastAvailable()) {
    res.status(409).json({
      error: "The Icecast output is not configured: set ICECAST_SOURCE_PASSWORD and ICECAST_ADMIN_PASSWORD in .env",
    });
    return;
  }

  const updated = await prisma.streamSettings.update({
    where: { id: existing.id },
    // An absent outputMode (a pre-0.6 client) is left out of the update, so the saved mode stays as it is.
    data: { ...parsed.data, updatedById: req.user!.id },
  });

  res.json(StreamSettingsResponseSchema.parse(toStreamSettingsResponse(updated)));
});

const APPLY_STATUS: Record<ApplyStreamSettingsResult, number> = { applied: 200, pending: 202, failed: 502 };

/**
 * "Apply and Restart": asks the encoder to re-read the saved settings and swap its output pipeline
 * (`radio.encoder.cmd.output.reload`) and answers with its outcome. Every attempt is audited with its result
 * (explicitly, since the generic hook skips 5xx answers), on top of the command's CommandAuditLog row.
 */
streamSettingsRoutes.post("/apply", allow("settings.stream"), async (req, res) => {
  const reply = (result: ApplyStreamSettingsResult, message: string, status = APPLY_STATUS[result]) => {
    void auditRequest(req, res, { action: "streamSettings.apply", targetType: "streamSettings", meta: { result, status } });
    const body = ApplyStreamSettingsResponseSchema.parse({ result, message });
    // `error` too, so a generic API client shows the reason of a failure.
    res.status(status).json(result === "failed" ? { ...body, error: message } : body);
  };

  const heartbeat = getLatestHeartbeat();
  if (!heartbeat || Date.now() - heartbeat.receivedAt > HEARTBEAT_STALE_MS) {
    reply("pending", "The encoder is not running, so nothing was sent. The saved settings will apply when it starts.");
    return;
  }

  const commandId = randomUUID();
  const waiter = waitForCommandAck(commandId, APPLY_ACK_TIMEOUT_MS);
  try {
    await publishOutputReloadCommand({ commandId, userId: req.user?.id ?? null });
  } catch (err) {
    waiter.cancel();
    logger.error({ err }, "[stream-settings] could not publish output.reload");
    reply("failed", "Could not reach the encoder (the message bus is unavailable). Nothing was changed.", 503);
    return;
  }

  const ack = await waiter.ack;
  if (!ack) {
    reply(
      "failed",
      `The encoder did not answer within ${APPLY_ACK_TIMEOUT_MS / 1000} s. Check System Status; the change may still be applying.`,
      504,
    );
    return;
  }
  if (ack.ok) {
    reply("applied", "The saved stream settings are on air.");
    return;
  }
  reply("failed", ack.error ?? "The encoder could not apply the settings.");
});
