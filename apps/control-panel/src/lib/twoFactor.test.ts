import { describe, expect, it } from "vitest";
import type { AccountSecurityDTO, AuthConfigDTO } from "@spectado/shared-types";
import { ApiError } from "./apiClient";
import {
  apiErrorCode,
  cleanRecoveryInput,
  cleanTotpInput,
  describeSecurityError,
  hasAnyFactor,
  hostnameMatchesRpId,
  isCancelledCeremony,
  passkeyHiddenText,
  passkeyStepUsable,
  passkeysUsableHere,
  recoveryCodesLow,
  recoveryCodesText,
  removalBlocked,
  requirementConfirmText,
  secondStepPlan,
  suggestPasskeyName,
  twoFactorSummary,
} from "./twoFactor";

const apiError = (status: number, code?: string, error = "boom") => new ApiError(status, { error, ...(code ? { code } : {}) }, error);

const security = (over: Partial<AccountSecurityDTO> = {}): AccountSecurityDTO => ({
  totp: { enabled: false, enabledAt: null, usable: true },
  passkeys: [],
  recoveryCodesLeft: 10,
  trustedDevices: [],
  required: false,
  ...over,
});
const passkey = (id: string) => ({ id, name: id, createdAt: "2026-12-01T00:00:00.000Z", lastUsedAt: null, usable: true });

describe("apiErrorCode", () => {
  it("reads the code of an api error", () => {
    expect(apiErrorCode(apiError(401, "invalidCode"))).toBe("invalidCode");
  });
  it("is null without a code or for other errors", () => {
    expect(apiErrorCode(apiError(400))).toBeNull();
    expect(apiErrorCode(new Error("x"))).toBeNull();
    expect(apiErrorCode(new ApiError(500, "plain text"))).toBeNull();
  });
});

describe("isCancelledCeremony", () => {
  it("recognises the browser's cancel and abort, also inside a wrapper", () => {
    const named = (name: string) => Object.assign(new Error("x"), { name });
    expect(isCancelledCeremony(named("NotAllowedError"))).toBe(true);
    expect(isCancelledCeremony(named("AbortError"))).toBe(true);
    expect(isCancelledCeremony(new Error("wrapped", { cause: named("NotAllowedError") }))).toBe(true);
  });
  it("does not hide real failures", () => {
    expect(isCancelledCeremony(named("InvalidStateError"))).toBe(false);
    expect(isCancelledCeremony(apiError(401, "invalidPasskey"))).toBe(false);
    expect(isCancelledCeremony("NotAllowedError")).toBe(false);
  });
  function named(name: string) {
    return Object.assign(new Error("x"), { name });
  }
});

describe("describeSecurityError", () => {
  it("sends an expired login back to the first step", () => {
    expect(describeSecurityError(apiError(401, "loginExpired")).kind).toBe("expired");
  });
  it("gives each api code its own text", () => {
    expect(describeSecurityError(apiError(401, "invalidCode")).message).toMatch(/code did not work/);
    expect(describeSecurityError(apiError(401, "invalidPasskey")).message).toMatch(/passkey did not work/);
    expect(describeSecurityError(apiError(429, "tooManyAttempts")).message).toMatch(/Too many/);
    expect(describeSecurityError(apiError(400, "wrongPassword")).message).toBe("The current password is wrong.");
    expect(describeSecurityError(apiError(400, "setupExpired")).message).toMatch(/Start it again/);
    expect(describeSecurityError(apiError(409, "passkeysUnavailable")).message).toMatch(/OTP app/);
  });
  it("shows the api's own text for a refused last factor", () => {
    const err = apiError(409, "factorRequired", "your account needs a second factor");
    expect(describeSecurityError(err).message).toBe("your account needs a second factor");
  });
  it("explains a 503 and keeps other messages", () => {
    expect(describeSecurityError(apiError(503)).message).toMatch(/not reachable/);
    expect(describeSecurityError(apiError(500, undefined, "kaput")).message).toBe("kaput");
  });
  it("treats a cancelled passkey prompt as a quiet note", () => {
    const err = Object.assign(new Error("x"), { name: "NotAllowedError" });
    expect(describeSecurityError(err).kind).toBe("cancelled");
  });
  it("covers a network failure and an unknown throw", () => {
    expect(describeSecurityError(new Error("The authenticator was previously registered")).message).toMatch(/previously/);
    expect(describeSecurityError("nope").message).toMatch(/Unable to reach/);
  });
});

