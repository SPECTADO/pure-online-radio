import {
  RECOVERY_CODES_LOW,
  type AccountSecurityDTO,
  type AuthConfigDTO,
  type PasskeyUnavailableReason,
  type SecondFactorMethod,
  type UserDTO,
} from "@spectado/shared-types";
import { ApiError } from "./apiClient";

// Decisions of the two-step login and the Account security page, kept free of React and of the browser so they can be
// tested in plain Node (the components only draw what these return).

/** The api's machine-readable `code` of an error answer (`{ error, code }`), if it has one. */
export function apiErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const body = err.body;
  if (body && typeof body === "object" && "code" in body && typeof (body as { code: unknown }).code === "string") {
    return (body as { code: string }).code;
  }
  return null;
}

/** The browser's passkey dialog was closed or timed out: the user's choice, not a failure worth a red box. */
export function isCancelledCeremony(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  // @simplewebauthn/browser wraps the DOMException in a WebAuthnError: the original is its `cause`.
  const names = [err.name, (err.cause as { name?: unknown } | undefined)?.name];
  return names.some((name) => name === "NotAllowedError" || name === "AbortError");
}

export type SecurityErrorKind = "error" | "cancelled" | "expired";

export interface DescribedError {
  /** "expired": the half-finished login is gone, go back to the password step. "cancelled": the user closed the
   * browser's passkey dialog. */
  kind: SecurityErrorKind;
  message: string;
}

const NETWORK_MESSAGE = "Unable to reach the server. Please try again.";

/** One text per api error code of the account-security routes; anything else keeps the api's own message. */
export function describeSecurityError(err: unknown, fallback = "Request failed"): DescribedError {
  if (isCancelledCeremony(err)) {
    return { kind: "cancelled", message: "The passkey prompt was closed before it finished. Nothing was changed." };
  }
  if (!(err instanceof ApiError)) {
    return { kind: "error", message: err instanceof Error && err.message ? err.message : NETWORK_MESSAGE };
  }
  switch (apiErrorCode(err)) {
    case "loginExpired":
      return {
        kind: "expired",
        message: "Your sign-in timed out or was already used. Enter your username and password again.",
      };
    case "invalidCode":
      return { kind: "error", message: "That code did not work. Check it and try again (an app code changes every 30 seconds)." };
    case "invalidPasskey":
      return { kind: "error", message: "That passkey did not work. Try again or use another way to sign in." };
    case "tooManyAttempts":
      return {
        kind: "error",
        message: "Too many wrong codes. Wait a few minutes, or use a passkey if you have one.",
      };
    case "wrongPassword":
      return { kind: "error", message: "The current password is wrong." };
    case "factorRequired":
      return {
        kind: "error",
        message:
          err.message ||
          "Two-step login is required on this station, so the last way to confirm a login cannot be removed.",
      };
    case "setupExpired":
      return { kind: "error", message: "The setup took too long, or too many wrong codes were entered. Start it again." };
    case "passkeysUnavailable":
      return { kind: "error", message: "Passkeys cannot be used on this address. Use an OTP app instead." };
    default:
      if (err.status === 503) {
        return { kind: "error", message: "Two-step login needs a service that is not reachable right now. Try again in a moment." };
      }
      return { kind: "error", message: err.message || fallback };
  }
}

/** True when `hostname` is the passkeys' domain. A browser would also allow a subdomain of it, but the api accepts
 * only the address in PUBLIC_BASE_URL, whose host name the RP ID is. */
export function hostnameMatchesRpId(hostname: string, rpId: string | null): boolean {
  return rpId !== null && hostname.toLowerCase() === rpId.toLowerCase();
}

/** Whether a passkey can work in this very browser tab: the api allows them, the browser has WebAuthn and the page
 * is on the passkeys' domain (the panel may be opened through another host name than PUBLIC_BASE_URL's). */
export function passkeysUsableHere(
  config: AuthConfigDTO | undefined,
  hostname: string,
  browserSupportsWebAuthn: boolean,
): boolean {
  if (!config?.passkeys.available || !browserSupportsWebAuthn) return false;
  return hostnameMatchesRpId(hostname, config.passkeys.rpId);
}

/** Whether the second step shows the passkey button, given that the api listed it. With `/auth/config` unknown (the
 * request failed) the browser decides: hiding it could leave a passkey-only user no way in. */
export function passkeyStepUsable(
  config: AuthConfigDTO | undefined,
  hostname: string,
  browserSupportsWebAuthn: boolean,
): boolean {
  return config ? passkeysUsableHere(config, hostname, browserSupportsWebAuthn) : browserSupportsWebAuthn;
}

