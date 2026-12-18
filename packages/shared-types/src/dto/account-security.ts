import { z } from "zod";
import { AuthUserSchema } from "./auth.js";
import { PASSWORD_MAX_LENGTH } from "./users.js";

/**
 * Two-step login, passkeys, recovery codes and trusted browsers (v0.10.0,
 * docs/briefs/v0.10.0-account-security.md). A correct password of an account with a factor gives no session, only a
 * pending login (httpOnly cookie + Redis) that the second step completes.
 */

export const TOTP_DIGITS = 6;
export const RECOVERY_CODE_COUNT = 10;
/** The account page warns from this many unused codes down. */
export const RECOVERY_CODES_LOW = 3;
export const TRUSTED_DEVICE_DAYS = 30;
export const MAX_PASSKEYS_PER_USER = 20;
export const PASSKEY_NAME_MAX = 64;

export const SecondFactorMethodSchema = z.enum(["totp", "passkey", "recoveryCode"]);
export type SecondFactorMethod = z.infer<typeof SecondFactorMethodSchema>;

/** Answer of `POST /auth/login`. Only `ok` comes with session cookies. */
export const LoginResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), user: AuthUserSchema }),
  /** Finish with `POST /auth/login/code` or `POST /auth/login/passkey`. `methods`: what can work right now. */
  z.object({ status: z.literal("secondFactor"), methods: z.array(SecondFactorMethodSchema) }),
  /** The station requires a second factor and this user has none: finish through `/auth/login/setup/*`. */
  z.object({ status: z.literal("setupRequired"), username: z.string() }),
]);
export type LoginResponseDTO = z.infer<typeof LoginResponseSchema>;

/** Why passkeys cannot be used on this install: no HTTPS, or the address is a bare IP. */
export const PasskeyUnavailableReasonSchema = z.enum(["insecure", "ipAddress"]);
export type PasskeyUnavailableReason = z.infer<typeof PasskeyUnavailableReasonSchema>;

/** `GET /auth/config` (public): what the login page may offer. `rpId` is the domain passkeys belong to. */
export const AuthConfigSchema = z.object({
  passkeys: z.object({
    available: z.boolean(),
    rpId: z.string().nullable(),
    reason: PasskeyUnavailableReasonSchema.nullable(),
  }),
});
export type AuthConfigDTO = z.infer<typeof AuthConfigSchema>;

const B64URL = /^[A-Za-z0-9_-]+$/;
const b64url = (max: number) => z.string().min(1).max(max).regex(B64URL);

/** What `navigator.credentials` returned, as @simplewebauthn/browser serialises it. Only shape and size are checked
 * here; the api verifies the content with @simplewebauthn/server. */
export const WebAuthnResponseSchema = z.object({
  id: b64url(2048),
  rawId: b64url(2048),
  type: z.literal("public-key"),
  response: z.record(z.string().max(64), z.unknown()),
  authenticatorAttachment: z.string().max(32).nullish(),
  clientExtensionResults: z.record(z.string().max(64), z.unknown()).default({}),
});
export type WebAuthnResponseDTO = z.input<typeof WebAuthnResponseSchema>;

/** `POST /auth/login/code`. Spaces and dashes in the code are ignored. */
export const LoginCodeRequestSchema = z
  .object({
    method: z.enum(["totp", "recoveryCode"]),
    code: z.string().min(1).max(64),
    trustDevice: z.boolean().default(false),
  })
  .strict();
export type LoginCodeRequestDTO = z.input<typeof LoginCodeRequestSchema>;

/** `POST /auth/login/passkey` (second step). */
export const LoginPasskeyRequestSchema = z
  .object({ response: WebAuthnResponseSchema, trustDevice: z.boolean().default(false) })
  .strict();
export type LoginPasskeyRequestDTO = z.input<typeof LoginPasskeyRequestSchema>;