describe("passkeys on this host", () => {
  const config = (over: Partial<AuthConfigDTO["passkeys"]> = {}): AuthConfigDTO => ({
    passkeys: { available: true, rpId: "radio.example.com", reason: null, ...over },
  });
  it("matches the domain only: the api refuses every other origin, a subdomain too", () => {
    expect(hostnameMatchesRpId("radio.example.com", "radio.example.com")).toBe(true);
    expect(hostnameMatchesRpId("RADIO.example.com", "radio.example.com")).toBe(true);
    expect(hostnameMatchesRpId("panel.radio.example.com", "radio.example.com")).toBe(false);
    expect(hostnameMatchesRpId("evilradio.example.com", "radio.example.com")).toBe(false);
    expect(hostnameMatchesRpId("example.com", "radio.example.com")).toBe(false);
    expect(hostnameMatchesRpId("localhost", null)).toBe(false);
  });
  it("needs the api, the browser and the host", () => {
    expect(passkeysUsableHere(config(), "radio.example.com", true)).toBe(true);
    expect(passkeysUsableHere(config(), "radio.example.com", false)).toBe(false);
    expect(passkeysUsableHere(config(), "10.0.0.5", true)).toBe(false);
    expect(passkeysUsableHere(config({ available: false, rpId: null, reason: "insecure" }), "localhost", true)).toBe(false);
    expect(passkeysUsableHere(undefined, "radio.example.com", true)).toBe(false);
  });
  it("at the second step an unknown config leaves the decision to the browser", () => {
    expect(passkeyStepUsable(undefined, "radio.example.com", true)).toBe(true);
    expect(passkeyStepUsable(undefined, "radio.example.com", false)).toBe(false);
    expect(passkeyStepUsable(config(), "radio.example.com", true)).toBe(true);
    expect(passkeyStepUsable(config(), "other.example.com", true)).toBe(false);
  });
  it("says why passkeys cannot be added in this tab", () => {
    const text = (hostname: string, isSecureContext: boolean, supported: boolean, cfg = config()) =>
      passkeyHiddenText(cfg, { hostname, isSecureContext }, supported);
    expect(text("radio.example.com", true, true)).toBeNull();
    expect(passkeyHiddenText(undefined, { hostname: "x", isSecureContext: true }, true)).toBeNull();
    // Plain HTTP hides WebAuthn: not the browser's fault.
    expect(text("192.168.1.5", false, false)).toMatch(/not an IP address.*radio\.example\.com/);
    expect(text("[::1]", true, true)).toMatch(/not an IP address/);
    expect(text("radio.example.com", false, false)).toMatch(/plain HTTP/);
    expect(text("radio.example.com", true, false)).toBe("This browser does not support passkeys.");
    expect(text("other.example.com", true, true)).toMatch(/PUBLIC_BASE_URL.*radio\.example\.com.*other\.example\.com/);
    expect(text("192.168.1.5", false, false, config({ rpId: "localhost" }))).not.toContain("localhost");
    expect(text("radio.example.com", true, true, config({ available: false, rpId: null, reason: "insecure" }))).toMatch(/plain HTTP/);
  });
});

describe("secondStepPlan", () => {
  it("offers only what the api listed", () => {
    const plan = secondStepPlan(["totp", "recoveryCode"], true);
    expect(plan).toMatchObject({ totp: true, recoveryCode: true, passkey: false, initialCode: "totp", none: false });
  });
  it("drops a passkey that cannot work in this tab", () => {
    expect(secondStepPlan(["passkey", "recoveryCode"], false)).toMatchObject({ passkey: false, initialCode: "recoveryCode", none: false });
  });
  it("starts with the passkey button when no code can be used", () => {
    expect(secondStepPlan(["passkey"], true)).toMatchObject({ passkey: true, initialCode: null, none: false });
  });
  it("reports that nothing can work", () => {
    expect(secondStepPlan(["passkey"], false).none).toBe(true);
    expect(secondStepPlan([], true).none).toBe(true);
  });
});

