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
    hlsEnabled: true,
    codec: "AAC",
    lowBitrateKbps: 64,
    highBitrateKbps: 256,
    segmentSeconds: 4,
    segmentCount: 8,
    lowLatencyEnabled: false,
    icecastEnabled: false,
    icecastCodec: "MP3",
    icecastLowBitrateKbps: 64,
    icecastHighBitrateKbps: 128,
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

const HLS = { enabled: true, codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false };
const ICECAST = { enabled: false, codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 128 };
const patch = (payload: unknown) =>
  fetch(base, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });

describe("stream settings routes (two outputs)", () => {
  it("GET reports both outputs, whether Icecast is available and the public base URL", async () => {
    expect(await (await fetch(base)).json()).toMatchObject({
      hls: HLS,
      icecast: ICECAST,
      icecastAvailable: true,
      // Trailing slash dropped, so the panel can append the listener paths.
      publicBaseUrl: "https://radio.example.com",
    });
    cfg.icecast.adminPassword = undefined;
    expect(await (await fetch(base)).json()).toMatchObject({ icecastAvailable: false });
  });

  it("saves both outputs on, each with its own codec and bitrates", async () => {
    const icecast = { enabled: true, codec: "MP3", lowBitrateKbps: 96, highBitrateKbps: 192 };
    const res = await patch({ hls: HLS, icecast });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ hls: HLS, icecast });
    expect(update.mock.calls[0]![0].data).toMatchObject({
      hlsEnabled: true,
      codec: "AAC",
      icecastEnabled: true,
      icecastCodec: "MP3",
      icecastLowBitrateKbps: 96,
      icecastHighBitrateKbps: 192,
      updatedById: "u1",
    });
  });

  it("allows both outputs off", async () => {
    const res = await patch({ hls: { ...HLS, enabled: false }, icecast: ICECAST });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ hls: { enabled: false }, icecast: { enabled: false } });
  });

  it("keeps a disabled output's settings and an absent group as saved", async () => {
    const res = await patch({ hls: { enabled: false } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ hls: { ...HLS, enabled: false }, icecast: ICECAST });
  });

  it("answers 409 for enabling Icecast without the Icecast secrets, and saves nothing", async () => {
    cfg.icecast.adminPassword = undefined;
    const res = await patch({ icecast: { ...ICECAST, enabled: true } });
    expect(res.status).toBe(409);
    expect(update).not.toHaveBeenCalled();
    const json = JSON.stringify(await res.json());
    expect(json).toContain("ICECAST_SOURCE_PASSWORD");
    expect(json).not.toContain("admin-pw");
  });

  it("still saves HLS settings (and Icecast's kept settings) without the Icecast secrets", async () => {
    cfg.icecast.adminPassword = undefined;
    expect((await patch({ hls: { ...HLS, highBitrateKbps: 192 }, icecast: { ...ICECAST, codec: "AAC" } })).status).toBe(200);
  });

  it("rejects LL-HLS with MP3 while HLS is on, with the merged path", async () => {
    const res = await patch({ hls: { codec: "MP3", lowLatencyEnabled: true } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { details: Array<{ path: string[] }> }).details[0]!.path).toEqual(["hls", "lowLatencyEnabled"]);
    expect(update).not.toHaveBeenCalled();
  });

  it("accepts MP3 + the LL flag on a disabled HLS output", async () => {
    expect((await patch({ hls: { enabled: false, codec: "MP3", lowLatencyEnabled: true } })).status).toBe(200);
  });

  it("rejects a low bitrate above the high one, per output", async () => {
    const res = await patch({ icecast: { lowBitrateKbps: 192, highBitrateKbps: 128 } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { details: Array<{ path: string[] }> }).details[0]!.path).toEqual(["icecast", "highBitrateKbps"]);
  });

  it("upgrades a 0.6 body: Icecast mode switches Icecast on with the flat codec/bitrates and HLS off", async () => {
    const res = await patch({ outputMode: "ICECAST", codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      hls: { ...HLS, enabled: false },
      icecast: { enabled: true, codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192 },
    });
  });
});

const RUNNING = { codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false };
const OFF = { running: false, healthy: false, runningSettings: null, error: null };
const freshHeartbeat = (outputs: Record<string, unknown> = {}) => ({
  status: {
    appliedSettingsUpdatedAt: "2026-12-08T12:00:00.000Z",
    outputs: { hls: { running: true, healthy: true, runningSettings: RUNNING, error: null }, icecast: OFF, ...outputs },
  },
  receivedAt: Date.now(),
});
const apply = () => fetch(`${base}/apply`, { method: "POST" });

describe("stream settings apply status", () => {
  it("GET says applied when the encoder runs the saved settings", async () => {
    encoder.heartbeat = freshHeartbeat();
    expect(((await (await fetch(base)).json()) as { apply: unknown }).apply).toEqual({
      state: "applied",
      hls: { state: "applied", running: RUNNING, differences: [], error: null },
      icecast: { state: "applied", running: null, differences: [], error: null },
    });
  });

  it("a save only saves: the answer names what differs per output, and nothing is sent to the encoder", async () => {
    encoder.heartbeat = freshHeartbeat();
    const res = await patch({ hls: { ...HLS, highBitrateKbps: 192 }, icecast: { ...ICECAST, enabled: true } });
    expect(((await res.json()) as { apply: unknown }).apply).toMatchObject({
      state: "notApplied",
      hls: { state: "notApplied", differences: ["highBitrateKbps"] },
      icecast: { state: "notApplied", differences: ["enabled"] },
    });
    expect(encoder.published).toEqual([]);
  });

  it("GET carries the encoder's refusal on the Icecast output", async () => {
    row.current = { ...row.current, icecastEnabled: true };
    const error = "Icecast output enabled but ICECAST_SOURCE_PASSWORD is not set";
    encoder.heartbeat = freshHeartbeat({ icecast: { ...OFF, error } });
    expect(((await (await fetch(base)).json()) as { apply: unknown }).apply).toMatchObject({
      state: "notApplied",
      hls: { state: "applied" },
      icecast: { differences: ["enabled"], error },
    });
  });
});

describe("POST /settings/stream/apply", () => {
  const outputs = {
    hls: { action: "unchanged", ok: true, error: null },
    icecast: { action: "started", ok: true, error: null },
  };

  it("sends output.reload and answers 200 applied on the encoder's ok, with the per-output outcome", async () => {
    encoder.heartbeat = freshHeartbeat();
    encoder.ack = { ok: true, error: null, outputs } as never;
    const res = await apply();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: "applied", outputs });
    expect(encoder.published).toHaveLength(1);
    expect(audits).toEqual([
      expect.objectContaining({ action: "streamSettings.apply", meta: { result: "applied", status: 200, outputs } }),
    ]);
  });

  it("answers 200 applied without per-output outcome from an encoder that does not send it", async () => {
    encoder.heartbeat = freshHeartbeat();
    const res = await apply();
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty("outputs");
    expect(audits[0]).toMatchObject({ meta: { result: "applied", status: 200 } });
  });

  it("answers 502 failed with the encoder's reason (audited too)", async () => {
    encoder.heartbeat = freshHeartbeat();
    encoder.ack = { ok: false, error: "Icecast output enabled but ICECAST_SOURCE_PASSWORD is not set for the encoder" };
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
