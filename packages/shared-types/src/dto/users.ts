import { z } from "zod";
import { PermissionSchema } from "../auth/permissions.js";
import { RoleSchema } from "./common.js";

/**
 * User management (v0.4.0, ADR-0014). `GET/POST /users`, `PATCH /users/:id` and
 * `POST /users/:id/logout-everywhere` need `users.manage`; `POST /auth/change-password` and
 * `POST /auth/logout-everywhere` are for the logged-in user themselves. There is no hard delete:
 * about 25 authorship columns point at users, so a user is deactivated instead.
 */

/** Login names: letters, digits, dot, dash, underscore. Case-sensitive, like login itself. */
export const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;
/** bcrypt hashes only the first 72 bytes of a password, so a longer new password is refused (UTF-8 bytes, not characters). */
export const PASSWORD_MAX_BYTES = 72;
export function passwordByteLength(password: string): number {
  return new TextEncoder().encode(password).length;
}

export const UsernameSchema = z
  .string()
  .regex(USERNAME_PATTERN, "3-64 characters: letters, digits, dot, dash or underscore");
export const PasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH)
  .refine((password) => passwordByteLength(password) <= PASSWORD_MAX_BYTES, {
    message: `at most ${PASSWORD_MAX_BYTES} UTF-8 bytes`,
  });
const DisplayNameSchema = z
  .string()
  .trim()
  .max(80)
  .transform((s) => (s === "" ? null : s))
  .nullable();

/** A user as the user-management screens see it. `permissions` is the STORED set for MANAGER users
 * (normalized: known keys only, canonical order); ADMIN users implicitly hold every key, whatever is stored. */
export const UserSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string().nullable(),
  role: RoleSchema,
  permissions: z.array(PermissionSchema),
  isActive: z.boolean(),
  lastLoginAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  /** The user's second factors (v0.10.0); neither = password only. */
  twoFactor: z.object({ totp: z.boolean(), passkeys: z.number().int().nonnegative() }),
});
export type UserDTO = z.infer<typeof UserSchema>;

export const CreateUserRequestSchema = z.object({
  username: UsernameSchema,
  password: PasswordSchema,
  displayName: DisplayNameSchema.optional(),
  role: RoleSchema.default("MANAGER"),
  permissions: z.array(PermissionSchema).default([]),
});
export type CreateUserRequestDTO = z.input<typeof CreateUserRequestSchema>;

/** Every field optional; only what is sent changes. `password` is an admin reset of SOMEONE ELSE's
 * password (your own goes through /auth/change-password, which asks for the current one). A password
 * reset, a role change or deactivation logs the user out everywhere (session version bump). */
export const UpdateUserRequestSchema = z
  .object({
    displayName: DisplayNameSchema.optional(),
    role: RoleSchema.optional(),
    permissions: z.array(PermissionSchema).optional(),
    isActive: z.boolean().optional(),
    password: PasswordSchema.optional(),
  })
  .strict()
  // An empty PATCH changes nothing and would only produce an empty audit row.
  .refine((body) => Object.keys(body).length > 0, { message: "nothing to update" });
export type UpdateUserRequestDTO = z.input<typeof UpdateUserRequestSchema>;

export const ChangePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: PasswordSchema,
});
export type ChangePasswordRequestDTO = z.infer<typeof ChangePasswordRequestSchema>;
