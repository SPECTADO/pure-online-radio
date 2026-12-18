import type { Request, Response, Router } from "express";
import { prisma } from "@spectado/database";
import {
  LoginCodeRequestSchema,
  LoginPasskeyRequestSchema,
  LoginRequestSchema,
  PasskeyLoginRequestSchema,
  PasskeyRegisterRequestSchema,
  TotpConfirmRequestSchema,
  type AuthConfigDTO,
  type LoginResponseDTO,
  type LoginSetupDoneDTO,
} from "@spectado/shared-types";
import { AUDIT_TEXT_MAX, auditRequest } from "../../lib/audit.js";
import { loginIpRateLimit, loginOptionsRateLimit, loginRateLimit, sessionRateLimit } from "../../middleware/rateLimit.js";
import { publicRoute } from "../../middleware/routeAccess.js";
import { InvalidCredentialsError, authenticate, toAuthUserDTO, type RequestUser } from "./auth.service.js";
import { AuthError, authHandler, loginExpired, parseBody } from "./authErrors.js";
import { addFactor, consumeTotpCode, isSecondFactorRequired, stationName, writePasskey, writeTotp } from "./factorChanges.js";
import { usableMethods } from "./factorStatus.js";
import {
  authenticationOptions,
  registrationOptions,
  relyingParty,
  verifyAuthentication,
  verifyRegistration,
} from "./passkeys.js";
import {
  claimPendingLogin,
  clearCodeAttempts,
  countCodeAttempt,
  loadPendingLogin,
  startPendingLogin,
  type PendingLogin,
} from "./pendingLogin.js";
import { consumeRecoveryCode } from "./recoveryCodes.js";
import { hasSecondFactor } from "./secondFactors.js";
import { completeLogin, type LoginMethod } from "./session.js";
import { checkTotpSetup, finishTotpSetup, startTotpSetup } from "./totpSetup.js";
import { isTrustedDevice, trustDevice } from "./trustedDevices.js";

/**
 * Logging in (docs/briefs/v0.10.0-account-security.md, "How login behaves"). Each way ends in completeLogin(), the
 * only place that starts a session; everything before it leaves at most the pending-login cookie behind.
 */
export function registerLoginRoutes(router: Router): void {
  router.get("/config", publicRoute(), sessionRateLimit, (_req, res) => {
    const rp = relyingParty();
    const passkeys =
      "reason" in rp
        ? { available: false, rpId: null, reason: rp.reason }
        : { available: true, rpId: rp.rpId, reason: null };
    res.json({ passkeys } satisfies AuthConfigDTO);
  });

  router.post("/login", publicRoute(), loginIpRateLimit, loginRateLimit, authHandler(passwordLogin));

  router.post("/login/code", publicRoute(), loginIpRateLimit, authHandler(codeStep));
  router.post("/login/passkey/options", publicRoute(), loginOptionsRateLimit, authHandler(async (req, res) => {
    const pending = await loadSecondStep(req);
    res.json(await authenticationOptions("secondFactor", pending.id, pending.user.id));
  }));
  router.post("/login/passkey", publicRoute(), loginIpRateLimit, authHandler(passkeyStep));

  router.post("/passkey/options", publicRoute(), loginOptionsRateLimit, authHandler(async (_req, res) => {
    res.json(await authenticationOptions("login", ""));
  }));
  router.post("/passkey", publicRoute(), loginIpRateLimit, authHandler(passkeyLogin));

  // The station requires a second factor and this user has none yet: the password alone lets them set one up, and
  // the session follows only once that is done.
  router.post("/login/setup/totp", publicRoute(), loginOptionsRateLimit, authHandler(async (req, res) => {
    const pending = await loadSetup(req);
    res.json(await startTotpSetup(pending.user, pending.id));
  }));
  router.post("/login/setup/totp/confirm", publicRoute(), loginIpRateLimit, authHandler(async (req, res) => {
    const { code } = parseBody(TotpConfirmRequestSchema, req);
    const pending = await loadSetup(req);
    const { user, id } = pending;
    const { secretEnc, step } = await checkTotpSetup(user.id, id, code);
    await finishTotpSetup(id, secretEnc);
    await completeSetup(req, res, pending, "auth.totpEnabled", writeTotp(user.id, secretEnc, step));
  }));
  router.post("/login/setup/passkey/options", publicRoute(), loginOptionsRateLimit, authHandler(async (req, res) => {
    const pending = await loadSetup(req);
    res.json(await registrationOptions(pending.user, await stationName(), "loginSetup", pending.id));
  }));
  router.post("/login/setup/passkey", publicRoute(), loginIpRateLimit, authHandler(async (req, res) => {
    const { name, response } = parseBody(PasskeyRegisterRequestSchema, req);
    const pending = await loadSetup(req);
    const passkey = await verifyRegistration(response, "loginSetup", pending.id);
    await completeSetup(req, res, pending, "auth.passkeyAdded", writePasskey(pending.user.id, name, passkey), { name });
  }));
}

