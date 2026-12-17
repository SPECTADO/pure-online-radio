import { isIP } from "node:net";
import { prisma } from "@spectado/database";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { cose, decodeAttestationObject, isoBase64URL } from "@simplewebauthn/server/helpers";
import type { z } from "zod";
import type { PasskeyUnavailableReason, WebAuthnResponseSchema } from "@spectado/shared-types";
import { config } from "../../config/env.js";
import { logger } from "../../logger.js";
import { loadActiveUser, type RequestUser } from "./auth.service.js";
import { AuthError, passkeysUnavailable, setupExpired } from "./authErrors.js";
import { loginState, sha256 } from "./loginState.js";

/**
 * Passkeys (WebAuthn), verified by @simplewebauthn/server. The domain and the origin they belong to come only from
 * PUBLIC_BASE_URL, never from a request header: a header is the attacker's to choose. User verification (fingerprint,
 * face or PIN) is always required, which is what makes a passkey two factors by itself.
 */

type WebAuthnResponse = z.output<typeof WebAuthnResponseSchema>;

export interface RelyingParty {
  rpId: string;
  origins: string[];
}

/** What passkeys belong to on this install, or why browsers would refuse them here. */
export function relyingParty(): RelyingParty | { reason: PasskeyUnavailableReason } {
  let url: URL;
  try {
    // Compose passes an empty string for an unset variable, which means the default (config/env.ts).
    url = new URL(config.publicBaseUrl || "http://localhost");
  } catch {
    return { reason: "insecure" };
  }
  const host = url.hostname;
  if (isIP(host.replace(/^\[|\]$/g, "")) !== 0) return { reason: "ipAddress" };
  const localhost = host === "localhost" || host.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localhost)) return { reason: "insecure" };
  const origins = [url.origin];
  // The panel's own Vite dev server (pnpm run dev).
  if (!config.isProduction && host === "localhost") origins.push("http://localhost:5173");
  return { rpId: host, origins };
}

export function requireRelyingParty(): RelyingParty {
  const rp = relyingParty();
  if ("reason" in rp) throw passkeysUnavailable();
  return rp;
}

/** The domain passkeys are made for now; null where they cannot be used. One of another domain is dead. */
export function currentRpId(): string | null {
  const rp = relyingParty();
  return "reason" in rp ? null : rp.rpId;
}

// --- challenges ---

const CHALLENGE_SECONDS = 5 * 60;

/** What a challenge was made for. An answer to one is never accepted for another. */
export type PasskeyFlow = "login" | "secondFactor" | "register" | "loginSetup";

interface StoredChallenge {
  flow: PasskeyFlow;
  owner: string;
}

/** `owner`: the pending login or the session the challenge belongs to; empty for a login with a passkey alone. */
async function rememberChallenge(challenge: string, flow: PasskeyFlow, owner: string): Promise<void> {
  const stored: StoredChallenge = { flow, owner: sha256(owner) };
  await loginState.set("passkey-challenge", challenge, stored, CHALLENGE_SECONDS);
}

/** The challenge the browser signed, if it is ours, unused and made for this flow and owner. Used up either way. */
async function takeChallenge(response: WebAuthnResponse, flow: PasskeyFlow, owner: string): Promise<string | null> {
  let challenge: unknown;
  try {
    const clientData = Buffer.from(String(response.response.clientDataJSON), "base64url").toString("utf8");
    challenge = (JSON.parse(clientData) as { challenge?: unknown } | null)?.challenge;
  } catch {
    return null;
  }
  if (typeof challenge !== "string" || challenge === "") return null;
  const stored = await loginState.take<StoredChallenge>("passkey-challenge", challenge);
  return stored && stored.flow === flow && stored.owner === sha256(owner) ? challenge : null;
}

/** The answer says only "refused"; the operator finds the reason here (typically a wrong PUBLIC_BASE_URL). */
function logRefused(err: unknown): void {
  const reason = err instanceof Error ? err.message.slice(0, 300) : "unknown";
  logger.info({ reason }, "[auth] a passkey was refused");
}

// --- registration ---

