import { beforeEach, describe, expect, it, vi } from "vitest";

const auditCreate = vi.fn();
const natsPublish = vi.fn();
vi.mock("@spectado/database", () => ({ prisma: { commandAuditLog: { create: (...a: unknown[]) => auditCreate(...a) } } }));
vi.mock("../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("./client.js", () => ({ publish: (...a: unknown[]) => natsPublish(...a) }));
vi.mock("../lib/storage.js", () => ({ getPresignedGetUrl: async () => "http://x" }));

const { publishLiveStartCommand, publishLiveStopCommand } = await import("./publishers.js");

const start = {
  sessionId: "s",
  token: "secret-token",
  expiresAt: new Date(),
  sessionVersion: 0,
  userId: "u1",
  userName: "alice",
  musicVolume: 0.3,
};

beforeEach(() => {
  auditCreate.mockReset().mockResolvedValue({});
  natsPublish.mockReset();
});

describe("publishers audit", () => {
  it("publishes the token but redacts it in the audit payload", async () => {
    await publishLiveStartCommand(start);
    expect(natsPublish.mock.calls[0]![2].token).toBe("secret-token");
    const audited = auditCreate.mock.calls[0]![0].data.payload;
    expect(audited.token).toBe("[redacted]");
    expect(JSON.stringify(audited)).not.toContain("secret-token");
  });

  it("does not fail an already-published command when the audit write fails", async () => {
    auditCreate.mockRejectedValue(new Error("db down"));
    await expect(publishLiveStopCommand({ sessionId: "s", userId: null })).resolves.toMatchObject({ sessionId: "s" });
  });

  it("rethrows the publish error and still audits it", async () => {
    natsPublish.mockImplementation(() => {
      throw new Error("nats down");
    });
    await expect(publishLiveStopCommand({ sessionId: "s", userId: null })).rejects.toThrow("nats down");
    expect(auditCreate.mock.calls[0]![0].data.result).toContain("rejected");
  });
});
