import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  row: { id: "s1", requireTwoFactor: false } as { id: string; requireTwoFactor: boolean },
  role: "ADMIN" as "ADMIN" | "MANAGER",
  hasFactor: true,
  audits: [] as Array<Record<string, unknown>>,
}));
const update = vi.hoisted(() =>
  vi.fn(async ({ data }: { data: { requireTwoFactor: boolean } }) => {
    state.row = { ...state.row, requireTwoFactor: data.requireTwoFactor };
    return state.row;
  }),
);

const transaction = vi.hoisted(() => vi.fn());
vi.mock("@spectado/database", () => {
  const prisma = {
    stationSettings: { findFirst: async () => state.row, findUniqueOrThrow: async () => state.row, update },
    $transaction: transaction.mockImplementation(async (run: (tx: unknown) => Promise<unknown>) => run(prisma)),
  };
  return { prisma };
});
vi.mock("../../middleware/auth.js", () => {
  const pass = () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as unknown as { user: unknown }).user = { id: "u1", role: state.role, permissions: ["users.manage"] };
    next();
  };
  return { requireAuth: pass(), requirePermission: pass, requireAnyPermission: pass };
});
vi.mock("../../middleware/internalOnly.js", () => ({ internalOnly: vi.fn() }));
vi.mock("../../lib/audit.js", () => ({
  auditWritesOnFinish: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  auditRequest: async (_req: unknown, _res: unknown, entry: Record<string, unknown>) => {
    state.audits.push(entry);
  },
}));
vi.mock("../auth/secondFactors.js", () => ({ hasUsableFactor: async () => state.hasFactor }));
vi.mock("../../logger.js", () => ({ logger: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} } }));

const { securityRoutes } = await import("./security.routes.js");
const { toStationSettingsDTO } = await import("./stationSettings.js");

const app = express();
app.use(express.json());
app.use("/settings/security", securityRoutes);

let server: Server;
let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/settings/security`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  state.row = { id: "s1", requireTwoFactor: false };
  state.role = "ADMIN";
  state.hasFactor = true;
  state.audits = [];
  update.mockClear();
});

const patch = (payload: unknown) =>
  fetch(base, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });

describe("/settings/security", () => {
  it("GET returns the switch, also to a non-ADMIN user manager", async () => {
    state.role = "MANAGER";
    state.row.requireTwoFactor = true;
    expect(await (await fetch(base)).json()).toEqual({ requireTwoFactor: true });
  });

  it("an ADMIN turns it on and off, and the audit holds the old and the new value", async () => {
    const on = await patch({ requireTwoFactor: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ requireTwoFactor: true });
    // Checked and switched in one step, against the admin removing their last factor at the same moment.
    expect(transaction).toHaveBeenLastCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
    expect(state.audits.at(-1)).toMatchObject({
      action: "securitySettings.update",
      meta: { requireTwoFactor: { from: false, to: true } },
    });
    expect((await patch({ requireTwoFactor: false })).status).toBe(200);
    expect(state.audits.at(-1)).toMatchObject({ meta: { requireTwoFactor: { from: true, to: false } } });
  });

  it("a non-ADMIN may not change it, and nothing is stored", async () => {
    state.role = "MANAGER";
    expect((await patch({ requireTwoFactor: true })).status).toBe(403);
    expect(update).not.toHaveBeenCalled();
    expect(state.audits.at(-1)).toMatchObject({ action: "securitySettings.updateDenied" });
  });

  it("refuses to turn it on while the acting ADMIN has no factor, but turning it off needs none", async () => {
    state.hasFactor = false;
    const refused = await patch({ requireTwoFactor: true });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("factorRequired");
    expect(update).not.toHaveBeenCalled();
    state.row.requireTwoFactor = true;
    expect((await patch({ requireTwoFactor: false })).status).toBe(200);
  });

  it("rejects a missing, mistyped or extra field", async () => {
    expect((await patch({})).status).toBe(400);
    expect((await patch({ requireTwoFactor: "yes" })).status).toBe(400);
    expect((await patch({ requireTwoFactor: true, other: 1 })).status).toBe(400);
  });

  it("the general station settings answer never carries the field", () => {
    const dto = toStationSettingsDTO({
      name: "n",
      description: null,
      logoKey: null,
      links: null,
      timeFormat: "24h",
      timeZone: "UTC",
      queuePlanningHorizonMinutes: 60,
      defaultMixInDurationMs: 0,
      defaultMixOutDurationMs: 0,
      playerTheme: null,
      updatedAt: new Date(),
      requireTwoFactor: true,
    } as Parameters<typeof toStationSettingsDTO>[0]);
    expect(dto).not.toHaveProperty("requireTwoFactor");
  });
});
