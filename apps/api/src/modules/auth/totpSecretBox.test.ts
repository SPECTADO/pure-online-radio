import { beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ jwt: { secret: "first-secret" } }));
const warn = vi.hoisted(() => vi.fn());
vi.mock("../../config/env.js", () => ({ config }));
vi.mock("../../logger.js", () => ({ logger: { warn } }));
const { decryptTotpSecret, encryptTotpSecret } = await import("./totpSecretBox.js");

beforeEach(() => {
  config.jwt.secret = "first-secret";
  warn.mockClear();
});

describe("OTP secrets at rest", () => {
  it("round trip, never the same text twice, never the secret in it", () => {
    const a = encryptTotpSecret("JBSWY3DPEHPK3PXP", "u1");
    expect(a).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(a).not.toContain("JBSWY3DPEHPK3PXP");
    expect(encryptTotpSecret("JBSWY3DPEHPK3PXP", "u1")).not.toBe(a);
    expect(decryptTotpSecret(a, "u1")).toBe("JBSWY3DPEHPK3PXP");
  });

  it("is bound to the user, the key and every byte; a failure is logged without the value", () => {
    const stored = encryptTotpSecret("JBSWY3DPEHPK3PXP", "u1");
    expect(decryptTotpSecret(stored, "u2")).toBeNull();
    const [version, iv, data, tag] = stored.split(".") as [string, string, string, string];
    const flipped = Buffer.from(data, "base64url");
    flipped[0]! ^= 1;
    expect(decryptTotpSecret([version, iv, flipped.toString("base64url"), tag].join("."), "u1")).toBeNull();
    // A shortened tag must not be accepted as an easier one to guess.
    expect(decryptTotpSecret([version, iv, data, tag.slice(0, 6)].join("."), "u1")).toBeNull();
    for (const bad of ["", "v1", `v2.${iv}.${data}.${tag}`, `${stored}.x`]) expect(decryptTotpSecret(bad, "u1")).toBeNull();
    config.jwt.secret = "changed";
    expect(decryptTotpSecret(stored, "u1")).toBeNull();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(data);
  });
});
