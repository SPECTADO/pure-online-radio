import { beforeEach, describe, expect, it, vi } from "vitest";

const executeRaw = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 2));
vi.mock("@spectado/database", () => ({ prisma: { $executeRaw: executeRaw } }));
vi.mock("../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const { evaluateTrustedDeviceCleanup, pruneTrustedDevices, resetTrustedDeviceCleanupClock, TRUSTED_DEVICE_CLEANUP_INTERVAL_MS } =
  await import("./trustedDeviceCleanup.js");

beforeEach(() => {
  executeRaw.mockClear();
  resetTrustedDeviceCleanupClock();
});

describe("trusted device cleanup", () => {
  it("deletes expired rows and rows of an older session version, passing the current time", async () => {
    const now = new Date("2026-12-17T10:00:00Z");
    expect(await pruneTrustedDevices(now)).toBe(2);
    const [strings, ...values] = executeRaw.mock.calls[0] as [string[], ...unknown[]];
    const sql = strings.join("?");
    expect(sql).toContain(`"expiresAt" <= ?`);
    expect(sql).toContain(`t."sessionVersion" <> u."sessionVersion"`);
    expect(values).toEqual([now]);
  });

  it("runs once an hour, and on the first tick", async () => {
    const t0 = new Date("2026-12-17T10:00:00Z");
    await evaluateTrustedDeviceCleanup(t0);
    await evaluateTrustedDeviceCleanup(new Date(t0.getTime() + 15_000));
    expect(executeRaw).toHaveBeenCalledTimes(1);
    await evaluateTrustedDeviceCleanup(new Date(t0.getTime() + TRUSTED_DEVICE_CLEANUP_INTERVAL_MS));
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });
});
