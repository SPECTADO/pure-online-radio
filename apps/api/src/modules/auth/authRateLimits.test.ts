// Every /auth/* route runs behind a rate limiter: the ones that take a password or a code behind a failure limit,
// the rest behind a ceiling on all requests. A new route without one fails here.
import { expect, it, vi } from "vitest";

const limiter = (name: string) => Object.assign((_req: unknown, _res: unknown, next: () => void) => next(), { limiter: name });
vi.mock("../../middleware/rateLimit.js", () => ({
  accountRateLimit: limiter("account"),
  currentPasswordRateLimit: limiter("currentPassword"),
  loginIpRateLimit: limiter("loginIp"),
  loginOptionsRateLimit: limiter("loginOptions"),
  loginRateLimit: limiter("login"),
  sessionRateLimit: limiter("session"),
}));
vi.mock("../../config/env.js", () => ({ config: { jwt: { secret: "test-secret", accessTtl: "15m", refreshTtl: "7d" } } }));
vi.mock("../../lib/audit.js", () => ({ auditRequest: vi.fn() }));
vi.mock("../liveMic/stopLiveSessions.js", () => ({ stopLiveSessionsOf: vi.fn() }));
vi.mock("../presence/presenceStore.js", () => ({ dropUserPresence: vi.fn() }));
vi.mock("@spectado/database", () => ({ prisma: {} }));

const { authRoutes } = await import("./auth.routes.js");

interface Layer {
  route?: { path: string; methods: Record<string, boolean>; stack: { handle: { limiter?: string } }[] };
}

const routes = (authRoutes.stack as Layer[])
  .filter((layer) => layer.route)
  .map(({ route }) => ({
    name: `${Object.keys(route!.methods)[0]!.toUpperCase()} ${route!.path}`,
    limiters: route!.stack.map((s) => s.handle.limiter).filter(Boolean),
  }));

it("covers every route of the auth router", () => {
  expect(routes.length).toBeGreaterThan(25);
  expect(routes.filter((r) => r.limiters.length === 0).map((r) => r.name)).toEqual([]);
});

it("a logged-in route always has the per-user ceiling, a public one an address-based limit", () => {
  for (const { name, limiters } of routes) {
    const isPublic =
      /^(GET|POST) \/(config|refresh|logout|login|passkey)(\/|$)/.test(name) && name !== "POST /logout-everywhere";
    if (isPublic) expect(limiters, name).not.toContain("account");
    else expect(limiters, name).toContain("account");
  }
});

it("a route that checks the current password also has the failure limit", () => {
  for (const name of ["POST /change-password", "POST /totp/setup", "POST /totp/disable", "POST /recovery-codes"]) {
    expect(routes.find((r) => r.name === name)?.limiters, name).toContain("currentPassword");
  }
});
