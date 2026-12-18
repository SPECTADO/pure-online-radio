import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS, type Permission } from "@spectado/shared-types";
import { changeRevokesSessions, checkCreateUser, checkResetTwoFactor, checkRevokeSessions, checkUpdateUser, type PolicyActor, type PolicyTarget } from "./userPolicy.js";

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
  it("adding is granting", () => {
    const t = target({ permissions: ["queue.manage", "audit.view"] });
    expect(checkUpdateUser(admin, t, { permissions: ["audit.view"] })).toBeNull();
    expect(checkUpdateUser(manager, t, { permissions: ["queue.manage", "audit.view", "rules.manage"] })?.keys).toEqual(["rules.manage"]);
  });
  it("a non-ADMIN removes keys from, or deactivates, only users whose every current key it could grant", () => {
    const weaker = target({ permissions: ["queue.manage", "live.broadcast"] });
    const stronger = target({ permissions: ["queue.manage", "audit.view"] });
    const peer = target({ permissions: ["users.manage", "queue.manage"] });
    expect(checkUpdateUser(manager, weaker, { permissions: ["queue.manage"] })).toBeNull();
    expect(checkUpdateUser(manager, weaker, { isActive: false })).toBeNull();
    expect(checkUpdateUser(manager, stronger, { permissions: ["audit.view"] })).toMatchObject({ status: 403, keys: ["audit.view"] });
    expect(checkUpdateUser(manager, stronger, { permissions: [] })).toMatchObject({ status: 403, keys: ["audit.view"] });
    expect(checkUpdateUser(manager, stronger, { isActive: false })).toMatchObject({ status: 403, keys: ["audit.view"] });
    expect(checkUpdateUser(manager, peer, { isActive: false })).toMatchObject({ status: 403, keys: ["users.manage"] });
    expect(checkUpdateUser(manager, peer, { permissions: ["queue.manage"] })?.status).toBe(403);
    // Not a removal or a deactivation: the same keys again, a name, an already inactive user.
    expect(checkUpdateUser(manager, stronger, { permissions: ["queue.manage", "audit.view"] })).toBeNull();
    expect(checkUpdateUser(manager, stronger, { displayName: "x" })).toBeNull();
    expect(checkUpdateUser(manager, target({ ...stronger, isActive: false }), { isActive: false })).toBeNull();
    expect(checkUpdateUser(admin, stronger, { permissions: [], isActive: false })).toBeNull();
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
    // Removing the key in the same request no longer gets around it: the keys cannot be removed either.
    expect(checkUpdateUser(manager, stronger, { password: "whatever1", permissions: ["queue.manage"] })?.status).toBe(403);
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
    expect(checkRevokeSessions(manager, { id: "t", role: "ADMIN", permissions: [] })?.status).toBe(403);
    expect(checkRevokeSessions(admin, { id: "t", role: "ADMIN", permissions: [] })).toBeNull();
  });
  it("a non-ADMIN logs out only users whose every key it could grant", () => {
    expect(checkRevokeSessions(manager, { id: "t", role: "MANAGER", permissions: ["queue.manage"] })).toBeNull();
    expect(checkRevokeSessions(manager, { id: "t", role: "MANAGER", permissions: ["users.manage"] })).toMatchObject({ status: 403, keys: ["users.manage"] });
    expect(checkRevokeSessions(manager, { id: "t", role: "MANAGER", permissions: ["settings.stream"] })?.status).toBe(403);
    expect(checkRevokeSessions(admin, { id: "t", role: "MANAGER", permissions: ["users.manage"] })).toBeNull();
  });
  it("password, deactivation and role changes revoke sessions; permissions and names do not", () => {
    expect(changeRevokesSessions(target(), { password: "x" })).toBe(true);
    expect(changeRevokesSessions(target(), { isActive: false })).toBe(true);
    expect(changeRevokesSessions(target({ isActive: false }), { isActive: false })).toBe(false);
    expect(changeRevokesSessions(target(), { role: "ADMIN" })).toBe(true);
    expect(changeRevokesSessions(target(), { permissions: [], displayName: "x", isActive: true })).toBe(false);
  });
});

describe("checkResetTwoFactor", () => {
  it("an ADMIN resets anyone but themselves", () => {
    expect(checkResetTwoFactor(admin, target())).toBeNull();
    expect(checkResetTwoFactor(admin, target({ role: "ADMIN", permissions: [] }))).toBeNull();
    expect(checkResetTwoFactor(admin, target({ id: "a", role: "ADMIN", permissions: [] }))).toMatchObject({ status: 400 });
  });
  it("a non-ADMIN never resets an ADMIN", () => {
    expect(checkResetTwoFactor(manager, target({ role: "ADMIN", permissions: [] }))?.status).toBe(403);
  });
  it("a non-ADMIN resets only a user whose every key it could grant", () => {
    expect(checkResetTwoFactor(manager, target({ permissions: ["queue.manage", "live.broadcast"] }))).toBeNull();
    expect(checkResetTwoFactor(manager, target({ permissions: ["queue.manage", "audit.view"] }))).toMatchObject({
      status: 403,
      keys: ["audit.view"],
    });
    // A peer user manager holds users.manage, which the actor cannot grant.
    expect(checkResetTwoFactor(manager, target({ permissions: ["users.manage"] }))).toMatchObject({
      status: 403,
      keys: ["users.manage"],
    });
  });
  it("nobody resets their own, a non-ADMIN included", () => {
    expect(checkResetTwoFactor(manager, target({ id: "m" }))).toMatchObject({ status: 400 });
  });
});
