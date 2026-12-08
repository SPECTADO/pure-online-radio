import { randomUUID } from "node:crypto";
import { Router } from "express";
import { prisma } from "@spectado/database";
import {
  ApplyStreamSettingsResponseSchema,
  HEARTBEAT_STALE_MS,
  StreamSettingsResponseSchema,
  UpdateStreamSettingsRequestSchema,
  mergeStreamSettingsUpdate,
  streamSettingsIssues,
  type ApplyStreamSettingsResult,
  type OutputReloadResults,
} from "@spectado/shared-types";
import {
  ICECAST_NOT_CONFIGURED_MESSAGE,
  ensureStreamSettings,
  isIcecastAvailable,
  toStreamSettingsDTO,
  toStreamSettingsResponse,
  toStreamSettingsRowData,
} from "./streamSettings.js";
import { applySuccessMessage } from "./applyMessage.js";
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
// The body may carry one or both output groups, in full or in part (UpdateStreamSettingsRequestSchema); it is merged
// into the saved settings and the merged result is validated, so a disabled output keeps its settings and the
// cross-field rules see what will be stored. Both outputs off is a valid save.
streamSettingsRoutes.patch("/", allow("settings.stream"), async (req, res) => {
  const existing = await ensureStreamSettings();

  const parsed = UpdateStreamSettingsRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }
  const merged = mergeStreamSettingsUpdate(toStreamSettingsDTO(existing), parsed.data);
  const issues = streamSettingsIssues(merged);
  if (issues.length > 0) {
    res.status(400).json({ error: "invalid request", details: issues.map((issue) => ({ code: "custom", ...issue })) });
    return;
  }
  // Enabling Icecast without the Icecast secrets would leave the encoder refusing it.
  if (merged.icecast.enabled && !isIcecastAvailable()) {
    res.status(409).json({ error: ICECAST_NOT_CONFIGURED_MESSAGE });
    return;
  }

  const updated = await prisma.streamSettings.update({
    where: { id: existing.id },
    data: { ...toStreamSettingsRowData(merged), updatedById: req.user!.id },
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
  const reply = (
    result: ApplyStreamSettingsResult,
    message: string,
    status = APPLY_STATUS[result],
    outputs?: OutputReloadResults,
  ) => {
    void auditRequest(req, res, {
      action: "streamSettings.apply",
      targetType: "streamSettings",
      meta: { result, status, ...(outputs ? { outputs } : {}) },
    });
    const body = ApplyStreamSettingsResponseSchema.parse({ result, message, outputs });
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
    // ok means every output reached its saved state, so "nothing enabled" is what runs now.
    const saved = toStreamSettingsDTO(await ensureStreamSettings());
    reply("applied", applySuccessMessage(ack.outputs, saved.hls.enabled || saved.icecast.enabled), undefined, ack.outputs);
    return;
  }
  reply("failed", ack.error ?? "The encoder could not apply the settings.", undefined, ack.outputs);
});
