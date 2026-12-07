import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS, type Permission } from "@spectado/shared-types";
import { changeRevokesSessions, checkCreateUser, checkRevokeSessions, checkUpdateUser, type PolicyActor, type PolicyTarget } from "./userPolicy.js";

const admin: PolicyActor = { id: "a", role: "ADMIN", permissions: ALL_PERMISSIONS };
const manager: PolicyActor = { id: "m", role: "MANAGER", permissions: ["users.manage", "queue.manage", "live.broadcast"] };
const target = (over: Partial<PolicyTarget> = {}): PolicyTarget => ({
  id: "t",
  role: "MANAGER",
  permissions: ["queue.manage"],
  isActive: true,
  ...over,
});

describe("checkCreateUser", () => {
  it("only an ADMIN creates ADMINs", () => {
    expect(checkCreateUser(admin, { role: "ADMIN", permissions: [] })).toBeNull();
    expect(checkCreateUser(manager, { role: "ADMIN", permissions: [] })?.status).toBe(403);
  });
  it("a non-ADMIN grants only keys it holds, never users.manage", () => {
    expect(checkCreateUser(manager, { role: "MANAGER", permissions: ["queue.manage"] })).toBeNull();
    expect(checkCreateUser(manager, { role: "MANAGER", permissions: ["users.manage", "rules.manage"] })).toMatchObject({
      status: 403,
      keys: ["users.manage", "rules.manage"],
    });
    expect(checkCreateUser(admin, { role: "MANAGER", permissions: ["users.manage"] })).toBeNull();
  });
});

describe("checkUpdateUser", () => {
  it("non-ADMIN cannot edit an ADMIN or change roles", () => {
    expect(checkUpdateUser(manager, target({ role: "ADMIN" }), { displayName: "x" })?.status).toBe(403);
    expect(checkUpdateUser(manager, target(), { role: "ADMIN" })?.status).toBe(403);
    expect(checkUpdateUser(manager, target(), { role: "MANAGER" })).toBeNull(); // unchanged role is fine
  });
  it("adding is granting, removing is not", () => {
    const t = target({ permissions: ["queue.manage", "audit.view"] });
    expect(checkUpdateUser(manager, t, { permissions: ["audit.view"] })).toBeNull();
    expect(checkUpdateUser(manager, t, { permissions: ["audit.view", "rules.manage"] })?.keys).toEqual(["rules.manage"]);
  });
  it("a non-ADMIN resets passwords / reactivates only users whose every key it could grant", () => {
    const peer = target({ permissions: ["users.manage", "queue.manage"] });
    const stronger = target({ permissions: ["queue.manage", "settings.stream"] });
    expect(checkUpdateUser(manager, peer, { password: "whatever1" })).toMatchObject({ status: 403, keys: ["users.manage"] });
    expect(checkUpdateUser(manager, stronger, { password: "whatever1" })).toMatchObject({
      status: 403,
      keys: ["settings.stream"],
    });
    expect(checkUpdateUser(manager, target(), { password: "whatever1" })).toBeNull();
    // Removing the key in the same request makes it fine: the check is on the keys after the change.
    expect(checkUpdateUser(manager, stronger, { password: "whatever1", permissions: ["queue.manage"] })).toBeNull();
    expect(checkUpdateUser(manager, target({ ...stronger, isActive: false }), { isActive: true })?.status).toBe(403);
    expect(checkUpdateUser(manager, target({ isActive: false }), { isActive: true })).toBeNull();
    expect(checkUpdateUser(manager, stronger, { isActive: true })).toBeNull(); // already active: not a reactivation
    expect(checkUpdateUser(admin, peer, { password: "whatever1" })).toBeNull();
  });
  it("self-lockout rules", () => {
    const me = target({ id: "a", role: "ADMIN" });
    expect(checkUpdateUser(admin, me, { isActive: false })?.status).toBe(409);
    expect(checkUpdateUser(admin, me, { role: "MANAGER", permissions: ALL_PERMISSIONS as Permission[] })?.status).toBe(409);
    expect(checkUpdateUser(admin, me, { password: "whatever1" })?.status).toBe(400);
    expect(checkUpdateUser(admin, me, { displayName: "Me" })).toBeNull();
    const selfManager = target({ id: "m", permissions: ["users.manage", "queue.manage"] });
    expect(checkUpdateUser(manager, selfManager, { permissions: ["queue.manage"] })?.status).toBe(409);
    expect(checkUpdateUser(manager, selfManager, { permissions: ["users.manage"] })).toBeNull();
  });
});

describe("helpers", () => {
  it("revoking an ADMIN's sessions needs an ADMIN", () => {
    expect(checkRevokeSessions(manager, { role: "ADMIN" })?.status).toBe(403);
    expect(checkRevokeSessions(admin, { role: "ADMIN" })).toBeNull();
  });
  it("password, deactivation and role changes revoke sessions; permissions and names do not", () => {
    expect(changeRevokesSessions(target(), { password: "x" })).toBe(true);
    expect(changeRevokesSessions(target(), { isActive: false })).toBe(true);
    expect(changeRevokesSessions(target({ isActive: false }), { isActive: false })).toBe(false);
    expect(changeRevokesSessions(target(), { role: "ADMIN" })).toBe(true);
    expect(changeRevokesSessions(target(), { permissions: [], displayName: "x", isActive: true })).toBe(false);
  });
});
