import { describe, expect, it } from "vitest";
import { isPlaceholderSecret, weakSecretProblems } from "./secretCheck.js";

const good = {
  JWT_SECRET: "a".repeat(64),
  ENCODER_CALLBACK_TOKEN: "f3a9c1d2e4b5a6978877665544332211",
  API_NATS_PASSWORD: "0123456789abcdef",
  CONTROL_PANEL_NATS_PASSWORD: "fedcba9876543210",
};

describe("weakSecretProblems", () => {
  it("accepts generated secrets", () => {
    expect(weakSecretProblems(good)).toEqual([]);
  });

  it("names every .env.example placeholder", () => {
    const problems = weakSecretProblems({
      JWT_SECRET: "change-me-to-a-long-random-string",
      ENCODER_CALLBACK_TOKEN: "change-me",
      API_NATS_PASSWORD: "change-me",
      CONTROL_PANEL_NATS_PASSWORD: "Change-Me",
    });
    expect(problems).toHaveLength(4);
    expect(problems.join("\n")).toMatch(/JWT_SECRET.*placeholder/);
  });

  it("refuses a short JWT secret", () => {
    expect(weakSecretProblems({ ...good, JWT_SECRET: "short-secret" })).toEqual(["JWT_SECRET is shorter than 32 characters"]);
  });

  it("recognises the placeholder spellings", () => {
    expect(isPlaceholderSecret("change-me")).toBe(true);
    expect(isPlaceholderSecret(" changeme ")).toBe(true);
    expect(isPlaceholderSecret("xchange-me")).toBe(false);
  });
});
