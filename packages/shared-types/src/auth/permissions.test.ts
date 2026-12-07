import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ADMINISTRATION_PERMISSIONS,
  ALL_PERMISSIONS,
  MANAGER_BACKFILL_PERMISSIONS,
  PERMISSION_GROUPS,
  PERMISSION_TEMPLATES,
  effectivePermissions,
  normalizePermissions,
} from "./permissions.js";

describe("permission keys", () => {
  it("every key is in exactly one UI group", () => {
    const grouped = PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => p.key));
    expect([...grouped].sort()).toEqual([...ALL_PERMISSIONS].sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it("templates only use known keys and have unique ids", () => {
    expect(new Set(PERMISSION_TEMPLATES.map((t) => t.id)).size).toBe(PERMISSION_TEMPLATES.length);
    for (const t of PERMISSION_TEMPLATES) {
      expect(normalizePermissions(t.permissions)).toEqual(
        [...t.permissions].sort((a, b) => ALL_PERMISSIONS.indexOf(a) - ALL_PERMISSIONS.indexOf(b)),
      );
    }
  });

  it("the MANAGER backfill withholds only the administration keys", () => {
    expect(MANAGER_BACKFILL_PERMISSIONS).toHaveLength(ALL_PERMISSIONS.length - ADMINISTRATION_PERMISSIONS.length);
    for (const key of ["users.manage", "audit.view", "settings.stream"] as const) {
      expect(MANAGER_BACKFILL_PERMISSIONS).not.toContain(key);
    }
  });

  it("the user_permissions migration backfills exactly MANAGER_BACKFILL_PERMISSIONS", () => {
    const dir = new URL("../../../database/prisma/migrations/", import.meta.url);
    const name = readdirSync(dir).find((d) => d.endsWith("_user_permissions"));
    expect(name).toBeDefined();
    const sql = readFileSync(new URL(`${name}/migration.sql`, dir), "utf8");
    const array = /UPDATE "User" SET "permissions" = ARRAY\[([^\]]*)\]/.exec(sql)?.[1] ?? "";
    const keys = [...array.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(keys).toEqual([...MANAGER_BACKFILL_PERMISSIONS]);
  });
});

describe("effectivePermissions", () => {
  it("ADMIN holds every key regardless of the stored list", () => {
    expect(effectivePermissions("ADMIN", [])).toEqual([...ALL_PERMISSIONS]);
  });
  it("MANAGER: stored keys only, unknown/stale keys dropped, deduplicated, canonical order", () => {
    expect(effectivePermissions("MANAGER", ["live.broadcast", "bogus", "queue.manage", "queue.manage"])).toEqual([
      "queue.manage",
      "live.broadcast",
    ]);
    expect(effectivePermissions("MANAGER", null)).toEqual([]);
  });
});

describe("canGrantPermission (anti-escalation)", () => {
  it("ADMIN grants anything; others only keys they hold and never users.manage", async () => {
    const { canGrantPermission } = await import("./permissions.js");
    expect(canGrantPermission({ role: "ADMIN", permissions: [] }, "users.manage")).toBe(true);
    const mgr = { role: "MANAGER" as const, permissions: ["users.manage", "queue.manage"] };
    expect(canGrantPermission(mgr, "queue.manage")).toBe(true);
    expect(canGrantPermission(mgr, "users.manage")).toBe(false);
    expect(canGrantPermission(mgr, "rules.manage")).toBe(false);
  });
});

describe("user DTO schemas", () => {
  it("validate usernames/passwords and reject unknown PATCH fields", async () => {
    const { CreateUserRequestSchema, UpdateUserRequestSchema } = await import("../dto/users.js");
    expect(CreateUserRequestSchema.parse({ username: "anna.k", password: "12345678" })).toMatchObject({
      role: "MANAGER",
      permissions: [],
    });
    expect(CreateUserRequestSchema.safeParse({ username: "a b", password: "12345678" }).success).toBe(false);
    expect(CreateUserRequestSchema.safeParse({ username: "anna", password: "short" }).success).toBe(false);
    expect(UpdateUserRequestSchema.parse({ displayName: "  " })).toEqual({ displayName: null });
    expect(UpdateUserRequestSchema.safeParse({ username: "rename" }).success).toBe(false);
    expect(UpdateUserRequestSchema.safeParse({ permissions: ["nope"] }).success).toBe(false);
    expect(UpdateUserRequestSchema.safeParse({}).success).toBe(false);
  });
});
