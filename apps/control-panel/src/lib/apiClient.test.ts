import { describe, expect, it } from "vitest";
import { isRefreshExempt } from "./apiClient";

describe("isRefreshExempt", () => {
  it("never refreshes on a 401 of a login step", () => {
    for (const path of [
      "/auth/login",
      "/auth/refresh",
      "/auth/login/code",
      "/auth/login/passkey",
      "/auth/login/passkey/options",
      "/auth/login/setup/totp",
      "/auth/login/setup/passkey/options",
      "/auth/passkey",
      "/auth/passkey/options",
    ]) {
      expect(isRefreshExempt(path), path).toBe(true);
    }
  });
  it("still refreshes for own-account routes, including /auth/passkeys", () => {
    for (const path of [
      "/auth/me",
      "/auth/passkeys",
      "/auth/passkeys/options",
      "/auth/passkeys/abc/remove",
      "/auth/totp/setup",
      "/auth/security",
      "/auth/change-password",
      "/auth/loginx",
    ]) {
      expect(isRefreshExempt(path), path).toBe(false);
    }
  });
});
