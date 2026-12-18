import express from "express";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { ACCOUNT_REQUEST_LIMIT, LOGIN_IP_FAILURE_LIMIT, accountRateLimit, loginIpRateLimit, loginKey } from "./rateLimit.js";

describe("loginKey", () => {
  it("combines ip and lower-cased username", () => {
    expect(loginKey("1.2.3.4", { username: "Admin" })).toBe("1.2.3.4|admin");
  });
  it("tolerates a missing/invalid body", () => {
    expect(loginKey(undefined, undefined)).toBe("unknown|");
    expect(loginKey("1.2.3.4", { username: 5 })).toBe("1.2.3.4|");
  });
});

describe("loginIpRateLimit", () => {
  it("throttles one IP rotating usernames after the per-IP failure limit", async () => {
    const app = express();
    app.use(express.json());
    let handled = 0;
    app.post("/login", loginIpRateLimit, (_req, res) => {
      handled++;
      res.status(401).json({ error: "invalid username or password" });
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/login`;
    try {
      const statuses: number[] = [];
      for (let i = 0; i <= LOGIN_IP_FAILURE_LIMIT; i++) {
        const r = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username: `user${i}`, password: "x" }),
        });
        statuses.push(r.status);
      }
      expect(statuses.slice(0, LOGIN_IP_FAILURE_LIMIT).every((s) => s === 401)).toBe(true);
      expect(statuses[LOGIN_IP_FAILURE_LIMIT]).toBe(429);
      expect(handled).toBe(LOGIN_IP_FAILURE_LIMIT); // the throttled attempt never reaches the handler (no audit row)
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("accountRateLimit", () => {
  it("counts every request per user, so one user's limit does not stop another behind the same address", async () => {
    const app = express();
    app.use((req, _res, next) => {
      (req as unknown as { user: { id: string } }).user = { id: String(req.headers["x-user"]) };
      next();
    });
    app.get("/me", accountRateLimit, (_req, res) => {
      res.json({ ok: true });
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/me`;
    const get = (user: string) => fetch(url, { headers: { "x-user": user } }).then((r) => r.status);
    try {
      const statuses: number[] = [];
      for (let i = 0; i <= ACCOUNT_REQUEST_LIMIT; i++) statuses.push(await get("a"));
      expect(statuses.slice(0, ACCOUNT_REQUEST_LIMIT).every((s) => s === 200)).toBe(true);
      expect(statuses[ACCOUNT_REQUEST_LIMIT]).toBe(429);
      expect(await get("b")).toBe(200);
    } finally {
      server.close();
    }
  });
});
