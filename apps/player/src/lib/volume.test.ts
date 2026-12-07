import { describe, expect, it } from "vitest";
import { parseStoredVolume } from "./volume";

describe("parseStoredVolume", () => {
  it("starts a first-time listener (nothing stored) at full volume, not muted", () => {
    expect(parseStoredVolume(null)).toBe(1);
    expect(parseStoredVolume("")).toBe(1);
  });

  it("keeps a stored volume, including a deliberate 0", () => {
    expect(parseStoredVolume("0.4")).toBe(0.4);
    expect(parseStoredVolume("0")).toBe(0);
    expect(parseStoredVolume("1")).toBe(1);
  });

  it("falls back to full volume for garbage or out-of-range values", () => {
    expect(parseStoredVolume("abc")).toBe(1);
    expect(parseStoredVolume("-0.5")).toBe(1);
    expect(parseStoredVolume("2")).toBe(1);
  });
});
