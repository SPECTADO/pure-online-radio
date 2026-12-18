/**
 * Two-step login, passkeys and the own second factors over HTTP (docs/briefs/v0.10.0-account-security.md): the real
 * routes, guards, tokens and WebAuthn verification, on an in-memory database and login state store.
 */
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "https://radio.example";
const config = vi.hoisted(() => ({
  cookieSecure: false,
  isProduction: true,
  publicBaseUrl: "https://radio.example",
  jwt: { secret: "account-security-test", accessTtl: "15m", refreshTtl: "7d" },
}));
const db = await vi.hoisted(async () => (await import("./__fixtures__/memoryDatabase.js")).createMemoryDatabase());
vi.mock("../../config/env.js", () => ({ config }));
vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../liveMic/stopLiveSessions.js", () => ({ stopLiveSessionsOf: vi.fn() }));
vi.mock("../presence/presenceStore.js", () => ({ dropUserPresence: vi.fn() }));
vi.mock("@spectado/database", () => ({ prisma: db.prisma }));

const { logger } = await import("../../logger.js");
const { mountRoutes } = await import("../../middleware/routeAccess.js");
const { authRoutes } = await import("./auth.routes.js");
const { createMemoryLoginStateStore, setLoginStateStore } = await import("./loginState.js");
const { createMemoryRevocationStore, setSessionRevocationStore } = await import("./sessionRevocation.js");
const { base32Decode, totpCode, totpStepAt } = await import("./totp.js");
const { clearSecondFactors } = await import("./secondFactors.js");
const { hashRecoveryCode } = await import("./recoveryCodes.js");
const { deviceLabel } = await import("./trustedDevices.js");
const { VirtualPasskey } = await import("./__fixtures__/virtualAuthenticator.js");
type Passkey = InstanceType<typeof VirtualPasskey>;

const app = express();
app.set("trust proxy", 1);
app.use(cookieParser(), express.json());
mountRoutes(app, "/auth", authRoutes);
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(500).json({ error: err.message });
});

