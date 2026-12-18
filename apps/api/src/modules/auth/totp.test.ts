import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, matchTotpStep, newTotpSecret, otpauthUrl, totpCode, totpStepAt } from "./totp.js";

// RFC 6238 appendix B, the SHA-1 rows: ASCII key, 8 digits.
const RFC_KEY = Buffer.from("12345678901234567890");
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("TOTP", () => {
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("matches the RFC 6238 vector at %i s", (seconds, code) => {
    const step = totpStepAt(seconds * 1000);
    expect(totpCode(RFC_KEY, step, 8)).toBe(code);
    // Six digits are the last six of the eight.
    expect(totpCode(RFC_KEY, step)).toBe(code.slice(2));
    expect(matchTotpStep(RFC_SECRET, code.slice(2), seconds * 1000)).toBe(step);
  });

  it("base32 as in RFC 4648, both ways", () => {
    const vectors = [["", ""], ["f", "MY"], ["fo", "MZXQ"], ["foo", "MZXW6"], ["foob", "MZXW6YQ"], ["fooba", "MZXW6YTB"], ["foobar", "MZXW6YTBOI"]];
    for (const [plain, encoded] of vectors) {
      expect(base32Encode(Buffer.from(plain!))).toBe(encoded);
      expect(base32Decode(encoded!).toString()).toBe(plain);
    }
    expect(base32Encode(RFC_KEY)).toBe(RFC_SECRET);
    expect(() => base32Decode("0189")).toThrow();
  });

  it("accepts one step either way and nothing further", () => {
    const now = 1_800_000_015_000;
    const step = totpStepAt(now);
    for (const offset of [-1, 0, 1]) expect(matchTotpStep(RFC_SECRET, totpCode(RFC_KEY, step + offset), now)).toBe(step + offset);
    for (const offset of [-2, 2]) expect(matchTotpStep(RFC_SECRET, totpCode(RFC_KEY, step + offset), now)).toBeNull();
  });

  it("ignores spaces and dashes, refuses anything that is not six digits", () => {
    const now = 59_000;
    expect(matchTotpStep(RFC_SECRET, "287 082", now)).toBe(1);
    expect(matchTotpStep(RFC_SECRET, "287-082", now)).toBe(1);
    for (const bad of ["", "28708", "2870822", "94287082", "28708a", "٢٨٧٠٨٢"]) expect(matchTotpStep(RFC_SECRET, bad, now)).toBeNull();
  });

  it("secrets are 160 random bits and the otpauth address is escaped", () => {
    expect(base32Decode(newTotpSecret())).toHaveLength(20);
    expect(newTotpSecret()).not.toBe(newTotpSecret());
    const url = new URL(otpauthUrl("ABC", "Radio: A & B", "jana@x"));
    expect(decodeURIComponent(url.pathname)).toBe("/Radio  A & B:jana@x");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      secret: "ABC", issuer: "Radio  A & B", algorithm: "SHA1", digits: "6", period: "30",
    });
  });
});
