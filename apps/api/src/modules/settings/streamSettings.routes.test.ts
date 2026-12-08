import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const cfg = vi.hoisted(() => ({
  publicBaseUrl: "https://radio.example.com/",
  icecast: { adminPassword: "admin-pw" as string | undefined },
}));
const row = vi.hoisted(() => ({
  current: {
    id: "s1",
    outputMode: "HLS",
    codec: "AAC",
    lowBitrateKbps: 64,
    highBitrateKbps: 256,
    segmentSeconds: 4,
    segmentCount: 8,
    lowLatencyEnabled: false,
    updatedAt: new Date("2026-12-08T12:00:00.000Z"),
  } as Record<string, unknown>,
}));
const INITIAL_ROW = { ...row.current };
const update = vi.hoisted(() =>
  vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    const { updatedById: _u, ...rest } = data;
    row.current = { ...row.current, ...rest, updatedAt: new Date("2026-12-08T13:00:00.000Z") };
    return row.current;
  }),
);

vi.mock("../../config/env.js", () => ({ config: cfg }));
vi.mock("@spectado/database", () => ({
  prisma: { streamSettings: { findFirst: async () => row.current, update } },
}));
vi.mock("../../middleware/auth.js", () => {
  const pass = () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as unknown as { user: { id: string } }).user = { id: "u1" };
    next();
  };
  return { requireAuth: pass(), requirePermission: pass, requireAnyPermission: pass };
});
vi.mock("../../middleware/internalOnly.js", () => ({ internalOnly: vi.fn() }));
const audits = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("../../lib/audit.js", () => ({
  auditWritesOnFinish: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  auditRequest: async (_req: unknown, _res: unknown, entry: Record<string, unknown>) => {
    audits.push(entry);
  },
}));
vi.mock("../../logger.js", () => ({ logger: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} } }));

// The encoder side of "Apply and Restart": a fresh heartbeat or none, and what it acks (null = never answers).
const encoder = vi.hoisted(() => ({
  heartbeat: null as { status: Record<string, unknown>; receivedAt: number } | null,
  ack: { ok: true, error: null } as { ok: boolean; error: string | null } | null,
  publishFails: false,
  published: [] as string[],
}));
vi.mock("../status/heartbeatCache.js", () => ({ getLatestHeartbeat: () => encoder.heartbeat }));
vi.mock("../../nats/publishers.js", async () => {
  const { resolveCommandAck } = await import("../../nats/commandAcks.js");
  return {
    publishOutputReloadCommand: async ({ commandId }: { commandId: string }) => {
      if (encoder.publishFails) throw new Error("NATS connection is closed");
      encoder.published.push(commandId);
      const ack = encoder.ack;
      if (ack) setTimeout(() => resolveCommandAck({ commandId, ...ack }), 5);
      return { commandId };
    },
  };
});

const { streamSettingsRoutes } = await import("./streamSettings.routes.js");

const app = express();
app.use(express.json());
app.use("/settings/stream", streamSettingsRoutes);

