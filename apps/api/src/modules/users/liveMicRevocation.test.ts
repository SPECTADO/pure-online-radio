import { beforeEach, describe, expect, it, vi } from "vitest";

const users = vi.hoisted(() => new Map<string, { isActive: boolean; role: "ADMIN" | "MANAGER"; permissions: string[] }>());
const publishStop = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../nats/publishers.js", () => ({ publishLiveStopCommand: publishStop }));
vi.mock("@spectado/database", () => ({
  prisma: { user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => users.get(where.id) ?? null) } },
}));

const { stopIfOwnerRevoked, startLiveMicRevocationGuard } = await import("./liveMicRevocation.js");
const { applyLiveSnapshot, resetLiveMicState } = await import("../liveMic/liveMicSessionState.js");

const session = (userId: string | null, state: "live" | "connecting" | "ending" = "connecting") => ({
  sessionId: `s-${userId}`,
  userId,
  userName: "x",
  startedAt: "2026-12-07T10:00:00.000Z",
  expiresAt: "2026-12-07T16:00:00.000Z",
  state,
});

beforeEach(() => {
  users.clear();
  users.set("ok", { isActive: true, role: "MANAGER", permissions: ["live.broadcast"] });
  users.set("admin", { isActive: true, role: "ADMIN", permissions: [] });
  users.set("off", { isActive: false, role: "MANAGER", permissions: ["live.broadcast"] });
  users.set("nokey", { isActive: true, role: "MANAGER", permissions: ["queue.manage"] });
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
