import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { config } from "../../config/env.js";
import { logger } from "../../logger.js";

/**
 * OTP secrets at rest. Unlike a password they must be readable to check a code, so they are encrypted rather than
 * hashed: AES-256-GCM under a key derived from JWT_SECRET (owner's decision: no new variable to manage), bound to the
 * user id so a value copied to another user's row does not open. Changing JWT_SECRET makes them unreadable.
 */
const VERSION = "v1";
const KEY_LABEL = "spectado/totp-secret/v1";

function key(): Buffer {
  return Buffer.from(hkdfSync("sha256", config.jwt.secret, "", KEY_LABEL, 32));
}

export function encryptTotpSecret(secret: string, userId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv).setAAD(Buffer.from(userId));
  const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [VERSION, ...[iv, data, cipher.getAuthTag()].map((part) => part.toString("base64url"))].join(".");
}

/** null when it cannot be read. The caller keeps counting the OTP as a factor then (fail closed). */
export function decryptTotpSecret(stored: string, userId: string): string | null {
  try {
    const [version, iv, data, tag, ...rest] = stored.split(".");
    if (version !== VERSION || !iv || !data || !tag || rest.length > 0) throw new Error("unknown format");
    const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(userId)).setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    logger.warn({ userId }, "[auth] a stored OTP secret cannot be read (was JWT_SECRET changed?); OTP is unusable for this user");
    return null;
  }
}
