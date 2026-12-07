import { z } from "zod";

/**
 * The generic audit log (v0.4.0, ADR-0014): who did what, written by the api for logins, user and
 * permission changes, and every successful permission-guarded write (upload, edit, delete, queue,
 * schedule, clock wheels, settings, relays, live mic). Never contains secrets: request bodies are
 * recorded as the NAMES of the fields sent, not their values. Pruned after AUDIT_RETENTION_DAYS.
 * `GET /audit` needs `audit.view`. Encoder commands keep their own CommandAuditLog.
 */
export const AUDIT_RETENTION_DAYS = 90;
export const AUDIT_PAGE_SIZE_MAX = 200;

export const AuditEventSchema = z.object({
  id: z.string(),
  createdAt: z.string().datetime(),
  userId: z.string().nullable(),
  /** Username (and display name) of the actor at read time; null for failed logins and removed users. */
  username: z.string().nullable(),
  displayName: z.string().nullable(),
  /** `<targetType>.<verb>`, e.g. "auth.login", "user.update", "song.delete", "queue.skip". */
  action: z.string(),
  targetType: z.string(),
  targetId: z.string().nullable(),
  meta: z.record(z.string(), z.unknown()),
});
export type AuditEventDTO = z.infer<typeof AuditEventSchema>;

/** `GET /audit` query. `action` matches exactly or, ending with ".", as a prefix ("song." = every song action). */
export const AuditQuerySchema = z.object({
  userId: z.string().min(1).optional(),
  action: z.string().min(1).max(100).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(AUDIT_PAGE_SIZE_MAX).default(50),
});
export type AuditQueryDTO = z.input<typeof AuditQuerySchema>;

export const AuditPageSchema = z.object({
  items: z.array(AuditEventSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type AuditPageDTO = z.infer<typeof AuditPageSchema>;
