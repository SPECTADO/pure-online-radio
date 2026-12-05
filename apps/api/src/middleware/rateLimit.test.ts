import { describe, expect, it } from "vitest";
import { loginKey } from "./rateLimit.js";

describe("loginKey", () => {
  it("combines ip and lower-cased username", () => {
    expect(loginKey("1.2.3.4", { username: "Admin" })).toBe("1.2.3.4|admin");
  });
  it("tolerates a missing/invalid body", () => {
    expect(loginKey(undefined, undefined)).toBe("unknown|");
    expect(loginKey("1.2.3.4", { username: 5 })).toBe("1.2.3.4|");
  });
});
