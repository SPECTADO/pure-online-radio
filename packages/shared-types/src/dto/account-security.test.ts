import { describe, expect, it } from "vitest";
import {
  LoginCodeRequestSchema,
  LoginPasskeyRequestSchema,
  LoginResponseSchema,
  PASSKEY_NAME_MAX,
  PasskeyRegisterRequestSchema,
  UpdateSecuritySettingsRequestSchema,
  WebAuthnResponseSchema,
} from "./account-security.js";

const credential = { id: "abc_-1", rawId: "abc_-1", type: "public-key" as const, response: { clientDataJSON: "e30" } };

describe("login answers", () => {
  const user = { id: "u", username: "alice", displayName: null, role: "MANAGER", permissions: [] };

  it("only `ok` carries a user", () => {
    expect(LoginResponseSchema.parse({ status: "ok", user }).status).toBe("ok");
    expect(LoginResponseSchema.safeParse({ status: "ok" }).success).toBe(false);
    // A half-finished login that names the account's data anyway loses it.
    expect(LoginResponseSchema.parse({ status: "secondFactor", methods: ["totp"], user })).toEqual({
      status: "secondFactor",
      methods: ["totp"],
    });
  });

  it("refuses a method or a status it does not know", () => {
    expect(LoginResponseSchema.safeParse({ status: "secondFactor", methods: ["sms"] }).success).toBe(false);
    expect(LoginResponseSchema.safeParse({ status: "maybe" }).success).toBe(false);
  });
});

describe("login requests", () => {
  it("a browser is trusted only when asked for", () => {
    expect(LoginCodeRequestSchema.parse({ method: "totp", code: "123456" }).trustDevice).toBe(false);
    expect(LoginPasskeyRequestSchema.parse({ response: credential }).trustDevice).toBe(false);
  });

  it("a passkey is not a code, and unknown or oversized fields are refused", () => {
    expect(LoginCodeRequestSchema.safeParse({ method: "passkey", code: "1" }).success).toBe(false);
    expect(LoginCodeRequestSchema.safeParse({ method: "totp", code: "1", userId: "u" }).success).toBe(false);
    expect(LoginCodeRequestSchema.safeParse({ method: "totp", code: "1".repeat(65) }).success).toBe(false);
  });

  it("a WebAuthn answer needs base64url ids of a bounded size", () => {
    expect(WebAuthnResponseSchema.parse(credential).clientExtensionResults).toEqual({});
    for (const id of ["", "a b", "a/b", "x".repeat(2049)]) {
      expect(WebAuthnResponseSchema.safeParse({ ...credential, id }).success, id.slice(0, 5)).toBe(false);
    }
  });
});

it("a passkey name is trimmed, not empty and bounded", () => {
  const parse = (name: string) => PasskeyRegisterRequestSchema.safeParse({ name, response: credential });
  expect(parse("  Laptop ").data?.name).toBe("Laptop");
  expect(parse("   ").success).toBe(false);
  expect(parse("x".repeat(PASSKEY_NAME_MAX + 1)).success).toBe(false);
});

it("the requirement switch takes a real boolean and nothing else", () => {
  expect(UpdateSecuritySettingsRequestSchema.safeParse({ requireTwoFactor: "false" }).success).toBe(false);
  expect(UpdateSecuritySettingsRequestSchema.safeParse({ requireTwoFactor: true, name: "x" }).success).toBe(false);
});