async function passwordLogin(req: Request, res: Response): Promise<void> {
  const { username, password } = parseBody(LoginRequestSchema, req);
  let user: RequestUser;
  try {
    user = await authenticate(username, password);
  } catch (err) {
    if (!(err instanceof InvalidCredentialsError)) throw err;
    // Unknown and known usernames are logged alike (no user id); the name is truncated (amendment 10).
    await auditRequest(req, res, {
      userId: null,
      action: "auth.loginFailed",
      targetType: "user",
      meta: { username: username.slice(0, AUDIT_TEXT_MAX), ip: req.ip ?? null },
    });
    throw new AuthError(401, "invalid username or password");
  }

  if (await hasSecondFactor(prisma, user.id)) {
    if (await isTrustedDevice(req, user)) {
      await finishLogin(req, res, user, "trustedDevice");
      return;
    }
    await startPendingLogin(res, user, "secondFactor");
    res.json({ status: "secondFactor", methods: await usableMethods(user.id) } satisfies LoginResponseDTO);
    return;
  }
  if (await isSecondFactorRequired()) {
    await startPendingLogin(res, user, "setup");
    res.json({ status: "setupRequired", username: user.username } satisfies LoginResponseDTO);
    return;
  }
  await finishLogin(req, res, user, "password");
}

async function finishLogin(req: Request, res: Response, user: RequestUser, method: LoginMethod): Promise<void> {
  await completeLogin(req, res, user, method);
  res.json({ status: "ok", user: toAuthUserDTO(user) } satisfies LoginResponseDTO);
}

/** A pending second step whose user still has a factor: one removed meanwhile means starting over. */
async function loadSecondStep(req: Request): Promise<PendingLogin> {
  const pending = await loadPendingLogin(req, "secondFactor");
  if (!(await hasSecondFactor(prisma, pending.user.id))) throw loginExpired();
  return pending;
}

/** A pending setup whose user still has no factor (checked again in the transaction that adds it). */
async function loadSetup(req: Request): Promise<PendingLogin> {
  const pending = await loadPendingLogin(req, "setup");
  if (await hasSecondFactor(prisma, pending.user.id)) throw loginExpired();
  return pending;
}

async function codeStep(req: Request, res: Response): Promise<void> {
  const { method, code, trustDevice: trust } = parseBody(LoginCodeRequestSchema, req);
  const pending = await loadSecondStep(req);
  const { user } = pending;
  await countCodeAttempt(user.id);
  const right = method === "totp" ? await consumeTotpCode(user.id, code) : await consumeRecoveryCode(user.id, code);
  if (!right) {
    await auditFailedStep(req, res, user, method);
    throw new AuthError(401, "the code is not right", "invalidCode");
  }
  await clearCodeAttempts(user.id);
  await finishSecondStep(req, res, pending, method, trust);
}

async function passkeyStep(req: Request, res: Response): Promise<void> {
  const { response, trustDevice: trust } = parseBody(LoginPasskeyRequestSchema, req);
  const pending = await loadSecondStep(req);
  if (!(await verifyAuthentication(response, "secondFactor", pending.id, pending.user.id))) {
    await auditFailedStep(req, res, pending.user, "passkeySecondStep");
    throw invalidPasskey();
  }
  await finishSecondStep(req, res, pending, "passkeySecondStep", trust);
}

async function finishSecondStep(
  req: Request,
  res: Response,
  pending: PendingLogin,
  method: LoginMethod,
  trust: boolean,
): Promise<void> {
  await claimPendingLogin(res, pending);
  if (trust) await trustDevice(req, res, pending.user);
  await finishLogin(req, res, pending.user, method);
}

/** A passkey alone: it proves the device and, by its user verification, the person, so no second step follows. */
async function passkeyLogin(req: Request, res: Response): Promise<void> {
  const { response } = parseBody(PasskeyLoginRequestSchema, req);
  const user = await verifyAuthentication(response, "login", "");
  if (!user) {
    await auditRequest(req, res, {
      userId: null,
      action: "auth.loginFailed",
      targetType: "user",
      meta: { method: "passkey", ip: req.ip ?? null },
    });
    throw invalidPasskey();
  }
  await finishLogin(req, res, user, "passkey");
}

async function completeSetup(
  req: Request,
  res: Response,
  pending: PendingLogin,
  action: "auth.totpEnabled" | "auth.passkeyAdded",
  write: Parameters<typeof addFactor>[1],
  meta: Record<string, unknown> = {},
): Promise<void> {
  const { user } = pending;
  await claimPendingLogin(res, pending);
  const recoveryCodes = await addFactor(user, write, { duringLogin: true });
  await auditRequest(req, res, { userId: user.id, action, targetType: "user", targetId: user.id, meta });
  await completeLogin(req, res, user, "setup");
  res.json({ user: toAuthUserDTO(user), recoveryCodes: recoveryCodes ?? [] } satisfies LoginSetupDoneDTO);
}

const invalidPasskey = () => new AuthError(401, "the passkey was not accepted", "invalidPasskey");

/** Worth a row of its own: whoever gets here already knows the password. */
async function auditFailedStep(req: Request, res: Response, user: RequestUser, method: LoginMethod): Promise<void> {
  await auditRequest(req, res, {
    userId: user.id,
    action: "auth.secondFactorFailed",
    targetType: "user",
    targetId: user.id,
    meta: { method, ip: req.ip ?? null },
  });
}