let server: Server;
let base = "";
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T12:00:00Z") });
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/auth`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.useRealTimers();
});

const advance = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

const PASSWORD = "right-password";
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

let run = 0;
let alice = "";
let bob = "";
beforeEach(() => {
  for (const rows of Object.values(db.rows)) rows.length = 0;
  Object.assign(db.transactions, { isolation: [], conflicts: 0 });
  config.publicBaseUrl = ORIGIN;
  config.jwt.secret = "account-security-test";
  setLoginStateStore(createMemoryLoginStateStore(() => Date.now()));
  setSessionRevocationStore(createMemoryRevocationStore(() => Date.now()));
  // New ids and (below) addresses for each test: the rate limiters keep counting across tests.
  run++;
  alice = addUser("alice");
  bob = addUser("bob");
  db.rows.stationSettings.push({ id: "s", name: "Test Radio", requireTwoFactor: false });
});

function addUser(username: string): string {
  const id = `${username}-${run}`;
  db.rows.user.push({
    id, username, passwordHash: PASSWORD_HASH, displayName: null, role: "MANAGER", permissions: [], isActive: true,
    sessionVersion: 0, lastLoginAt: null, totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null,
  });
  return id;
}
const userRow = (id: string) => db.rows.user.find((u) => u.id === id)!;
const requireTwoFactor = (on = true) => (db.rows.stationSettings[0]!.requireTwoFactor = on);
const audits = (action: string) => db.rows.auditEvent.filter((e) => e.action === action);

/** One browser: keeps its cookies. */
class Browser {
  readonly cookies = new Map<string, string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any; headers: Headers }> {
    const r = await fetch(base + path, {
      method,
      headers: {
        "user-agent": CHROME_MAC,
        "x-forwarded-for": `10.0.${run}.1`,
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of r.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      if (value) this.cookies.set(name!, value);
      else this.cookies.delete(name!);
    }
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : {}, headers: r.headers };
  }
  post(path: string, body: unknown = {}) {
    return this.call("POST", path, body);
  }
  login(username = "alice", password = PASSWORD) {
    return this.post("/login", { username, password });
  }
  async loggedIn(): Promise<boolean> {
    return (await this.call("GET", "/me")).status === 200;
  }
  hasSession(): boolean {
    return this.cookies.has("access_token") || this.cookies.has("refresh_token");
  }
  async code(code: string, method = "totp", trustDevice = false) {
    return this.post("/login/code", { method, code, trustDevice });
  }
  /** The second step with a passkey. */
  async passkeyStep(passkey: Passkey, trustDevice = false, faults = {}) {
    const options = await this.post("/login/passkey/options");
    return this.post("/login/passkey", { response: passkey.get(options.body, faults), trustDevice });
  }
  /** The login with a passkey alone. */
  async passkeyLogin(passkey: Passkey, faults = {}) {
    const options = await this.post("/passkey/options");
    return this.post("/passkey", { response: passkey.get(options.body, faults) });
  }
}

const codeNow = (secret: string, offset = 0) => totpCode(base32Decode(secret), totpStepAt(Date.now()) + offset);

/** A logged-in browser of a user who then sets OTP up. The next time step has begun when this returns. */
async function withTotp(username = "alice") {
  const browser = new Browser();
  expect((await browser.login(username)).body.status).toBe("ok");
  const secret = (await browser.post("/totp/setup", { currentPassword: PASSWORD })).body.secret as string;
  const done = await browser.post("/totp/confirm", { code: codeNow(secret) });
  expect(done.status).toBe(200);
  advance(30);
  return { browser, secret, recoveryCodes: done.body.recoveryCodes as string[] | null };
}

async function addPasskey(browser: Browser, faults = {}, passkey = new VirtualPasskey(config.publicBaseUrl)) {
  const options = await browser.post("/passkeys/options", { currentPassword: PASSWORD });
  expect(options.status).toBe(200);
  const done = await browser.post("/passkeys", { name: "Laptop", response: passkey.create(options.body, faults) });
  return { passkey, done, options: options.body };
}

async function withPasskey(username = "alice") {
  const browser = new Browser();
  await browser.login(username);
  const { passkey, done } = await addPasskey(browser);
  expect(done.status).toBe(200);
  return { browser, passkey, recoveryCodes: done.body.recoveryCodes as string[] | null };
}

describe("the login table", () => {
  it("no factor: the password logs in, a wrong one does not", async () => {
    const browser = new Browser();
    expect((await browser.login("alice", "wrong")).status).toBe(401);
    expect((await browser.login("nobody")).status).toBe(401);
    expect(userRow(alice).lastLoginAt).toBeNull();
    const ok = await browser.login();
    expect(ok.body).toEqual({ status: "ok", user: expect.objectContaining({ id: alice, username: "alice" }) });
    expect(await browser.loggedIn()).toBe(true);
    expect(browser.cookies.has("pending_login")).toBe(false);
    expect(userRow(alice).lastLoginAt).toBeInstanceOf(Date);
    expect(audits("auth.login").at(-1)).toMatchObject({ userId: alice, meta: { method: "password" } });
  });

  it("OTP: the password alone gives no session; the code does", async () => {
    const { secret } = await withTotp();
    userRow(alice).lastLoginAt = null;
    const browser = new Browser();
    const first = await browser.login();
    expect(first.body).toEqual({ status: "secondFactor", methods: ["totp", "recoveryCode"] });
    expect(browser.hasSession()).toBe(false);
    expect(await browser.loggedIn()).toBe(false);
    expect((await browser.post("/refresh")).status).toBe(401);
    expect(userRow(alice).lastLoginAt).toBeNull();
    const cookie = first.headers.getSetCookie().find((c) => c.startsWith("pending_login="))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);

    const code = codeNow(secret);
    const done = await browser.code(`${code.slice(0, 3)} ${code.slice(3)}`);
    expect(done.body).toMatchObject({ status: "ok", user: { id: alice } });
    expect(await browser.loggedIn()).toBe(true);
    expect(browser.cookies.has("pending_login")).toBe(false);
    expect(userRow(alice).lastLoginAt).toBeInstanceOf(Date);
    expect(audits("auth.login").at(-1)).toMatchObject({ userId: alice, meta: { method: "totp" } });
  });

  it("a recovery code works once, however it is typed", async () => {
    const { recoveryCodes } = await withTotp();
    expect(recoveryCodes).toHaveLength(10);
    const typed = recoveryCodes![0]!.toUpperCase().replace(/-/g, " ");
    const browser = new Browser();
    await browser.login();
    expect((await browser.code(typed, "recoveryCode")).status).toBe(200);
    expect(audits("auth.login").at(-1)!.meta).toEqual({ method: "recoveryCode" });
    expect((await browser.call("GET", "/security")).body.recoveryCodesLeft).toBe(9);
    const again = new Browser();
    await again.login();
    expect(await again.code(recoveryCodes![0]!, "recoveryCode")).toMatchObject({ status: 401, body: { code: "invalidCode" } });
  });

  it("a passkey: alone instead of the password, or as the second step after it", async () => {
    const { passkey } = await withPasskey();
    const alone = new Browser();
    expect((await alone.passkeyLogin(passkey)).body).toMatchObject({ status: "ok", user: { id: alice } });
    expect(await alone.loggedIn()).toBe(true);
    expect(audits("auth.login").at(-1)!.meta).toEqual({ method: "passkey" });

    const second = new Browser();
    expect((await second.login()).body).toEqual({ status: "secondFactor", methods: ["passkey", "recoveryCode"] });
    expect(await second.loggedIn()).toBe(false);
    const options = await second.post("/login/passkey/options");
    expect(options.body).toMatchObject({ rpId: "radio.example", userVerification: "required" });
    expect(options.body.allowCredentials.map((c: { id: string }) => c.id)).toEqual([passkey.id]);
    expect((await second.passkeyStep(passkey)).status).toBe(200);
    expect(await second.loggedIn()).toBe(true);
    expect(audits("auth.login").at(-1)!.meta).toEqual({ method: "passkeySecondStep" });
    expect(db.rows.passkey[0]).toMatchObject({ counter: 2n, transports: ["internal"], lastUsedAt: expect.any(Date) });
    expect((await new Browser().post("/passkey/options")).body.allowCredentials).toBeUndefined();
  });

  it("required and no factor: no session until OTP is set up", async () => {
    requireTwoFactor();
    const browser = new Browser();
    expect((await browser.login()).body).toEqual({ status: "setupRequired", username: "alice" });
    expect(await browser.loggedIn()).toBe(false);
    const setup = await browser.post("/login/setup/totp");
    expect(setup.headers.get("cache-control")).toBe("no-store");
    expect(setup.body.otpauthUrl).toContain("otpauth://totp/Test%20Radio:alice?");
    // A typo leaves both the setup and the pending login in place.
    const typo = await browser.post("/login/setup/totp/confirm", { code: codeNow(setup.body.secret, 5) });
    expect(typo).toMatchObject({ status: 400, body: { code: "invalidCode" } });
    expect(await browser.loggedIn()).toBe(false);
    const done = await browser.post("/login/setup/totp/confirm", { code: codeNow(setup.body.secret) });
    expect(done.status).toBe(200);
    expect(done.body.user.id).toBe(alice);
    expect(done.body.recoveryCodes).toHaveLength(10);
    expect(await browser.loggedIn()).toBe(true);
    expect(audits("auth.totpEnabled")).toMatchObject([{ userId: alice }]);
    expect(audits("auth.login").at(-1)!.meta).toEqual({ method: "setup" });
    expect((await new Browser().login()).body.status).toBe("secondFactor");
  });

  it("required and no factor: the same with a passkey", async () => {
    requireTwoFactor();
    const browser = new Browser();
    await browser.login();
    const passkey = new VirtualPasskey(ORIGIN);
    const options = await browser.post("/login/setup/passkey/options");
    const done = await browser.post("/login/setup/passkey", { name: "Phone", response: passkey.create(options.body) });
    expect(done.body).toMatchObject({ user: { id: alice }, recoveryCodes: expect.any(Array) });
    expect(await browser.loggedIn()).toBe(true);
    expect((await new Browser().passkeyLogin(passkey)).status).toBe(200);
  });

  it("switching the requirement on does not touch a running session", async () => {
    const browser = new Browser();
    await browser.login();
    requireTwoFactor();
    expect(await browser.loggedIn()).toBe(true);
    expect((await browser.post("/refresh")).status).toBe(200);
  });
});

describe("abuse of codes", () => {
  it("an OTP code works once: not again, not in parallel, not the one that confirmed the setup", async () => {
    const { secret } = await withTotp();
    const before = new Browser();
    await before.login();
    expect((await before.code(codeNow(secret, -1))).status).toBe(401); // the confirming code, still within tolerance

    const code = codeNow(secret);
    const browsers = [new Browser(), new Browser(), new Browser()];
    await Promise.all(browsers.map((b) => b.login()));
    const answers = await Promise.all(browsers.map((b) => b.code(code)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 401, 401]);
    const later = new Browser();
    await later.login();
    expect((await later.code(code)).body.code).toBe("invalidCode");
    advance(30);
    expect((await later.code(codeNow(secret))).status).toBe(200);
  });

  it("two parallel uses of one recovery code: one session", async () => {
    const { recoveryCodes } = await withTotp();
    const browsers = [new Browser(), new Browser()];
    await Promise.all(browsers.map((b) => b.login()));
    const answers = await Promise.all(browsers.map((b) => b.code(recoveryCodes![3]!, "recoveryCode")));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 401]);
  });

  it("ten wrong codes block codes over every pending login, not passkeys; failures are audited without the code", async () => {
    const { browser: own, secret, recoveryCodes } = await withTotp();
    const { passkey } = await addPasskey(own);
    const browser = new Browser();
    await browser.login();
    // In parallel, so that counting after checking would let more through.
    const wrong = await Promise.all(Array.from({ length: 12 }, () => browser.code("zzzz-0000", "recoveryCode")));
    expect(wrong.filter((a) => a.status === 401)).toHaveLength(10);
    expect(wrong.filter((a) => a.status === 429 && a.body.code === "tooManyAttempts")).toHaveLength(2);
    expect(audits("auth.secondFactorFailed")).toHaveLength(10);
    expect(JSON.stringify(db.rows.auditEvent)).not.toContain("zzzz-0000");

    const fresh = new Browser();
    await fresh.login();
    expect((await fresh.code(codeNow(secret))).status).toBe(429);
    expect((await fresh.code(recoveryCodes![0]!, "recoveryCode")).status).toBe(429);
    expect(db.rows.recoveryCode.every((row) => row.usedAt === null)).toBe(true);
    expect((await fresh.passkeyStep(passkey)).status).toBe(200);

    advance(15 * 60);
    const after = new Browser();
    await after.login();
    expect((await after.code(codeNow(secret))).status).toBe(200);
  });

  it("a right code clears the count", async () => {
    const { secret } = await withTotp();
    for (let round = 0; round < 2; round++) {
      const browser = new Browser();
      await browser.login();
      for (let i = 0; i < 9; i++) expect((await browser.code("000")).status).toBe(401);
      expect((await browser.code(codeNow(secret))).status).toBe(200);
      advance(30);
    }
  });
});

describe("abuse of pending logins", () => {
  it("none, made up, expired or already used: loginExpired", async () => {
    const { secret, recoveryCodes } = await withTotp();
    const browser = new Browser();
    const expired = { status: 401, body: { code: "loginExpired" } };
    expect(await browser.code(codeNow(secret))).toMatchObject(expired);
    browser.cookies.set("pending_login", "made-up");
    expect(await browser.code(codeNow(secret))).toMatchObject(expired);

    await browser.login();
    const pending = browser.cookies.get("pending_login")!;
    expect((await browser.code(codeNow(secret))).status).toBe(200);
    const thief = new Browser();
    thief.cookies.set("pending_login", pending);
    expect(await thief.code(recoveryCodes![0]!, "recoveryCode")).toMatchObject(expired);

    const slow = new Browser();
    await slow.login();
    const kept = slow.cookies.get("pending_login")!;
    advance(5 * 60);
    slow.cookies.set("pending_login", kept);
    expect(await slow.code(codeNow(secret))).toMatchObject(expired);
  });

  it("one pending login never gives two sessions, even with two right codes at once", async () => {
    const { recoveryCodes } = await withTotp();
    const browser = new Browser();
    await browser.login();
    const answers = await Promise.all([0, 1].map((i) => browser.code(recoveryCodes![i]!, "recoveryCode")));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 401]);
  });

  it("ends when the user is deactivated, logged out everywhere or has the factors reset", async () => {
    const { secret } = await withTotp();
    const expectExpired = async (change: () => unknown) => {
      const browser = new Browser();
      await browser.login();
      await change();
      expect((await browser.code(codeNow(secret))).body.code).toBe("loginExpired");
      expect(browser.hasSession()).toBe(false);
    };
    await expectExpired(() => userRow(alice).sessionVersion++);
    await expectExpired(() => (userRow(alice).isActive = false));
    userRow(alice).isActive = true;
    await expectExpired(() => clearSecondFactors(db.prisma as never, alice));
    expect(db.rows.recoveryCode).toHaveLength(0);
  });

  it("the stages do not mix: no setup instead of the second step, no second step instead of the setup", async () => {
    await withTotp();
    const second = new Browser();
    await second.login();
    for (const path of ["/login/setup/totp", "/login/setup/passkey/options"]) {
      expect((await second.post(path)).body.code).toBe("loginExpired");
    }
    expect((await second.post("/login/setup/totp/confirm", { code: "123456" })).body.code).toBe("loginExpired");

    requireTwoFactor();
    const setup = new Browser();
    expect((await setup.login("bob")).body.status).toBe("setupRequired");
    expect((await setup.code("123456")).body.code).toBe("loginExpired");
    expect((await setup.post("/login/passkey/options")).body.code).toBe("loginExpired");
  });

  it("a setup cannot be finished once the user got a factor elsewhere", async () => {
    requireTwoFactor();
    const [a, b] = [new Browser(), new Browser()];
    await a.login();
    await b.login();
    const [setupA, setupB] = [await a.post("/login/setup/totp"), await b.post("/login/setup/totp")];
    const answers = await Promise.all([
      a.post("/login/setup/totp/confirm", { code: codeNow(setupA.body.secret) }),
      b.post("/login/setup/totp/confirm", { code: codeNow(setupB.body.secret) }),
    ]);
    expect(answers.map((x) => x.status).sort()).toEqual([200, 401]);
    expect(db.rows.recoveryCode).toHaveLength(10);
  });

  it("a failing store is a 503, never a login; an account without a factor is not affected", async () => {
    const { secret } = await withTotp();
    const pending = new Browser();
    await pending.login();
    const down = async () => Promise.reject(new Error("redis down"));
    setLoginStateStore({ set: down, get: down, take: down, increment: down, delete: down });
    const browser = new Browser();
    expect((await browser.login()).status).toBe(503);
    expect((await pending.code(codeNow(secret))).status).toBe(503);
    expect((await browser.post("/passkey/options")).status).toBe(503);
    expect(browser.hasSession() || pending.hasSession()).toBe(false);
    expect((await browser.login("bob")).body.status).toBe("ok");
  });

  it("a store that fails only at the end still gives no session", async () => {
    const { secret } = await withTotp();
    const memory = createMemoryLoginStateStore(() => Date.now());
    setLoginStateStore({ ...memory, take: async () => Promise.reject(new Error("redis down")) });
    const browser = new Browser();
    await browser.login();
    expect((await browser.code(codeNow(secret), "totp", true)).status).toBe(503);
    expect(browser.hasSession()).toBe(false);
    expect(db.rows.trustedDevice).toHaveLength(0);
  });
});

describe("abuse of passkeys", () => {
  const refused = { status: 401, body: { code: "invalidPasskey" } };

  it("a challenge works once, also when the attempt failed, and expires", async () => {
    const { passkey } = await withPasskey();
    const browser = new Browser();
    const options = (await browser.post("/passkey/options")).body;
    const response = passkey.get(options);
    expect((await browser.post("/passkey", { response })).status).toBe(200);
    expect(await new Browser().post("/passkey", { response })).toMatchObject(refused);
    expect(await new Browser().post("/passkey", { response: passkey.get(options) })).toMatchObject(refused);

    const burnt = (await browser.post("/passkey/options")).body;
    expect(await browser.post("/passkey", { response: passkey.get(burnt, { userVerified: false }) })).toMatchObject(refused);
    expect(await browser.post("/passkey", { response: passkey.get(burnt) })).toMatchObject(refused);

    const old = (await browser.post("/passkey/options")).body;
    advance(5 * 60);
    expect(await browser.post("/passkey", { response: passkey.get(old) })).toMatchObject(refused);
  });

  it("a challenge of another flow, or of another pending login, is refused", async () => {
    const { passkey } = await withPasskey();
    const [a, b] = [new Browser(), new Browser()];
    await a.login();
    await b.login();
    const forA = (await a.post("/login/passkey/options")).body;
    expect(await b.post("/login/passkey", { response: passkey.get(forA) })).toMatchObject(refused);
    const alone = (await a.post("/passkey/options")).body;
    expect(await a.post("/login/passkey", { response: passkey.get(alone) })).toMatchObject(refused);
    const second = (await a.post("/login/passkey/options")).body;
    expect(await new Browser().post("/passkey", { response: passkey.get(second) })).toMatchObject(refused);
    expect(a.hasSession() || b.hasSession()).toBe(false);
  });

  it("missing user verification, wrong origin, wrong domain, wrong user handle, bad signature: the same refusal", async () => {
    const { passkey } = await withPasskey();
    const browser = new Browser();
    for (const faults of [
      { userVerified: false },
      { origin: "https://evil.example" },
      { origin: "http://localhost:5173" },
      { rpId: "evil.example" },
      { userHandle: Buffer.from(bob).toString("base64url") },
    ]) {
      const answer = await browser.passkeyLogin(passkey, faults);
      expect(answer).toMatchObject(refused);
    }
    const options = (await browser.post("/passkey/options")).body;
    const forged = passkey.get(options);
    forged.response.signature = new VirtualPasskey(ORIGIN).get(options).response.signature;
    expect(await browser.post("/passkey", { response: forged })).toMatchObject(refused);
    expect(browser.hasSession()).toBe(false);
    // Nothing was wrong with the passkey itself.
    expect((await browser.passkeyLogin(passkey, { userHandle: null })).status).toBe(200);
  });

  it("an unknown passkey and one of a deactivated user get the same answer", async () => {
    const { passkey } = await withPasskey();
    const unknown = await new Browser().passkeyLogin(new VirtualPasskey(ORIGIN));
    userRow(alice).isActive = false;
    const inactive = await new Browser().passkeyLogin(passkey);
    expect(inactive).toMatchObject(refused);
    expect(inactive.body).toEqual(unknown.body);
    expect(audits("auth.loginFailed").at(-1)).toMatchObject({ userId: null, meta: { method: "passkey" } });
  });

  it("another user's passkey does not pass the second step", async () => {
    const { browser: own } = await withTotp("alice");
    const { passkey: bobs } = await withPasskey("bob");
    const browser = new Browser();
    await browser.login();
    // Alice has no passkey, so there are not even options.
    expect((await browser.post("/login/passkey/options")).body.code).toBe("passkeysUnavailable");
    await addPasskey(own);
    const second = new Browser();
    await second.login();
    expect(await second.passkeyStep(bobs)).toMatchObject(refused);
    expect(await second.passkeyStep(bobs, false, { userHandle: null })).toMatchObject(refused);
    expect(second.hasSession()).toBe(false);
    expect(audits("auth.secondFactorFailed").at(-1)).toMatchObject({ userId: alice, meta: { method: "passkeySecondStep" } });
  });

  it("asking for options is limited per address", async () => {
    const browser = new Browser();
    const answers = await Promise.all(Array.from({ length: 61 }, () => browser.post("/passkey/options")));
    expect(answers.filter((a) => a.status === 200)).toHaveLength(60);
    expect(answers.filter((a) => a.status === 429)).toHaveLength(1);
  });

  it("a counter that went backwards (a copied authenticator) is refused", async () => {
    const { passkey } = await withPasskey();
    expect((await new Browser().passkeyLogin(passkey)).status).toBe(200);
    passkey.counter = 0;
    expect(await new Browser().passkeyLogin(passkey)).toMatchObject(refused);
  });

  it("registration: UV, origin, a foreign or used challenge, certificates and duplicates are refused", async () => {
    const browser = new Browser();
    await browser.login();
    const x5c = new Map([["x5c", Buffer.from("certificate")]]);
    for (const faults of [
      { userVerified: false },
      { origin: "https://evil.example" },
      { rpId: "evil.example" },
      { attestation: { fmt: "packed", attStmt: x5c } },
      { attestation: { fmt: "android-key", attStmt: x5c } },
    ]) {
      const { done } = await addPasskey(browser, faults);
      expect(done).toMatchObject({ status: 400, body: { code: "invalidPasskey" } });
    }
    // The last two were refused before the library could look at the certificate (it may fetch addresses from it).
    const reasons = vi.mocked(logger.info).mock.calls.map(([entry]) => (entry as { reason?: string }).reason);
    expect(reasons.slice(-2)).toEqual(['unrequested attestation "packed"', 'unrequested attestation "android-key"']);
    expect(db.rows.passkey).toHaveLength(0);

    const expired = { status: 400, body: { code: "setupExpired" } };
    const { passkey, options } = await addPasskey(browser);
    const again = { name: "Again", response: new VirtualPasskey(ORIGIN).create(options) };
    expect(await browser.post("/passkeys", again)).toMatchObject(expired);
    const loginOptions = { ...options, challenge: (await browser.post("/passkey/options")).body.challenge };
    expect(
      await browser.post("/passkeys", { name: "x", response: new VirtualPasskey(ORIGIN).create(loginOptions) }),
    ).toMatchObject(expired);

    // Bob's browser can use neither Alice's challenge nor her passkey.
    const other = new Browser();
    await other.login("bob");
    const hers = (await browser.post("/passkeys/options", { currentPassword: PASSWORD })).body;
    expect(hers.excludeCredentials.map((c: { id: string }) => c.id)).toEqual([passkey.id]);
    expect(await other.post("/passkeys", { name: "x", response: new VirtualPasskey(ORIGIN).create(hers) })).toMatchObject(expired);
    expect((await addPasskey(other, {}, passkey)).done.status).toBe(409);
    expect(db.rows.passkey).toHaveLength(1);
  });
});

describe("trusted browsers", () => {
  async function trusted() {
    const { secret } = await withTotp();
    const browser = new Browser();
    await browser.login();
    expect((await browser.code(codeNow(secret), "totp", true)).status).toBe(200);
    return browser;
  }

  it("skips the second step, never the password, and survives a plain logout", async () => {
    const browser = await trusted();
    expect(db.rows.trustedDevice).toMatchObject([{ userId: alice, label: "Chrome on macOS" }]);
    expect(JSON.stringify(db.rows.trustedDevice)).not.toContain(browser.cookies.get(`trusted_device_${alice}`));
    await browser.post("/logout");
    expect((await browser.login("alice", "wrong")).status).toBe(401);
    expect((await browser.login()).body.status).toBe("ok");
    expect(audits("auth.login").at(-1)!.meta).toEqual({ method: "trustedDevice" });
    expect((await browser.call("GET", "/security")).body.trustedDevices).toMatchObject([{ current: true, label: "Chrome on macOS" }]);
    expect((await new Browser().login()).body.status).toBe("secondFactor");
  });

  it("is not created without the checkbox or after a wrong code", async () => {
    const { secret } = await withTotp();
    const browser = new Browser();
    await browser.login();
    await browser.code("000000", "totp", true);
    await browser.code(codeNow(secret));
    expect(db.rows.trustedDevice).toHaveLength(0);
  });

  it("ends after 30 days (use does not extend it), a session-version bump, removal, and for another user", async () => {
    const browser = await trusted();
    const status = async () => (await browser.login()).body.status;
    advance(29 * 86_400);
    expect(await status()).toBe("ok");
    advance(86_400);
    expect(await status()).toBe("secondFactor");

    const token = browser.cookies.get(`trusted_device_${alice}`)!;
    db.rows.trustedDevice[0]!.expiresAt = new Date(Date.now() + 86_400_000);
    expect(await status()).toBe("ok");
    userRow(alice).sessionVersion++;
    expect(await status()).toBe("secondFactor");
    userRow(alice).sessionVersion--;
    expect(await status()).toBe("ok");

    await withTotp("bob");
    const bobs = new Browser();
    bobs.cookies.set(`trusted_device_${bob}`, token);
    expect((await bobs.login("bob")).body.status).toBe("secondFactor");

    const id = (await browser.call("GET", "/security")).body.trustedDevices[0].id;
    expect((await browser.call("DELETE", `/trusted-devices/${id}`)).status).toBe(204);
    expect(audits("auth.trustedDeviceRemoved")).toHaveLength(1);
    expect(await status()).toBe("secondFactor");
  });

  it("a password change ends the trust of every browser", async () => {
    const browser = await trusted();
    expect((await browser.post("/change-password", { currentPassword: PASSWORD, newPassword: "another-password" })).status).toBe(200);
    expect((await browser.login("alice", "another-password")).body.status).toBe("secondFactor");
  });

  it("labels come from a fixed list, whatever the header says", () => {
    expect(deviceLabel(CHROME_MAC)).toBe("Chrome on macOS");
    expect(deviceLabel(`${CHROME_MAC} Edg/143.0`)).toBe("Edge on macOS");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0")).toBe("Firefox on Windows");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605 Version/19.0 Mobile/15E148 Safari/604.1")).toBe("Safari on iPhone");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36")).toBe("Chrome on Android");
    expect(deviceLabel("<script>")).toBe("Unknown browser");
    expect(deviceLabel(undefined)).toBe("Unknown browser");
  });
});

describe("the own account", () => {
  it("needs a session", async () => {
    const browser = new Browser();
    expect((await browser.call("GET", "/security")).status).toBe(401);
    expect((await browser.post("/totp/setup", { currentPassword: PASSWORD })).status).toBe(401);
  });

  it("shows the factors, never a secret", async () => {
    const { browser, secret } = await withTotp();
    await addPasskey(browser);
    const security = await browser.call("GET", "/security");
    expect(security.body).toEqual({
      totp: { enabled: true, enabledAt: expect.any(String), usable: true },
      passkeys: [{ id: expect.any(String), name: "Laptop", createdAt: expect.any(String), lastUsedAt: null, usable: true }],
      recoveryCodesLeft: 10,
      trustedDevices: [],
      required: false,
    });
    const everything = JSON.stringify([security.body, db.rows.auditEvent, userRow(alice)], (_k, v: unknown) =>
      typeof v === "bigint" ? String(v) : v,
    );
    expect(everything).not.toContain(secret);
  });

  it("recovery codes come with the first factor only; regenerating voids the old ones", async () => {
    const { browser, secret, recoveryCodes } = await withTotp();
    expect(new Set(recoveryCodes).size).toBe(10);
    expect(recoveryCodes!.every((code) => /^[a-z2-7]{4}(-[a-z2-7]{4}){3}$/.test(code))).toBe(true);
    expect(JSON.stringify(db.rows.recoveryCode)).not.toContain(recoveryCodes![0]);
    expect((await addPasskey(browser)).done.body).toEqual({ recoveryCodes: null });
    const fresh = await browser.post("/recovery-codes", { currentPassword: PASSWORD });
    expect(fresh.headers.get("cache-control")).toBe("no-store");
    expect(fresh.body.recoveryCodes).toHaveLength(10);
    const login = new Browser();
    await login.login();
    expect((await login.code(recoveryCodes![1]!, "recoveryCode")).status).toBe(401);
    expect((await login.code(fresh.body.recoveryCodes[1], "recoveryCode")).status).toBe(200);
    expect(codeNow(secret)).toHaveLength(6);

    const none = new Browser();
    await none.login("bob");
    expect((await none.post("/recovery-codes", { currentPassword: PASSWORD })).status).toBe(409);
  });

  it("removing the last factor clears codes and trusted browsers and the password is enough again", async () => {
    const { browser, secret } = await withTotp();
    const other = new Browser();
    await other.login();
    await other.code(codeNow(secret), "totp", true);
    await addPasskey(browser);
    expect((await browser.post("/totp/disable", { currentPassword: PASSWORD })).status).toBe(204);
    expect(db.rows.recoveryCode).toHaveLength(10);
    expect(db.rows.trustedDevice).toHaveLength(1);
    const id = db.rows.passkey[0]!.id;
    expect((await browser.post(`/passkeys/${id}/remove`, { currentPassword: PASSWORD })).status).toBe(204);
    expect([db.rows.passkey, db.rows.recoveryCode, db.rows.trustedDevice].map((rows) => rows.length)).toEqual([0, 0, 0]);
    expect(userRow(alice)).toMatchObject({ totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null });
    expect((await new Browser().login()).body.status).toBe("ok");
    expect(["auth.totpDisabled", "auth.passkeyRemoved"].map((a) => audits(a).length)).toEqual([1, 1]);
  });

  it("the last factor stays while the station requires one, also against two parallel removals", async () => {
    const { browser } = await withTotp();
    requireTwoFactor();
    const body = { currentPassword: PASSWORD };
    expect(await browser.post("/totp/disable", body)).toMatchObject({ status: 409, body: { code: "factorRequired" } });
    expect(userRow(alice).totpEnabledAt).not.toBeNull();
    await addPasskey(browser);
    const id = db.rows.passkey[0]!.id;
    const answers = await Promise.all([browser.post("/totp/disable", body), browser.post(`/passkeys/${id}/remove`, body)]);
    expect(answers.map((a) => a.status).sort()).toEqual([204, 409]);
    expect(db.rows.recoveryCode).toHaveLength(10);
  });

  it("while one is required, the last factor that still works stays; a dead one may go", async () => {
    const { browser, recoveryCodes } = await withTotp();
    await addPasskey(browser);
    await addPasskey(browser);
    config.publicBaseUrl = "https://new.example"; // both passkeys are dead now
    requireTwoFactor();
    const body = { currentPassword: PASSWORD };
    const remove = (i: number) => browser.post(`/passkeys/${db.rows.passkey[i]!.id}/remove`, body);
    expect(await browser.post("/totp/disable", body)).toMatchObject({ status: 409, body: { code: "factorRequired" } });
    expect(userRow(alice).totpEnabledAt).not.toBeNull();
    expect((await remove(0)).status).toBe(204);

    // Now the OTP is dead too: of the two dead ones one may go, but not the very last.
    config.jwt.secret = "a-new-secret";
    const login = new Browser();
    await login.login();
    expect((await login.code(recoveryCodes![0]!, "recoveryCode")).status).toBe(200);
    expect((await login.post("/totp/disable", body)).status).toBe(204);
    const id = db.rows.passkey[0]!.id;
    expect(await login.post(`/passkeys/${id}/remove`, body)).toMatchObject({ status: 409, body: { code: "factorRequired" } });
    expect(db.rows.passkey).toHaveLength(1);
  });

  it("first and last factor are decided in serializable transactions, and a conflict at COMMIT is retried", async () => {
    const browser = new Browser();
    await browser.login();
    const { secret } = (await browser.post("/totp/setup", { currentPassword: PASSWORD })).body;
    db.transactions.conflicts = 1;
    const done = await browser.post("/totp/confirm", { code: codeNow(secret) });
    expect(done.status).toBe(200);
    const stored = () => db.rows.recoveryCode.map((row) => row.codeHash).sort();
    expect(done.body.recoveryCodes).toHaveLength(10);
    expect(stored()).toEqual(done.body.recoveryCodes.map(hashRecoveryCode).sort());

    db.transactions.conflicts = 1;
    const again = await browser.post("/recovery-codes", { currentPassword: PASSWORD });
    expect(stored()).toEqual(again.body.recoveryCodes.map(hashRecoveryCode).sort());

    db.transactions.conflicts = 1;
    expect((await browser.post("/totp/disable", { currentPassword: PASSWORD })).status).toBe(204);
    expect(db.transactions.isolation).toEqual(Array(6).fill("Serializable"));
  });

  it("a forced setup survives a conflict at COMMIT, although its pending login is already used up", async () => {
    requireTwoFactor();
    const browser = new Browser();
    await browser.login();
    const { secret } = (await browser.post("/login/setup/totp")).body;
    db.transactions.conflicts = 1;
    expect((await browser.post("/login/setup/totp/confirm", { code: codeNow(secret) })).status).toBe(200);
    expect(await browser.loggedIn()).toBe(true);
  });

  it("every password prompt answers 400 wrongPassword, and they share one limit", async () => {
    const { browser } = await withTotp();
    await addPasskey(browser);
    const id = db.rows.passkey[0]!.id;
    const wrong = { currentPassword: "wrong" };
    const paths = ["/totp/setup", "/totp/disable", "/passkeys/options", `/passkeys/${id}/remove`, "/recovery-codes"];
    for (const path of [...paths, ...paths.slice(0, 4)]) {
      expect(await browser.post(path, wrong)).toMatchObject({ status: 400, body: { code: "wrongPassword" } });
    }
    const change = await browser.post("/change-password", { ...wrong, newPassword: "another-password" });
    expect(change).toMatchObject({ status: 400, body: { code: "wrongPassword" } });
    for (const path of ["/recovery-codes", "/totp/disable"]) {
      expect((await browser.post(path, { currentPassword: PASSWORD })).status).toBe(429);
    }
    expect(userRow(alice).totpEnabledAt).not.toBeNull();
    expect(await browser.loggedIn()).toBe(true);
  });

  it("an OTP setup: nothing active before the code, gone after 10 minutes or a logout everywhere", async () => {
    const browser = new Browser();
    await browser.login();
    expect((await browser.post("/totp/confirm", { code: "123456" })).body.code).toBe("setupExpired");
    const first = (await browser.post("/totp/setup", { currentPassword: PASSWORD })).body;
    expect((await browser.post("/totp/confirm", { code: codeNow(first.secret, 9) })).body.code).toBe("invalidCode");
    expect((await new Browser().login()).body.status).toBe("ok");
    advance(10 * 60);
    expect((await browser.post("/totp/confirm", { code: codeNow(first.secret) })).body.code).toBe("setupExpired");

    const second = (await browser.post("/totp/setup", { currentPassword: PASSWORD })).body;
    userRow(alice).sessionVersion++;
    await browser.login();
    expect((await browser.post("/totp/confirm", { code: codeNow(second.secret) })).body.code).toBe("setupExpired");
    expect(userRow(alice).totpEnabledAt).toBeNull();
  });

  it("an open OTP setup takes ten codes, then needs the password again", async () => {
    const browser = new Browser();
    await browser.login();
    const start = async () => (await browser.post("/totp/setup", { currentPassword: PASSWORD })).body.secret as string;
    const secret = await start();
    // In parallel, so that counting after checking would let more through.
    const guesses = await Promise.all(
      Array.from({ length: 12 }, () => browser.post("/totp/confirm", { code: codeNow(secret, 9) })),
    );
    expect(guesses.filter((a) => a.status === 400 && a.body.code === "invalidCode")).toHaveLength(10);
    expect(guesses.filter((a) => a.status === 400 && a.body.code === "setupExpired")).toHaveLength(2);
    expect((await browser.post("/totp/confirm", { code: codeNow(secret) })).body.code).toBe("setupExpired");
    expect(userRow(alice).totpEnabledAt).toBeNull();
    expect((await browser.post("/totp/confirm", { code: codeNow(await start()) })).status).toBe(200);
  });

  it("a password change keeps this browser logged in, but not for longer than the login would have lasted", async () => {
    const browser = new Browser();
    await browser.login();
    const exp = () =>
      JSON.parse(Buffer.from(browser.cookies.get("refresh_token")!.split(".")[1]!, "base64url").toString()).exp as number;
    const before = exp();
    const old = new Map(browser.cookies);
    advance(6 * 86_400);
    await browser.post("/refresh");
    const body = { currentPassword: PASSWORD, newPassword: "another-password" };
    expect((await browser.post("/change-password", body)).status).toBe(200);
    expect(await browser.loggedIn()).toBe(true);
    // The deadline of a login is its refresh token's lifetime plus one last access token (15 minutes).
    expect(exp()).toBeLessThanOrEqual(before + 15 * 60);
    const copy = new Browser();
    for (const [name, value] of old) copy.cookies.set(name, value);
    expect((await copy.post("/refresh")).status).toBe(401);
    // Logging out still ends it.
    const kept = new Map(browser.cookies);
    await browser.post("/logout");
    for (const [name, value] of kept) copy.cookies.set(name, value);
    expect(await copy.loggedIn()).toBe(false);
  });

  it("after JWT_SECRET changed OTP still counts, is not offered and can be set up again", async () => {
    const { secret, recoveryCodes } = await withTotp();
    config.jwt.secret = "a-new-secret";
    const browser = new Browser();
    expect((await browser.login()).body).toEqual({ status: "secondFactor", methods: ["recoveryCode"] });
    expect((await browser.code(codeNow(secret))).status).toBe(401);
    expect((await browser.code(recoveryCodes![0]!, "recoveryCode")).status).toBe(200);
    expect((await browser.call("GET", "/security")).body.totp).toMatchObject({ enabled: true, usable: false });
    const again = (await browser.post("/totp/setup", { currentPassword: PASSWORD })).body;
    const done = await browser.post("/totp/confirm", { code: codeNow(again.secret) });
    expect(done.body).toEqual({ recoveryCodes: null });
    expect((await browser.call("GET", "/security")).body.totp.usable).toBe(true);
  });

  it("another user's passkey and trusted browser do not exist for you", async () => {
    await withPasskey("alice");
    db.rows.trustedDevice.push({ id: "hers", userId: alice, tokenHash: "x", sessionVersion: 0, expiresAt: new Date(Date.now() + 1e9) });
    const browser = new Browser();
    await browser.login("bob");
    const id = db.rows.passkey[0]!.id;
    expect((await browser.call("PATCH", `/passkeys/${id}`, { name: "Mine" })).status).toBe(404);
    expect((await browser.post(`/passkeys/${id}/remove`, { currentPassword: PASSWORD })).status).toBe(404);
    expect((await browser.call("DELETE", "/trusted-devices/hers")).status).toBe(404);
    expect((await browser.call("DELETE", "/trusted-devices")).status).toBe(204);
    expect(db.rows.passkey[0]!.name).toBe("Laptop");
    expect(db.rows.trustedDevice).toHaveLength(1);
  });

  it("renames a passkey; at most 20 of them", async () => {
    const { browser } = await withPasskey();
    const id = db.rows.passkey[0]!.id;
    expect((await browser.call("PATCH", `/passkeys/${id}`, { name: "  Work laptop " })).body).toMatchObject({ id, name: "Work laptop", usable: true });
    expect(audits("auth.passkeyRenamed")).toHaveLength(1);
    const options = (await browser.post("/passkeys/options", { currentPassword: PASSWORD })).body;
    for (let i = 1; i < 20; i++) db.rows.passkey.push({ ...db.rows.passkey[0], id: `x${i}`, credentialId: `x${i}` });
    expect((await browser.post("/passkeys/options", { currentPassword: PASSWORD })).status).toBe(409);
    expect((await browser.post("/passkeys", { name: "x", response: new VirtualPasskey(ORIGIN).create(options) })).status).toBe(409);
    expect(db.rows.passkey).toHaveLength(20);
  });
});

describe("where passkeys can be used", () => {
  const configFor = async (url: string) => {
    config.publicBaseUrl = url;
    return (await new Browser().call("GET", "/config")).body.passkeys;
  };

  it.each([
    ["https://radio.example/", { available: true, rpId: "radio.example", reason: null }],
    ["http://localhost:8000", { available: true, rpId: "localhost", reason: null }],
    ["http://radio.localhost", { available: true, rpId: "radio.localhost", reason: null }],
    ["", { available: true, rpId: "localhost", reason: null }],
    ["http://radio.example", { available: false, rpId: null, reason: "insecure" }],
    ["http://notlocalhost", { available: false, rpId: null, reason: "insecure" }],
    ["not a url", { available: false, rpId: null, reason: "insecure" }],
    ["https://192.0.2.7", { available: false, rpId: null, reason: "ipAddress" }],
    ["http://[::1]:8000", { available: false, rpId: null, reason: "ipAddress" }],
  ])("%s", async (url, expected) => {
    expect(await configFor(url)).toEqual(expected);
  });

  it("on an install without passkeys every passkey route says so, and OTP works", async () => {
    config.publicBaseUrl = "http://192.0.2.7";
    const { browser } = await withTotp();
    const unavailable = { status: 409, body: { code: "passkeysUnavailable" } };
    expect(await browser.post("/passkeys/options", { currentPassword: PASSWORD })).toMatchObject(unavailable);
    expect(await browser.post("/passkey/options")).toMatchObject(unavailable);
    expect(await browser.post("/passkey", { response: new VirtualPasskey(ORIGIN).get({ challenge: "x" }) })).toMatchObject(unavailable);
  });

  it("after the domain changed the old passkey still counts but is refused and not offered", async () => {
    const { passkey, browser } = await withPasskey();
    config.publicBaseUrl = "https://new.example";
    const login = new Browser();
    expect((await login.login()).body).toEqual({ status: "secondFactor", methods: ["recoveryCode"] });
    expect((await login.passkeyLogin(passkey)).status).toBe(401);
    expect((await login.passkeyLogin(passkey, { origin: "https://new.example", rpId: "new.example" })).status).toBe(401);
    expect((await browser.call("GET", "/security")).body.passkeys[0].usable).toBe(false);
  });

  it("the Vite dev origin is accepted only outside production", async () => {
    config.publicBaseUrl = "http://localhost:8000";
    const { passkey } = await withPasskey();
    const faults = { origin: "http://localhost:5173" };
    expect((await new Browser().passkeyLogin(passkey, faults)).status).toBe(401);
    config.isProduction = false;
    try {
      expect((await new Browser().passkeyLogin(passkey, faults)).status).toBe(200);
    } finally {
      config.isProduction = true;
    }
  });
});
