import { z } from "zod";
import { PermissionSchema } from "../auth/permissions.js";
import { RoleSchema } from "./common.js";

export const LoginRequestSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});
export type LoginRequestDTO = z.infer<typeof LoginRequestSchema>;

/** The logged-in user as the api reports it (`/auth/login`, `/auth/refresh`, `/auth/me`).
 * `permissions` is the *effective* set: for ADMIN the api expands it to every key, so the panel only
 * ever checks membership. It is a UI hint -- the api re-reads it from the DB on every request. */
export const AuthUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string().nullable(),
  role: RoleSchema,
  permissions: z.array(PermissionSchema),
});
export type AuthUserDTO = z.infer<typeof AuthUserSchema>;

export const NatsCredentialsSchema = z.object({
  url: z.string(),
  user: z.string(),
  password: z.string(),
  expiresAt: z.string().datetime(),
  allowedSubjects: z.array(z.string()),
});
export type NatsCredentialsDTO = z.infer<typeof NatsCredentialsSchema>;