describe("code input", () => {
  it("keeps six digits from a pasted code with spaces or dashes", () => {
    expect(cleanTotpInput("123 456")).toBe("123456");
    expect(cleanTotpInput("123-456 789")).toBe("123456");
    expect(cleanTotpInput("abc12")).toBe("12");
  });
  it("trims a recovery code only", () => {
    expect(cleanRecoveryInput("  ab12-cd34 ")).toBe("ab12-cd34");
  });
});

describe("suggestPasskeyName", () => {
  it("avoids a name that is taken", () => {
    expect(suggestPasskeyName([])).toBe("Passkey");
    expect(suggestPasskeyName(["Passkey"])).toBe("Passkey 2");
    expect(suggestPasskeyName(["passkey", "Passkey 2"])).toBe("Passkey 3");
  });
});

describe("recoveryCodesText", () => {
  it("lists the codes without naming an account", () => {
    const text = recoveryCodesText(["aaaa-bbbb", "cccc-dddd"], new Date("2026-12-17T10:00:00Z"));
    expect(text).toContain("aaaa-bbbb\ncccc-dddd");
    expect(text).toContain("2026-12-17");
  });
});

describe("account page decisions", () => {
  it("knows when there is a factor", () => {
    expect(hasAnyFactor(security())).toBe(false);
    expect(hasAnyFactor(security({ passkeys: [passkey("a")] }))).toBe(true);
    expect(hasAnyFactor(security({ totp: { enabled: true, enabledAt: null, usable: true } }))).toBe(true);
  });
  it("blocks removing the last factor only while required", () => {
    const totpOnly = security({ required: true, totp: { enabled: true, enabledAt: null, usable: true } });
    expect(removalBlocked(totpOnly, "totp")).toBe(true);
    expect(removalBlocked({ ...totpOnly, required: false }, "totp")).toBe(false);
    const both = { ...totpOnly, passkeys: [passkey("a")] };
    expect(removalBlocked(both, "totp")).toBe(false);
    expect(removalBlocked(both, "a")).toBe(false);
    const onePasskey = security({ required: true, passkeys: [passkey("a")] });
    expect(removalBlocked(onePasskey, "a")).toBe(true);
    expect(removalBlocked({ ...onePasskey, passkeys: [passkey("a"), passkey("b")] }, "a")).toBe(false);
  });
  it("a factor that no longer works may go, but does not stand in for the last working one", () => {
    const dead = { ...passkey("dead"), usable: false };
    const withDead = security({ required: true, totp: { enabled: true, enabledAt: null, usable: true }, passkeys: [dead] });
    expect(removalBlocked(withDead, "totp")).toBe(true);
    expect(removalBlocked(withDead, "dead")).toBe(false);
    expect(removalBlocked(security({ required: true, passkeys: [dead] }), "dead")).toBe(true);
    expect(removalBlocked(security({ required: true, passkeys: [dead, { ...dead, id: "b" }] }), "dead")).toBe(false);
  });
  it("warns from RECOVERY_CODES_LOW codes down, but only with a factor", () => {
    const withFactor = { passkeys: [passkey("a")], totp: { enabled: false, enabledAt: null, usable: true } };
    expect(recoveryCodesLow({ ...withFactor, recoveryCodesLeft: 4 })).toBe(false);
    expect(recoveryCodesLow({ ...withFactor, recoveryCodesLeft: 3 })).toBe(true);
    expect(recoveryCodesLow({ ...withFactor, recoveryCodesLeft: 0 })).toBe(true);
    expect(recoveryCodesLow({ passkeys: [], totp: { enabled: false, enabledAt: null, usable: true }, recoveryCodesLeft: 0 })).toBe(false);
  });
});

describe("users table", () => {
  it("summarises the second factors", () => {
    expect(twoFactorSummary({ totp: false, passkeys: 0 })).toBe("None");
    expect(twoFactorSummary({ totp: true, passkeys: 0 })).toBe("OTP");
    expect(twoFactorSummary({ totp: false, passkeys: 1 })).toBe("1 passkey");
    expect(twoFactorSummary({ totp: true, passkeys: 3 })).toBe("OTP + 3 passkeys");
  });
  it("says the requirement applies at the next login", () => {
    expect(requirementConfirmText(true)).toMatch(/next login/);
    expect(requirementConfirmText(false)).not.toMatch(/next login/);
  });
});