const isIpAddress = (hostname: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.startsWith("[");

/** Why a passkey cannot be added in this tab; null when it can (or while the config is not known). The tab counts as
 * well as the api's answer: PUBLIC_BASE_URL may be fine and the panel still be open over plain HTTP or by IP. */
export function passkeyHiddenText(
  config: AuthConfigDTO | undefined,
  tab: { hostname: string; isSecureContext: boolean },
  browserSupportsWebAuthn: boolean,
): string | null {
  if (!config || passkeysUsableHere(config, tab.hostname, browserSupportsWebAuthn)) return null;
  const { available, reason, rpId } = config.passkeys;
  if (!available) return passkeyUnavailableText(reason);
  const elsewhere = rpId && rpId !== "localhost" ? ` They work on ${rpId}.` : "";
  if (isIpAddress(tab.hostname)) return passkeyUnavailableText("ipAddress") + elsewhere;
  // Browsers hide WebAuthn on plain HTTP, so this comes before "not supported".
  if (!tab.isSecureContext) return passkeyUnavailableText("insecure") + elsewhere;
  if (!browserSupportsWebAuthn) return "This browser does not support passkeys.";
  return `Passkeys work only on the station's public address (PUBLIC_BASE_URL), which is ${rpId ?? "not set"}. You opened the panel on ${tab.hostname}.`;
}

/** Why passkeys are hidden, for the places that explain it (Account security). */
export function passkeyUnavailableText(reason: PasskeyUnavailableReason | null): string {
  if (reason === "insecure") {
    return "Passkeys need a secure (HTTPS) address. The panel is open over plain HTTP, so only an OTP app works here.";
  }
  if (reason === "ipAddress") {
    return "Passkeys need a host name, not an IP address. The panel is open by IP address, so only an OTP app works here.";
  }
  return "Passkeys are not available on this address.";
}

export interface SecondStepPlan {
  totp: boolean;
  recoveryCode: boolean;
  passkey: boolean;
  /** Which code form to show first; null when only a passkey (or nothing) can work. */
  initialCode: "totp" | "recoveryCode" | null;
  /** Nothing the api listed can work in this browser. */
  none: boolean;
}

/** What the second step offers: what the api listed, minus the passkey where it cannot work in this tab. */
export function secondStepPlan(methods: readonly SecondFactorMethod[], passkeyUsable: boolean): SecondStepPlan {
  const totp = methods.includes("totp");
  const recoveryCode = methods.includes("recoveryCode");
  const passkey = methods.includes("passkey") && passkeyUsable;
  return {
    totp,
    recoveryCode,
    passkey,
    initialCode: totp ? "totp" : recoveryCode ? "recoveryCode" : null,
    none: !totp && !recoveryCode && !passkey,
  };
}

/** An OTP as typed or pasted ("123 456", "123-456"): digits only, at most six. */
export function cleanTotpInput(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

/** A recovery code as typed or pasted: surrounding space dropped, the api ignores inner spaces and dashes. */
export function cleanRecoveryInput(value: string): string {
  return value.trim();
}

/** A name for the next passkey that does not repeat one the user already has. */
export function suggestPasskeyName(existing: readonly string[]): string {
  const taken = new Set(existing.map((n) => n.trim().toLowerCase()));
  if (!taken.has("passkey")) return "Passkey";
  for (let n = 2; n <= existing.length + 2; n++) {
    if (!taken.has(`passkey ${n}`)) return `Passkey ${n}`;
  }
  return "Passkey";
}

/** The recovery codes as a plain-text file for download or copy. Nothing in it names the station or the account. */
export function recoveryCodesText(codes: readonly string[], when: Date = new Date()): string {
  return [
    "Recovery codes",
    `Made ${when.toISOString().slice(0, 10)}`,
    "",
    "Each code works once, instead of an app code or a passkey, when you sign in.",
    "Keep them somewhere safe and private.",
    "",
    ...codes,
    "",
  ].join("\n");
}

export const RECOVERY_CODES_FILENAME = "recovery-codes.txt";

export function hasAnyFactor(security: Pick<AccountSecurityDTO, "totp" | "passkeys">): boolean {
  return security.totp.enabled || security.passkeys.length > 0;
}

/** While the station requires a factor, neither the last one nor the last one that still works can be removed (the api
 * answers 409 "factorRequired", `removeFactor`). `target`: "totp" or the id of a passkey. */
export function removalBlocked(security: AccountSecurityDTO, target: string): boolean {
  if (!security.required) return false;
  const factors = security.passkeys.map(({ id, usable }) => ({ id, usable }));
  if (security.totp.enabled) factors.push({ id: "totp", usable: security.totp.usable });
  const left = factors.filter((factor) => factor.id !== target);
  return left.length === 0 || (factors.some((f) => f.usable) && !left.some((f) => f.usable));
}

export const LAST_FACTOR_TEXT =
  "Two-step login is required on this station, so your last working way to confirm a login cannot be removed. Add another one first.";

/** Warn when only a few recovery codes are left (and there is something they back up). */
export function recoveryCodesLow(security: Pick<AccountSecurityDTO, "totp" | "passkeys" | "recoveryCodesLeft">): boolean {
  return hasAnyFactor(security) && security.recoveryCodesLeft <= RECOVERY_CODES_LOW;
}

/** The users table's "Two-step login" cell: "None", "OTP", "2 passkeys" or "OTP + 1 passkey". */
export function twoFactorSummary(twoFactor: UserDTO["twoFactor"]): string {
  const parts: string[] = [];
  if (twoFactor.totp) parts.push("OTP");
  if (twoFactor.passkeys > 0) parts.push(`${twoFactor.passkeys} ${twoFactor.passkeys === 1 ? "passkey" : "passkeys"}`);
  return parts.length > 0 ? parts.join(" + ") : "None";
}

export function hasTwoFactor(twoFactor: UserDTO["twoFactor"]): boolean {
  return twoFactor.totp || twoFactor.passkeys > 0;
}

/** Confirmation text for switching the requirement on or off. */
export function requirementConfirmText(turningOn: boolean): string {
  return turningOn
    ? "Everyone who has no OTP app or passkey will have to set one up at their next login. Nobody is interrupted while logged in: it applies when each user logs in again, which happens within a week at the latest. Use Log out everywhere on a user to apply it to them at once."
    : "Users will be able to remove their second factor again. Accounts that already have one keep it until they remove it.";
}
