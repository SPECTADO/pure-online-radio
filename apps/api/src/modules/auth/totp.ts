import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { TOTP_DIGITS } from "@spectado/shared-types";

/**
 * One-time codes from an authenticator app (TOTP, RFC 6238) with the parameters every app supports: HMAC-SHA-1,
 * 6 digits, 30 seconds. Checked against the RFC's test vectors in totp.test.ts.
 */
export const TOTP_STEP_SECONDS = 30;
/** Codes of the previous and the next step are accepted too: clocks differ, and typing takes time. */
const TOLERANCE_STEPS = 1;
/** The size RFC 4226 recommends for HMAC-SHA-1. */
const SECRET_BYTES = 20;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 without padding, the form authenticator apps take. */
export function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(buffer >>> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  return bits > 0 ? out + BASE32[(buffer << (5 - bits)) & 31] : out;
}

export function base32Decode(text: string): Buffer {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    const value = BASE32.indexOf(char);
    if (value < 0) throw new Error("not base32");
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >>> bits) & 255);
    }
    buffer &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

export function newTotpSecret(): string {
  return base32Encode(randomBytes(SECRET_BYTES));
}

export function totpStepAt(nowMs: number): number {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
}

export function totpCode(key: Uint8Array, step: number, digits: number = TOTP_DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return value.toString().padStart(digits, "0");
}

/**
 * The time step whose code was entered, or null. The caller must still claim the step (a code works once). Every
 * candidate is compared, in constant time, so the answer time says nothing about how close a guess was.
 */
export function matchTotpStep(secret: string, input: string, nowMs: number = Date.now()): number | null {
  const code = input.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(code) || code.length !== TOTP_DIGITS) return null;
  const key = base32Decode(secret);
  const entered = Buffer.from(code);
  const current = totpStepAt(nowMs);
  let matched: number | null = null;
  for (let step = current - TOLERANCE_STEPS; step <= current + TOLERANCE_STEPS; step++) {
    if (timingSafeEqual(Buffer.from(totpCode(key, step)), entered)) matched = step;
  }
  return matched;
}

/** The `otpauth://` address behind the QR code. */
export function otpauthUrl(secret: string, issuer: string, username: string): string {
  // The label is "issuer:account", so neither part may bring a colon of its own.
  const label = [issuer, username].map((part) => encodeURIComponent(part.replace(/:/g, " "))).join(":");
  const params = [
    `secret=${secret}`,
    `issuer=${encodeURIComponent(issuer.replace(/:/g, " "))}`,
    "algorithm=SHA1",
    `digits=${TOTP_DIGITS}`,
    `period=${TOTP_STEP_SECONDS}`,
  ];
  return `otpauth://totp/${label}?${params.join("&")}`;
}
