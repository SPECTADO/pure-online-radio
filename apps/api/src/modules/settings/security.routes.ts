import { Router } from "express";
import { SecuritySettingsSchema, type SecuritySettingsDTO } from "@spectado/shared-types";
import { z } from "zod";
import { auditRequest } from "../../lib/audit.js";
import { inSerializableTransaction } from "../../lib/serializable.js";
import { allow } from "../../middleware/routeAccess.js";
import { hasUsableFactor } from "../auth/secondFactors.js";
import { ensureStationSettings } from "./stationSettings.js";

/**
 * The station-wide second-factor requirement (v0.10.0). Kept apart from /settings/station on purpose: that route is
 * open to anyone with `settings.station`, while this one is the account-security policy of the whole station. Reading
 * needs `users.manage`; changing it is for an ADMIN only. It takes effect at each user's next login.
 */
export const securityRoutes = Router();

const UpdateSecuritySettingsSchema = z.object({ requireTwoFactor: z.boolean() }).strict();

function toDTO(row: { requireTwoFactor: boolean }): SecuritySettingsDTO {
  return SecuritySettingsSchema.parse({ requireTwoFactor: row.requireTwoFactor });
}

securityRoutes.get("/", allow("users.manage"), async (_req, res, next) => {
  try {
    res.json(toDTO(await ensureStationSettings()));
  } catch (err) {
    next(err);
  }
});

securityRoutes.patch("/", allow("users.manage"), async (req, res, next) => {
  try {
    const user = req.user!;
    if (user.role !== "ADMIN") {
      await auditRequest(req, res, {
        action: "securitySettings.updateDenied",
        targetType: "securitySettings",
        meta: { error: "only an admin can change the security settings", status: 403 },
      });
      res.status(403).json({ error: "only an admin can change the security settings" });
      return;
    }
    const parsed = UpdateSecuritySettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid request body", issues: parsed.error.issues });
      return;
    }
    const { id } = await ensureStationSettings();
    const requireNow = parsed.data.requireTwoFactor;
    // Serializable, like the removal of a factor: the admin's last one cannot go while this is being switched on.
    const change = await inSerializableTransaction(async (tx) => {
      const existing = await tx.stationSettings.findUniqueOrThrow({ where: { id } });
      // An admin who has no factor would be sent into the setup at their own next login, but turning it on without
      // one is far more likely a mistake (and the one setting that cannot lock them out is the one they have tried).
      // One that no longer works does not count: it would not let them in either.
      if (requireNow && !existing.requireTwoFactor && !(await hasUsableFactor(tx, user.id))) return null;
      const updated = await tx.stationSettings.update({
        where: { id },
        data: { requireTwoFactor: requireNow, updatedById: user.id },
      });
      return { existing, updated };
    });
    if (!change) {
      res.status(409).json({
        error: "set up your own second factor before requiring one from everyone",
        code: "factorRequired",
      });
      return;
    }
    const { existing, updated } = change;
    await auditRequest(req, res, {
      action: "securitySettings.update",
      targetType: "securitySettings",
      meta: { requireTwoFactor: { from: existing.requireTwoFactor, to: updated.requireTwoFactor } },
    });
    res.json(toDTO(updated));
  } catch (err) {
    next(err);
  }
});