/** `POST /auth/passkey` (login with a passkey alone). */
export const PasskeyLoginRequestSchema = z.object({ response: WebAuthnResponseSchema }).strict();
export type PasskeyLoginRequestDTO = z.input<typeof PasskeyLoginRequestSchema>;

/** Every change of one's own factors asks for the current password. */
export const CurrentPasswordRequestSchema = z
  .object({ currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH) })
  .strict();
export type CurrentPasswordRequestDTO = z.infer<typeof CurrentPasswordRequestSchema>;

/** A started OTP setup; nothing is active until a code is confirmed. The only answer that carries the secret. */
export const TotpSetupSchema = z.object({ secret: z.string(), otpauthUrl: z.string() });
export type TotpSetupDTO = z.infer<typeof TotpSetupSchema>;

export const TotpConfirmRequestSchema = z.object({ code: z.string().min(1).max(16) }).strict();
export type TotpConfirmRequestDTO = z.infer<typeof TotpConfirmRequestSchema>;

export const PasskeyNameSchema = z.string().trim().min(1).max(PASSKEY_NAME_MAX);
export const PasskeyRegisterRequestSchema = z
  .object({ name: PasskeyNameSchema, response: WebAuthnResponseSchema })
  .strict();
export type PasskeyRegisterRequestDTO = z.input<typeof PasskeyRegisterRequestSchema>;
export const PasskeyRenameRequestSchema = z.object({ name: PasskeyNameSchema }).strict();
export type PasskeyRenameRequestDTO = z.input<typeof PasskeyRenameRequestSchema>;

/** A factor was added or the codes regenerated. `recoveryCodes` is set (once, never readable again) when new codes
 * were made: for the first factor, and on regeneration. */
export const FactorAddedSchema = z.object({ recoveryCodes: z.array(z.string()).nullable() });
export type FactorAddedDTO = z.infer<typeof FactorAddedSchema>;

/** The same during a login that required the setup: the session cookies are set with it. */
export const LoginSetupDoneSchema = z.object({ user: AuthUserSchema, recoveryCodes: z.array(z.string()) });
export type LoginSetupDoneDTO = z.infer<typeof LoginSetupDoneSchema>;

export const PasskeySchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string().datetime(),
  lastUsedAt: z.string().datetime().nullable(),
  /** false: registered for another domain (PUBLIC_BASE_URL changed), it can only be removed. */
  usable: z.boolean(),
});
export type PasskeyDTO = z.infer<typeof PasskeySchema>;

export const TrustedDeviceSchema = z.object({
  id: z.string(),
  label: z.string(),
  createdAt: z.string().datetime(),
  lastUsedAt: z.string().datetime().nullable(),
  expiresAt: z.string().datetime(),
  /** The browser that asks. */
  current: z.boolean(),
});
export type TrustedDeviceDTO = z.infer<typeof TrustedDeviceSchema>;

/** `GET /auth/security`: the logged-in user's own factors. */
export const AccountSecuritySchema = z.object({
  totp: z.object({
    enabled: z.boolean(),
    enabledAt: z.string().datetime().nullable(),
    /** false: JWT_SECRET changed since, the stored secret cannot be read and OTP has to be set up again. */
    usable: z.boolean(),
  }),
  passkeys: z.array(PasskeySchema),
  recoveryCodesLeft: z.number().int().nonnegative(),
  trustedDevices: z.array(TrustedDeviceSchema),
  /** The station requires a second factor: the last one cannot be removed. */
  required: z.boolean(),
});
export type AccountSecurityDTO = z.infer<typeof AccountSecuritySchema>;

/** `GET/PATCH /settings/security`; only an ADMIN may change it. */
export const SecuritySettingsSchema = z.object({ requireTwoFactor: z.boolean() });
export type SecuritySettingsDTO = z.infer<typeof SecuritySettingsSchema>;
export const UpdateSecuritySettingsRequestSchema = SecuritySettingsSchema.strict();
