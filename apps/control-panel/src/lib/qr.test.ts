import { describe, expect, it } from "vitest";
import { qrPathData, qrShape } from "./qr";

describe("qrPathData", () => {
  it("draws runs of dark modules as rectangles inside the quiet zone", () => {
    const shape = qrPathData(
      [
        [true, true, false],
        [false, true, false],
        [false, false, true],
      ],
      1,
    );
    expect(shape.size).toBe(5);
    expect(shape.path).toBe("M1 1h2v1h-2zM2 2h1v1h-1zM3 3h1v1h-1z");
  });
  it("has no rectangle for a blank matrix", () => {
    expect(qrPathData([[false, false]], 4).path).toBe("");
  });
});

describe("qrShape", () => {
  it("encodes an otpauth address into a square with a four-module border", () => {
    const shape = qrShape("otpauth://totp/Radio:pat?secret=JBSWY3DPEHPK3PXP&issuer=Radio");
    expect(shape.size).toBeGreaterThan(8);
    expect(shape.path.startsWith("M")).toBe(true);
    expect(shape.path).toMatch(/^[Mhvz0-9 -]+$/);
  });
});
