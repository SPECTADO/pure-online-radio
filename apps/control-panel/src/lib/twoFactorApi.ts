import type {
  AccountSecurityDTO,
  AuthConfigDTO,
  AuthUserDTO,
  FactorAddedDTO,
  LoginCodeRequestDTO,
  LoginSetupDoneDTO,
  PasskeyDTO,
  SecuritySettingsDTO,
  TotpSetupDTO,
  UserDTO,
} from "@spectado/shared-types";
import { apiClient } from "./apiClient";
import {
  createCredential,
  signChallenge,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "./webauthn";

// Every call of the two-step login and the Account security page. Answers with a secret (an OTP secret, recovery
// codes) are returned to the caller and never go through react-query: its cache would keep them.

interface LoggedIn {
  status: "ok";
  user: AuthUserDTO;
}

const withPassword = (currentPassword: string) => ({ currentPassword });

export const twoFactorApi = {
  authConfig: () => apiClient.get<AuthConfigDTO>("/auth/config"),

  // --- logging in
  loginWithCode: (request: LoginCodeRequestDTO) => apiClient.post<LoggedIn>("/auth/login/code", request),
  async loginWithPasskey(trustDevice: boolean): Promise<LoggedIn> {
    const options = await apiClient.post<PublicKeyCredentialRequestOptionsJSON>("/auth/login/passkey/options", {});
    const response = await signChallenge(options);
    return apiClient.post<LoggedIn>("/auth/login/passkey", { response, trustDevice });
  },
  /** A passkey alone: no username, no password. */
  async loginWithPasskeyOnly(): Promise<LoggedIn> {
    const options = await apiClient.post<PublicKeyCredentialRequestOptionsJSON>("/auth/passkey/options", {});
    const response = await signChallenge(options);
    return apiClient.post<LoggedIn>("/auth/passkey", { response });
  },

  // --- setup during a login that requires it
  loginSetupTotp: () => apiClient.post<TotpSetupDTO>("/auth/login/setup/totp", {}),
  loginSetupTotpConfirm: (code: string) => apiClient.post<LoginSetupDoneDTO>("/auth/login/setup/totp/confirm", { code }),
  async loginSetupPasskey(name: string): Promise<LoginSetupDoneDTO> {
    const options = await apiClient.post<PublicKeyCredentialCreationOptionsJSON>("/auth/login/setup/passkey/options", {});
    const response = await createCredential(options);
    return apiClient.post<LoginSetupDoneDTO>("/auth/login/setup/passkey", { name, response });
  },

  // --- own account
  security: () => apiClient.get<AccountSecurityDTO>("/auth/security", { cache: "no-cache" }),
  totpSetup: (currentPassword: string) => apiClient.post<TotpSetupDTO>("/auth/totp/setup", withPassword(currentPassword)),
  totpConfirm: (code: string) => apiClient.post<FactorAddedDTO>("/auth/totp/confirm", { code }),
  totpDisable: (currentPassword: string) => apiClient.post<void>("/auth/totp/disable", withPassword(currentPassword)),
  async addPasskey(currentPassword: string, name: string): Promise<FactorAddedDTO> {
    const options = await apiClient.post<PublicKeyCredentialCreationOptionsJSON>(
      "/auth/passkeys/options",
      withPassword(currentPassword),
    );
    const response = await createCredential(options);
    return apiClient.post<FactorAddedDTO>("/auth/passkeys", { name, response });
  },
  renamePasskey: (id: string, name: string) => apiClient.patch<PasskeyDTO>(`/auth/passkeys/${encodeURIComponent(id)}`, { name }),
  removePasskey: (id: string, currentPassword: string) =>
    apiClient.post<void>(`/auth/passkeys/${encodeURIComponent(id)}/remove`, withPassword(currentPassword)),
  regenerateRecoveryCodes: (currentPassword: string) =>
    apiClient.post<FactorAddedDTO>("/auth/recovery-codes", withPassword(currentPassword)),
  removeTrustedDevice: (id: string) => apiClient.delete<void>(`/auth/trusted-devices/${encodeURIComponent(id)}`),
  removeAllTrustedDevices: () => apiClient.delete<void>("/auth/trusted-devices"),

  // --- admin
  resetUserTwoFactor: (userId: string) => apiClient.post<UserDTO>(`/users/${encodeURIComponent(userId)}/reset-two-factor`),
  securitySettings: () => apiClient.get<SecuritySettingsDTO>("/settings/security", { cache: "no-cache" }),
  setRequireTwoFactor: (requireTwoFactor: boolean) =>
    apiClient.patch<SecuritySettingsDTO>("/settings/security", { requireTwoFactor }),
};

export const ACCOUNT_SECURITY_KEY = ["account-security"] as const;
export const SECURITY_SETTINGS_KEY = ["settings", "security"] as const;
export const AUTH_CONFIG_KEY = ["auth-config"] as const;
