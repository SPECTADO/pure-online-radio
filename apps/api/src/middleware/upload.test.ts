import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger.js", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { errorHandler } = await import("./errorHandler.js");
const { jingleUpload, songUpload, stationLogoUpload } = await import("./upload.js");

const servers: http.Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
});

async function post(upload: express.RequestHandler, form: FormData): Promise<{ status: number; body: { fields?: number; error?: string } }> {
  const app = express();
  app.post("/up", upload, (req, res) => {
    res.json({ fields: Object.keys(req.body ?? {}).length });
  });
  app.use(errorHandler);
  const server = http.createServer(app);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/up`, { method: "POST", body: form });
  return { status: res.status, body: (await res.json()) as { fields?: number; error?: string } };
}

function fields(count: number): FormData {
  const form = new FormData();
  for (let i = 0; i < count; i++) form.append(`f${i}`, "x");
  return form;
}

describe("upload limits", () => {
  it("accepts the fields the panel sends", async () => {
    const res = await post(songUpload, fields(15));
    expect(res.status).toBe(200);
    expect(res.body.fields).toBe(15);
  });

  it("refuses an unbounded number of text fields", async () => {
    const res = await post(jingleUpload, fields(101));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/too many fields/i);
  });

  it("keeps busboy's 1 MB cap per text field", async () => {
    const ok = new FormData();
    ok.append("description", "x".repeat(512 * 1024));
    expect((await post(songUpload, ok)).status).toBe(200);

    const form = new FormData();
    form.append("title", "x".repeat(1024 * 1024 + 1));
    const res = await post(songUpload, form);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/field value too long/i);
  });

  it("caps a station logo at 5 MB", async () => {
    const form = new FormData();
    form.append("logo", new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: "image/png" }), "logo.png");
    const res = await post(stationLogoUpload, form);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/too large/i);
  });
});