/** Named explicitly so a Node upgrade does not silently change which keys are accepted. */
const ALGORITHMS = [cose.COSEALG.ES256, cose.COSEALG.EdDSA, cose.COSEALG.RS256];
const TRANSPORTS = new Set(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"]);

export async function registrationOptions(
  user: RequestUser,
  rpName: string,
  flow: "register" | "loginSetup",
  owner: string,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const rp = requireRelyingParty();
  const existing = await prisma.passkey.findMany({
    where: { userId: user.id },
    select: { credentialId: true, transports: true },
  });
  const options = await generateRegistrationOptions({
    rpName,
    rpID: rp.rpId,
    userName: user.username,
    userDisplayName: user.displayName ?? user.username,
    userID: new TextEncoder().encode(user.id),
    attestationType: "none",
    excludeCredentials: existing.map((key) => ({ id: key.credentialId, transports: key.transports })),
    // Discoverable, so that it can log in without a username.
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    supportedAlgorithmIDs: ALGORITHMS,
    timeout: CHALLENGE_SECONDS * 1000,
  });
  await rememberChallenge(options.challenge, flow, owner);
  return options;
}

/** The columns of a Passkey row that the browser's answer decides. */
export interface NewPasskey {
  credentialId: string;
  publicKey: Uint8Array<ArrayBuffer>;
  counter: bigint;
  transports: string[];
  rpId: string;
}

/**
 * We ask for no attestation, so a certificate in the answer was put there by the client. Refused before the library
 * sees it: for some formats it would download a revocation list from an address inside that certificate, and the api
 * opens addresses chosen by others only through lib/safeFetch.ts. A bare self-signature ("packed" without x5c) is
 * what some authenticators send for "none".
 */
function assertNoCertificates(attestationObject: unknown): void {
  const decoded = decodeAttestationObject(isoBase64URL.toBuffer(String(attestationObject)));
  const format = decoded.get("fmt");
  if (format === "none") return;
  if (format === "packed" && decoded.get("attStmt").get("x5c") === undefined) return;
  throw new Error(`unrequested attestation "${String(format).slice(0, 40)}"`);
}

export async function verifyRegistration(
  response: WebAuthnResponse,
  flow: "register" | "loginSetup",
  owner: string,
): Promise<NewPasskey> {
  const rp = requireRelyingParty();
  const expectedChallenge = await takeChallenge(response, flow, owner);
  if (!expectedChallenge) throw setupExpired();
  try {
    assertNoCertificates(response.response.attestationObject);
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response: response as unknown as RegistrationResponseJSON,
      expectedChallenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpId,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    });
    if (!verified) throw new Error("not verified");
    const { credential } = registrationInfo;
    const transports: unknown = response.response.transports;
    return {
      credentialId: credential.id,
      publicKey: new Uint8Array(credential.publicKey),
      counter: BigInt(credential.counter),
      transports: Array.isArray(transports) ? [...new Set(transports.filter((t) => TRANSPORTS.has(t)))] : [],
      rpId: rp.rpId,
    };
  } catch (err) {
    logRefused(err);
    // 400, not 401: on the account page a 401 means that the session expired.
    throw new AuthError(400, "the passkey could not be verified", "invalidPasskey");
  }
}

// --- authentication ---

/** `userId`: the user of the second step, whose passkeys the browser may offer. Without it the browser offers every
 * passkey it has for this domain (login with a passkey alone). */
export async function authenticationOptions(
  flow: "login" | "secondFactor",
  owner: string,
  userId?: string,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const rp = requireRelyingParty();
  let allowCredentials: { id: string; transports: string[] }[] | undefined;
  if (userId !== undefined) {
    const keys = await prisma.passkey.findMany({
      where: { userId, rpId: rp.rpId },
      select: { credentialId: true, transports: true },
    });
    // An empty list would mean "any passkey" to the browser.
    if (keys.length === 0) throw passkeysUnavailable();
    allowCredentials = keys.map((key) => ({ id: key.credentialId, transports: key.transports }));
  }
  const options = await generateAuthenticationOptions({
    rpID: rp.rpId,
    allowCredentials,
    userVerification: "required",
    timeout: CHALLENGE_SECONDS * 1000,
  });
  await rememberChallenge(options.challenge, flow, owner);
  return options;
}

/**
 * The active user whose passkey signed our challenge, or null whatever the reason: an unknown passkey, a deactivated
 * user and a bad signature look the same from outside. `userId` (second step): only this user's passkeys count.
 */
export async function verifyAuthentication(
  response: WebAuthnResponse,
  flow: "login" | "secondFactor",
  owner: string,
  userId?: string,
): Promise<RequestUser | null> {
  const rp = requireRelyingParty();
  const expectedChallenge = await takeChallenge(response, flow, owner);
  if (!expectedChallenge) return null;

  const passkey = await prisma.passkey.findUnique({ where: { credentialId: response.id } });
  if (!passkey || passkey.rpId !== rp.rpId || (userId !== undefined && passkey.userId !== userId)) return null;
  const user = await loadActiveUser(passkey.userId);
  if (!user) return null;
  // The user id the passkey itself was made with (registrationOptions).
  const { userHandle } = response.response;
  if (userHandle != null && userHandle !== Buffer.from(user.id).toString("base64url")) return null;

  let newCounter: number;
  try {
    const result = await verifyAuthenticationResponse({
      response: response as unknown as AuthenticationResponseJSON,
      expectedChallenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpId,
      credential: { id: passkey.credentialId, publicKey: new Uint8Array(passkey.publicKey), counter: Number(passkey.counter) },
      requireUserVerification: true,
    });
    if (!result.verified) return null;
    newCounter = result.authenticationInfo.newCounter;
  } catch (err) {
    logRefused(err);
    return null;
  }
  // Only from the counter it was checked against: a copied authenticator used in parallel loses, and so does a
  // passkey that was removed in the meantime.
  const { count } = await prisma.passkey.updateMany({
    where: { id: passkey.id, counter: passkey.counter },
    data: { counter: BigInt(newCounter), lastUsedAt: new Date() },
  });
  return count === 1 ? user : null;
}
