import { beforeEach, describe, expect, it, vi } from "vitest";

const users = vi.hoisted(
  () => new Map<string, { isActive: boolean; role: "ADMIN" | "MANAGER"; permissions: string[]; sessionVersion: number }>(),
);
const publishStop = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../nats/publishers.js", () => ({ publishLiveStopCommand: publishStop }));
vi.mock("@spectado/database", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => users.get(where.id) ?? null),
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.flatMap((id) => (users.has(id) ? [{ id, ...users.get(id)! }] : [])),
      ),
    },
  },
}));

const { stopIfOwnerRevoked, startLiveMicRevocationGuard, sweepLiveSessions } = await import("./liveMicRevocation.js");
const { applyLiveSnapshot, resetLiveMicState } = await import("../liveMic/liveMicSessionState.js");

const session = (
  userId: string | null,
  state: "live" | "connecting" | "ending" = "connecting",
  sessionVersion?: number | null,
) => ({
  sessionId: `s-${userId}`,
  userId,
  ...(sessionVersion === undefined ? {} : { sessionVersion }),
  userName: "x",
  startedAt: "2026-12-07T10:00:00.000Z",
  expiresAt: "2026-12-07T16:00:00.000Z",
  state,
});

beforeEach(() => {
  users.clear();
  users.set("ok", { isActive: true, role: "MANAGER", permissions: ["live.broadcast"], sessionVersion: 2 });
  users.set("admin", { isActive: true, role: "ADMIN", permissions: [], sessionVersion: 2 });
  users.set("off", { isActive: false, role: "MANAGER", permissions: ["live.broadcast"], sessionVersion: 2 });
  users.set("nokey", { isActive: true, role: "MANAGER", permissions: ["queue.manage"], sessionVersion: 2 });
  publishStop.mockClear();
  resetLiveMicState();
});

describe("stopIfOwnerRevoked", () => {
  it("leaves sessions of users who may still broadcast alone", async () => {
    expect(await stopIfOwnerRevoked(session("ok"))).toBe(false);
    expect(await stopIfOwnerRevoked(session("admin"))).toBe(false);
    expect(await stopIfOwnerRevoked(session(null))).toBe(false);
    expect(publishStop).not.toHaveBeenCalled();
  });

  it("stops the session of a deactivated, key-less or deleted user", async () => {
    expect(await stopIfOwnerRevoked(session("off"))).toBe(true);
    expect(await stopIfOwnerRevoked(session("nokey"))).toBe(true);
    expect(await stopIfOwnerRevoked(session("gone"))).toBe(true);
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s-off", userId: null });
    expect(publishStop).toHaveBeenCalledTimes(3);
  });

  it("stops a session issued under an older sessionVersion (log out everywhere, a password change or reset)", async () => {
    expect(await stopIfOwnerRevoked(session("ok", "live", 2))).toBe(false);
    expect(await stopIfOwnerRevoked(session("ok", "live", 1))).toBe(true);
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s-ok", userId: null });
  });

  it("does not compare an unknown sessionVersion (older encoder or api)", async () => {
    expect(await stopIfOwnerRevoked(session("ok", "live"))).toBe(false);
    expect(await stopIfOwnerRevoked(session("ok", "live", null))).toBe(false);
    expect(publishStop).not.toHaveBeenCalled();
  });

  it("ignores a session already ending", async () => {
    expect(await stopIfOwnerRevoked(session("off", "ending"))).toBe(false);
  });

  it("runs for sessions the mirror newly learns of (e.g. the first snapshot after an api restart)", async () => {
    const off = startLiveMicRevocationGuard();
    applyLiveSnapshot({ sessions: [session("ok", "live"), session("off", "live")], musicVolume: 0.3 }, new Date().toISOString());
    await vi.waitFor(() => expect(publishStop).toHaveBeenCalledWith({ sessionId: "s-off", userId: null }));
    off();
  });
});

describe("sweepLiveSessions", () => {
  const report = (...sessions: ReturnType<typeof session>[]) =>
    applyLiveSnapshot({ sessions, musicVolume: 0.3 }, new Date().toISOString());

  it("stops every revoked session the encoder still reports, again on each sweep until it is gone", async () => {
    report(session("ok", "live", 2), session("off", "live", 2), session("admin", "live", 1), session(null, "live"));
    expect(await sweepLiveSessions()).toBe(2);
    expect(publishStop.mock.calls.map((c) => (c as unknown as [{ sessionId: string }])[0].sessionId).sort()).toEqual(["s-admin", "s-off"]);
    // The stop got lost: the encoder still reports the session, so the next sweep sends it again.
    expect(await sweepLiveSessions()).toBe(2);
    report(session("ok", "live", 2), session("off", "ending", 2));
    publishStop.mockClear();
    expect(await sweepLiveSessions()).toBe(0);
    expect(publishStop).not.toHaveBeenCalled();
  });

  it("runs on a timer once the guard is started", async () => {
    vi.useFakeTimers();
    try {
      report(session("ok", "live", 1)); // known before the guard starts: only the sweep catches it
      const off = startLiveMicRevocationGuard(1_000);
      expect(publishStop).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(publishStop).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(publishStop).toHaveBeenCalledTimes(2); // still reported: sent again
      off();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(publishStop).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