let server: Server;
let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/settings/stream`;
});
afterAll(
  () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
    }),
);
beforeEach(() => {
  encoder.heartbeat = null;
  encoder.ack = { ok: true, error: null };
  encoder.publishFails = false;
  encoder.published = [];
  audits.length = 0;
  cfg.icecast.adminPassword = "admin-pw";
  row.current = { ...INITIAL_ROW };
  update.mockClear();
});

const body = { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 128, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false };
const patch = (payload: unknown) =>
  fetch(base, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });

describe("stream settings routes (output mode)", () => {
  it("GET reports the mode, whether Icecast is available and the public base URL", async () => {
    expect(await (await fetch(base)).json()).toMatchObject({
      outputMode: "HLS",
      icecastAvailable: true,
      // Trailing slash dropped, so the panel can append the listener paths.
      publicBaseUrl: "https://radio.example.com",
    });
    cfg.icecast.adminPassword = undefined;
    expect(await (await fetch(base)).json()).toMatchObject({ icecastAvailable: false });
  });

  it("saves Icecast mode when it is configured", async () => {
    const res = await patch({ ...body, outputMode: "ICECAST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outputMode: "ICECAST", codec: "MP3", icecastAvailable: true });
  });

  it("answers 409 for Icecast mode without the Icecast secrets, and saves nothing", async () => {
    cfg.icecast.adminPassword = undefined;
    const res = await patch({ ...body, outputMode: "ICECAST" });
    expect(res.status).toBe(409);
    expect(update).not.toHaveBeenCalled();
    expect(JSON.stringify(await res.json())).not.toContain("admin-pw");
  });

  it("still saves HLS settings without the Icecast secrets", async () => {
    cfg.icecast.adminPassword = undefined;
    expect((await patch({ ...body, outputMode: "HLS" })).status).toBe(200);
  });

  it("keeps the saved mode when a pre-0.6 client sends no outputMode", async () => {
    row.current = { ...row.current, outputMode: "ICECAST" };
    const res = await patch({ ...body, codec: "AAC" });
    expect(res.status).toBe(200);
    expect(update.mock.calls[0]![0].data).not.toHaveProperty("outputMode");
    expect(await res.json()).toMatchObject({ outputMode: "ICECAST" });
  });
});

const RUNNING = { codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false };
const freshHeartbeat = (status: Record<string, unknown> = {}) => ({
  status: { outputMode: "HLS", appliedSettingsUpdatedAt: "2026-12-08T12:00:00.000Z", runningSettings: RUNNING, outputError: null, ...status },
  receivedAt: Date.now(),
});
const apply = () => fetch(`${base}/apply`, { method: "POST" });

describe("stream settings apply status", () => {
  it("GET says applied when the encoder runs the saved settings", async () => {
    encoder.heartbeat = freshHeartbeat();
    expect(((await (await fetch(base)).json()) as { apply: unknown }).apply).toEqual({
      state: "applied",
      running: { outputMode: "HLS", ...RUNNING },
      differences: [],
      outputError: null,
    });
  });

  it("a save only saves: the answer says the change is not applied, and nothing is sent to the encoder", async () => {
    encoder.heartbeat = freshHeartbeat();
    const res = await patch({ ...body, outputMode: "ICECAST" });
    expect(((await res.json()) as { apply: unknown }).apply).toMatchObject({ state: "notApplied", differences: ["outputMode", "codec", "highBitrateKbps"] });
    expect(encoder.published).toEqual([]);
  });

  it("GET carries the encoder's refusal while Icecast is saved and HLS runs", async () => {
    row.current = { ...row.current, outputMode: "ICECAST" };
    encoder.heartbeat = freshHeartbeat({ outputError: "Icecast output selected but ICECAST_SOURCE_PASSWORD is not set" });
    expect(((await (await fetch(base)).json()) as { apply: unknown }).apply).toMatchObject({
      state: "notApplied",
      differences: ["outputMode"],
      outputError: "Icecast output selected but ICECAST_SOURCE_PASSWORD is not set",
    });
  });
});

describe("POST /settings/stream/apply", () => {
  it("sends output.reload and answers 200 applied on the encoder's ok", async () => {
    encoder.heartbeat = freshHeartbeat();
    const res = await apply();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: "applied" });
    expect(encoder.published).toHaveLength(1);
    expect(audits).toEqual([expect.objectContaining({ action: "streamSettings.apply", meta: { result: "applied", status: 200 } })]);
  });

  it("answers 502 failed with the encoder's reason (audited too)", async () => {
    encoder.heartbeat = freshHeartbeat();
    encoder.ack = { ok: false, error: "Icecast output selected but ICECAST_SOURCE_PASSWORD is not set for the encoder; running HLS instead" };
    const res = await apply();
    expect(res.status).toBe(502);
    const json = (await res.json()) as { message: string; error: string };
    expect(json).toMatchObject({ result: "failed", error: expect.stringMatching(/ICECAST_SOURCE_PASSWORD/) });
    expect(json.message).toBe(json.error);
    expect(audits[0]).toMatchObject({ meta: { result: "failed", status: 502 } });
  });

  it("answers 202 pending without sending anything when the encoder is offline", async () => {
    encoder.heartbeat = { ...freshHeartbeat(), receivedAt: Date.now() - 60_000 };
    const res = await apply();
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ result: "pending", message: expect.stringMatching(/apply when it starts/) });
    expect(encoder.published).toEqual([]);
  });

  it("answers 503 when the command cannot be published", async () => {
    encoder.heartbeat = freshHeartbeat();
    encoder.publishFails = true;
    const res = await apply();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ result: "failed" });
  });
});
