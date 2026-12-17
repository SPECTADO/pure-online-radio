// What the panel sends for every step of the two-step login and the Account security page: path, method and body.
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
vi.mock("./apiClient", () => {
  const record =
    (method: string) =>
    async (path: string, body?: unknown): Promise<unknown> => {
      calls.list.push([method, path, body]);
      return path.endsWith("/options") ? { challenge: path } : { answer: path };
    };
  return { apiClient: { get: record("GET"), post: record("POST"), patch: record("PATCH"), delete: record("DELETE") } };
});
const browser = vi.hoisted(() => ({ startAuthentication: vi.fn(), startRegistration: vi.fn(), supported: vi.fn() }));
vi.mock("@simplewebauthn/browser", () => ({
  startAuthentication: browser.startAuthentication,
  startRegistration: browser.startRegistration,
  browserSupportsWebAuthn: browser.supported,
}));

const { twoFactorApi } = await import("./twoFactorApi");
const { webAuthnSupported } = await import("./webauthn");

beforeEach(() => {
  calls.list = [];
  browser.startAuthentication.mockReset().mockResolvedValue({ id: "signed" });
  browser.startRegistration.mockReset().mockResolvedValue({ id: "created" });
});

describe("passkey ceremonies", () => {
  it.each([
    ["second step", () => twoFactorApi.loginWithPasskey(true), "/auth/login/passkey", {}, { response: { id: "signed" }, trustDevice: true }],
    ["passkey alone", () => twoFactorApi.loginWithPasskeyOnly(), "/auth/passkey", {}, { response: { id: "signed" } }],
  ])("%s: the browser signs the api's challenge", async (_name, run, path, first, second) => {
    await expect(run()).resolves.toEqual({ answer: path });
    expect(calls.list).toEqual([["POST", `${path}/options`, first], ["POST", path, second]]);
    expect(browser.startAuthentication).toHaveBeenCalledWith({ optionsJSON: { challenge: `${path}/options` } });
  });

  it.each([
    ["required setup", () => twoFactorApi.loginSetupPasskey("Laptop"), "/auth/login/setup/passkey", {}],
    ["own account", () => twoFactorApi.addPasskey("pw", "Laptop"), "/auth/passkeys", { currentPassword: "pw" }],
  ])("%s: a new passkey is made from the api's options", async (_name, run, path, first) => {
    await run();
    expect(calls.list).toEqual([
      ["POST", `${path}/options`, first],
      ["POST", path, { name: "Laptop", response: { id: "created" } }],
    ]);
  });

  it("a dialog cancelled in the browser sends nothing more and reaches the caller", async () => {
    browser.startAuthentication.mockRejectedValue(new DOMException("cancelled", "NotAllowedError"));
    await expect(twoFactorApi.loginWithPasskeyOnly()).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(calls.list).toHaveLength(1);
  });

  it("a browser that fails while being asked counts as one without passkeys", () => {
    browser.supported.mockReturnValueOnce(true).mockImplementationOnce(() => {
      throw new Error("no window");
    });
    expect(webAuthnSupported()).toBe(true);
    expect(webAuthnSupported()).toBe(false);
  });
});

it("every other call goes to its route with the password where one is asked", async () => {
  await twoFactorApi.authConfig();
  await twoFactorApi.loginWithCode({ method: "totp", code: "123456", trustDevice: false });
  await twoFactorApi.loginSetupTotp();
  await twoFactorApi.loginSetupTotpConfirm("123456");
  await twoFactorApi.security();
  await twoFactorApi.totpSetup("pw");
  await twoFactorApi.totpConfirm("123456");
  await twoFactorApi.totpDisable("pw");
  await twoFactorApi.renamePasskey("a/b", "New");
  await twoFactorApi.removePasskey("a/b", "pw");
  await twoFactorApi.regenerateRecoveryCodes("pw");
  await twoFactorApi.removeTrustedDevice("a/b");
  await twoFactorApi.removeAllTrustedDevices();
  await twoFactorApi.resetUserTwoFactor("u1");
  await twoFactorApi.securitySettings();
  await twoFactorApi.setRequireTwoFactor(true);
  const fresh = { cache: "no-cache" };
  const pw = { currentPassword: "pw" };
  expect(calls.list).toEqual([
    ["GET", "/auth/config", undefined],
    ["POST", "/auth/login/code", { method: "totp", code: "123456", trustDevice: false }],
    ["POST", "/auth/login/setup/totp", {}],
    ["POST", "/auth/login/setup/totp/confirm", { code: "123456" }],
    ["GET", "/auth/security", fresh],
    ["POST", "/auth/totp/setup", pw],
    ["POST", "/auth/totp/confirm", { code: "123456" }],
    ["POST", "/auth/totp/disable", pw],
    ["PATCH", "/auth/passkeys/a%2Fb", { name: "New" }],
    ["POST", "/auth/passkeys/a%2Fb/remove", pw],
    ["POST", "/auth/recovery-codes", pw],
    ["DELETE", "/auth/trusted-devices/a%2Fb", undefined],
    ["DELETE", "/auth/trusted-devices", undefined],
    ["POST", "/users/u1/reset-two-factor", undefined],
    ["GET", "/settings/security", fresh],
    ["PATCH", "/settings/security", { requireTwoFactor: true }],
  ]);
});
