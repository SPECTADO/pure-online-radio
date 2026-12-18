import { randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { prisma } from "@spectado/database";
import { TRUSTED_DEVICE_DAYS, type TrustedDeviceDTO } from "@spectado/shared-types";
import { sha256 } from "./loginState.js";
import { cookieBase } from "./session.js";

/**
 * Browsers that skip the second login step, never the password, for 30 days from the day they were trusted. The
 * cookie is a random value stored as its hash. Trust also ends with the user's session version, so a password change,
 * a reset or "Log out everywhere" needs no code of its own here; a plain "Log out" keeps it.
 */
const TRUST_MS = TRUSTED_DEVICE_DAYS * 86_400_000;

type Owner = { id: string; sessionVersion: number };

/** One cookie per user: two people sharing a browser do not take each other's trust away. */
const cookieName = (userId: string) => `trusted_device_${userId}`;

function cookieHash(req: Request, userId: string): string | null {
  const token: unknown = req.cookies?.[cookieName(userId)];
  return typeof token === "string" && token ? sha256(token) : null;
}

/** Trusted means: this exact cookie, this user, not expired, same session version. One conditional update, so an
 * entry removed at the same moment does not count any more. */
export async function isTrustedDevice(req: Request, user: Owner): Promise<boolean> {
  const tokenHash = cookieHash(req, user.id);
  if (!tokenHash) return false;
  const now = new Date();
  const { count } = await prisma.trustedDevice.updateMany({
    where: { tokenHash, userId: user.id, sessionVersion: user.sessionVersion, expiresAt: { gt: now } },
    data: { lastUsedAt: now },
  });
  return count === 1;
}

export async function trustDevice(req: Request, res: Response, user: Owner): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  await prisma.trustedDevice.create({
    data: {
      userId: user.id,
      tokenHash: sha256(token),
      sessionVersion: user.sessionVersion,
      label: deviceLabel(req.get("user-agent")),
      expiresAt: new Date(Date.now() + TRUST_MS),
    },
  });
  res.cookie(cookieName(user.id), token, { ...cookieBase, maxAge: TRUST_MS });
}

export async function listTrustedDevices(req: Request, user: Owner): Promise<TrustedDeviceDTO[]> {
  const rows = await prisma.trustedDevice.findMany({
    where: { userId: user.id, sessionVersion: user.sessionVersion, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  const current = cookieHash(req, user.id);
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
    current: row.tokenHash === current,
  }));
}

/** Removes one entry of the user, or all of them without `id`. Returns how many went. */
export async function removeTrustedDevices(userId: string, id?: string): Promise<number> {
  const { count } = await prisma.trustedDevice.deleteMany({ where: id === undefined ? { userId } : { id, userId } });
  return count;
}

const BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
  // Most browsers also claim to be Chrome and Safari, so the specific names come first.
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\//, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/(Firefox|FxiOS)\//, "Firefox"],
  [/(Chrome|CriOS)\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];

/** "Chrome on macOS", for telling the entries apart. Built only from the names above, never from the header's own
 * text, so it is always short and safe to show. */
export function deviceLabel(userAgent: string | undefined): string {
  const ua = (userAgent ?? "").slice(0, 1000);
  const browser = BROWSERS.find(([pattern]) => pattern.test(ua))?.[1] ?? "Unknown browser";
  const system = SYSTEMS.find(([pattern]) => pattern.test(ua))?.[1];
  return system ? `${browser} on ${system}` : browser;
}
