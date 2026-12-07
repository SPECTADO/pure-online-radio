import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import type { Permission } from "@spectado/shared-types";

// auth.js -> auth.service.js -> config/env.js + prisma; none of it is exercised by these pure guards.
vi.mock("../config/env.js", () => ({ config: { jwt: { secret: "s", accessTtl: "15m", refreshTtl: "7d" } } }));
vi.mock("@spectado/database", () => ({ prisma: {} }));

const { can, requireAnyPermission, requirePermission, requireUploadPermissionForAudioFile } = await import("./auth.js");

function run(mw: (req: Request, res: Response, next: NextFunction) => void, req: Partial<Request>) {
  const res = { statusCode: 200, body: undefined as unknown } as { statusCode: number; body: unknown };
  const response = {
    status(code: number) {
      res.statusCode = code;
      return this;
    },
    json(body: unknown) {
      res.body = body;
      return this;
    },
  } as unknown as Response;
  const next = vi.fn();
  mw(req as Request, response, next);
  return {
    status: res.statusCode,
    body: res.body as { required?: string[] } | undefined,
    nextCalled: next.mock.calls.length > 0,
  };
}

const user = (permissions: Permission[]) => ({
  id: "u1",
  username: "a",
  displayName: null,
  role: "MANAGER" as const,
  permissions,
  sessionVersion: 0,
});

describe("requirePermission (all-of)", () => {
  it("passes when every key is held", () => {
    const r = run(requirePermission("queue.manage", "playout.control"), {
      user: user(["queue.manage", "playout.control"]),
    });
    expect(r.nextCalled).toBe(true);
  });
  it("403s listing the missing keys", () => {
    const r = run(requirePermission("queue.manage", "playout.control"), { user: user(["queue.manage"]) });
    expect(r.nextCalled).toBe(false);
    expect(r.status).toBe(403);
    expect(r.body?.required).toEqual(["playout.control"]);
  });
  it("401s without a user (requireAuth did not run)", () => {
    expect(run(requirePermission("queue.manage"), {}).status).toBe(401);
  });
});

describe("requireAnyPermission", () => {
  it("passes with any one of the keys", () => {
    expect(
      run(requireAnyPermission("queue.manage", "scratchpad.play"), { user: user(["scratchpad.play"]) }).nextCalled,
    ).toBe(true);
  });
  it("403s with none of them", () => {
    const r = run(requireAnyPermission("queue.manage", "scratchpad.play"), { user: user(["live.broadcast"]) });
    expect(r.status).toBe(403);
    expect(r.body?.required).toEqual(["queue.manage", "scratchpad.play"]);
  });
});

describe("requireUploadPermissionForAudioFile", () => {
  const mw = requireUploadPermissionForAudioFile("library.music.upload");
  const audio = { fieldname: "file" } as Express.Multer.File;
  const cover = { fieldname: "coverArt" } as Express.Multer.File;

  it("does not need upload when no audio file is sent (metadata-only edit)", () => {
    expect(run(mw, { user: user(["library.music.edit"]) }).nextCalled).toBe(true);
  });
  it("cover art alone is an edit", () => {
    expect(run(mw, { user: user(["library.music.edit"]), files: { coverArt: [cover] } }).nextCalled).toBe(true);
  });
  it("an audio file needs upload (multer .fields)", () => {
    const r = run(mw, { user: user(["library.music.edit"]), files: { file: [audio] } });
    expect(r.status).toBe(403);
    expect(
      run(mw, { user: user(["library.music.edit", "library.music.upload"]), files: { file: [audio] } }).nextCalled,
    ).toBe(true);
  });
  it("an audio file needs upload (multer .single)", () => {
    expect(run(mw, { user: user(["library.music.edit"]), file: audio }).status).toBe(403);
  });
});

describe("can", () => {
  it("is false without a user", () => {
    expect(can(undefined, "queue.manage")).toBe(false);
  });
});
