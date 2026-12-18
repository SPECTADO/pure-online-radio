import type { Request, Response, Router } from "express";
import { prisma } from "@spectado/database";
import {
  CurrentPasswordRequestSchema,
  PasskeyRegisterRequestSchema,
  PasskeyRenameRequestSchema,
  TotpConfirmRequestSchema,
  type FactorAddedDTO,
} from "@spectado/shared-types";
import { auditRequest } from "../../lib/audit.js";
import { accountRateLimit, currentPasswordRateLimit } from "../../middleware/rateLimit.js";
import { authOnly } from "../../middleware/routeAccess.js";
import { checkCurrentPassword, type RequestUser } from "./auth.service.js";
import { AuthError, authHandler, parseBody } from "./authErrors.js";
import {
  addFactor,
  assertRoomForPasskey,
  regenerateRecoveryCodes,
  removePasskey,
  removeTotp,
  stationName,
  writePasskey,
  writeTotp,
} from "./factorChanges.js";
import { accountSecurity, toPasskeyDTO } from "./factorStatus.js";
import { registrationOptions, verifyRegistration } from "./passkeys.js";
import { checkTotpSetup, finishTotpSetup, startTotpSetup } from "./totpSetup.js";
import { removeTrustedDevices } from "./trustedDevices.js";

/**
 * One's own second factors (panel: /account/security). Every change except renaming a passkey and removing a trusted
 * browser asks for the current password, so a borrowed session alone cannot change how the account is protected.
 * Another user's passkey or trusted browser is a 404 like one that does not exist.
 */
export function registerAccountSecurityRoutes(router: Router): void {
  router.get("/security", authOnly(), accountRateLimit, authHandler(async (req, res) => {
    res.json(await accountSecurity(req, req.user!));
  }));

  router.post("/totp/setup", authOnly(), accountRateLimit, currentPasswordRateLimit, authHandler(async (req, res) => {
    await assertCurrentPassword(req, res);
    const user = req.user!;
    res.json(await startTotpSetup(user, setupOwner(user)));
  }));
  // Also replaces an existing OTP: a new phone, or a secret that can no longer be read.
  router.post("/totp/confirm", authOnly(), accountRateLimit, authHandler(async (req, res) => {
    const { code } = parseBody(TotpConfirmRequestSchema, req);
    const user = req.user!;
    const { secretEnc, step } = await checkTotpSetup(user.id, setupOwner(user), code);
    await finishTotpSetup(setupOwner(user), secretEnc);
    const recoveryCodes = await addFactor(user, writeTotp(user.id, secretEnc, step));
    await audit(req, res, "auth.totpEnabled");
    res.json({ recoveryCodes } satisfies FactorAddedDTO);
  }));
  router.post("/totp/disable", authOnly(), accountRateLimit, currentPasswordRateLimit, authHandler(async (req, res) => {
    await assertCurrentPassword(req, res);
    const user = req.user!;
    if (await removeTotp(user.id)) await audit(req, res, "auth.totpDisabled");
    res.status(204).end();
  }));

  router.post("/passkeys/options", authOnly(), accountRateLimit, currentPasswordRateLimit, authHandler(async (req, res) => {
    await assertCurrentPassword(req, res);
    const user = req.user!;
    await assertRoomForPasskey(prisma, user.id);
    res.json(await registrationOptions(user, await stationName(), "register", setupOwner(user)));
  }));
  // No password here: the challenge exists only because it was given for the options.
  router.post("/passkeys", authOnly(), accountRateLimit, authHandler(async (req, res) => {
    const { name, response } = parseBody(PasskeyRegisterRequestSchema, req);
    const user = req.user!;
    const passkey = await verifyRegistration(response, "register", setupOwner(user));
    const recoveryCodes = await addFactor(user, writePasskey(user.id, name, passkey));
    await audit(req, res, "auth.passkeyAdded", { name });
    res.json({ recoveryCodes } satisfies FactorAddedDTO);
  }));
  router.patch("/passkeys/:id", authOnly(), accountRateLimit, authHandler(async (req, res) => {
    const { name } = parseBody(PasskeyRenameRequestSchema, req);
    const where = { id: idParam(req), userId: req.user!.id };
    const { count } = await prisma.passkey.updateMany({ where, data: { name } });
    const row = count === 1 ? await prisma.passkey.findFirst({ where }) : null;
    if (!row) throw passkeyNotFound();
    await audit(req, res, "auth.passkeyRenamed", { passkeyId: row.id, name });
    res.json(toPasskeyDTO(row));
  }));
  router.post("/passkeys/:id/remove", authOnly(), accountRateLimit, currentPasswordRateLimit, authHandler(async (req, res) => {
    await assertCurrentPassword(req, res);
    const user = req.user!;
    if (!(await removePasskey(user.id, idParam(req)))) throw passkeyNotFound();
    await audit(req, res, "auth.passkeyRemoved", { passkeyId: idParam(req) });
    res.status(204).end();
  }));

  router.post("/recovery-codes", authOnly(), accountRateLimit, currentPasswordRateLimit, authHandler(async (req, res) => {
    await assertCurrentPassword(req, res);
    const user = req.user!;
    const recoveryCodes = await regenerateRecoveryCodes(user.id);
    if (!recoveryCodes) throw new AuthError(409, "set up a second factor first");
    await audit(req, res, "auth.recoveryCodesRegenerated");
    res.json({ recoveryCodes } satisfies FactorAddedDTO);
  }));

  router.delete("/trusted-devices/:id", authOnly(), accountRateLimit, authHandler(async (req, res) => {
    if ((await removeTrustedDevices(req.user!.id, idParam(req))) === 0) throw new AuthError(404, "trusted browser not found");
    await audit(req, res, "auth.trustedDeviceRemoved", { deviceId: idParam(req) });
    res.status(204).end();
  }));
  router.delete("/trusted-devices", authOnly(), accountRateLimit, authHandler(async (req, res) => {
    const count = await removeTrustedDevices(req.user!.id);
    if (count > 0) await audit(req, res, "auth.trustedDeviceRemoved", { all: true, count });
    res.status(204).end();
  }));
}

const passkeyNotFound = () => new AuthError(404, "passkey not found");

const idParam = (req: Request) => String(req.params.id);

/** A started setup belongs to the user and dies with their sessions (password change, "Log out everywhere"). */
const setupOwner = (user: RequestUser) => `${user.id}:${user.sessionVersion}`;

/** 400, not 401: the panel takes a 401 for an expired session and sends the user to the login page. */
const wrongPassword = () => new AuthError(400, "current password is incorrect", "wrongPassword");

/** Throws `400 wrongPassword` unless the body's `currentPassword` is the logged-in user's. Returns nothing: the user is
 * `req.user`, so nothing derived from the password check flows on. */
async function assertCurrentPassword(req: Request, res: Response): Promise<void> {
  const { currentPassword } = parseBody(CurrentPasswordRequestSchema, req);
  const user = req.user!;
  if (!(await checkCurrentPassword(user.id, currentPassword))) {
    // Like a failed password change: somebody may be guessing the password through a session that is not theirs.
    await audit(req, res, "auth.passwordCheckFailed", { route: String((req.route as { path?: unknown }).path) });
    throw wrongPassword();
  }
}

async function audit(req: Request, res: Response, action: string, meta: Record<string, unknown> = {}): Promise<void> {
  await auditRequest(req, res, { action, targetType: "user", targetId: req.user!.id, meta });
}
