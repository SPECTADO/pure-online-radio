import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS, PERMISSION_TEMPLATES, type Permission } from "@spectado/shared-types";
import { applyTemplate, canChangeRole, canTakeOverUser, hasPermission, isPermissionEditable, matchingTemplate } from "./userPermissions";

const admin = { role: "ADMIN" as const, permissions: [...ALL_PERMISSIONS] };
const manager = { role: "MANAGER" as const, permissions: ["users.manage", "queue.manage", "live.broadcast"] as Permission[] };
const template = (id: string) => PERMISSION_TEMPLATES.find((t) => t.id === id)!;

describe("userPermissions", () => {
  it("canTakeOverUser: a non-ADMIN only for users whose every key it could grant", () => {
    expect(canTakeOverUser(manager, { role: "MANAGER", permissions: ["queue.manage"] })).toBe(true);
    expect(canTakeOverUser(manager, { role: "MANAGER", permissions: ["queue.manage", "settings.stream"] })).toBe(false);
    expect(canTakeOverUser(manager, { role: "MANAGER", permissions: ["users.manage"] })).toBe(false);
    expect(canTakeOverUser(manager, { role: "ADMIN", permissions: [] })).toBe(false);
    expect(canTakeOverUser(admin, { role: "MANAGER", permissions: ["users.manage"] })).toBe(true);
  });

  it("hasPermission is plain membership", () => {
    expect(hasPermission(manager, "queue.manage")).toBe(true);
    expect(hasPermission(manager, "audit.view")).toBe(false);
    expect(hasPermission(null, "queue.manage")).toBe(false);
  });

  it("only keys the actor holds are editable, and never users.manage for a non-ADMIN", () => {
    expect(isPermissionEditable(manager, "queue.manage")).toBe(true);
    expect(isPermissionEditable(manager, "rules.manage")).toBe(false);
    expect(isPermissionEditable(manager, "users.manage")).toBe(false);
    expect(isPermissionEditable(admin, "users.manage")).toBe(true);
  });

  it("applyTemplate takes the grantable part of the template and keeps locked keys as they were", () => {
    const result = applyTemplate(manager, template("presenter"), ["audit.view", "queue.manage"]);
    // presenter = queue.manage, playout.control, scratchpad.play, live.broadcast, voicetracks.upload/edit;
    // the manager can grant only queue.manage + live.broadcast; audit.view (locked) stays.
    expect(result).toEqual(["queue.manage", "live.broadcast", "audit.view"]);
    expect(applyTemplate(admin, template("read-only"), ["queue.manage"])).toEqual([]);
  });

  it("matchingTemplate recognizes presets regardless of order", () => {
    expect(matchingTemplate("ADMIN", [])?.id).toBe("admin");
    const presenter = [...template("presenter").permissions].reverse();
    expect(matchingTemplate("MANAGER", presenter)?.id).toBe("presenter");
    expect(matchingTemplate("MANAGER", ["queue.manage"])).toBeNull();
  });

  it("only an ADMIN changes roles", () => {
    expect(canChangeRole(admin)).toBe(true);
    expect(canChangeRole(manager)).toBe(false);
  });
});
