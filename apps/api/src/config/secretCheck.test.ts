import { describe, expect, it } from "vitest";
import { isLocalBaseUrl, isPlaceholderSecret, urlPassword, weakSecretProblems } from "./secretCheck.js";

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

  it("checks the passwords of the services behind the api", () => {
    const problems = weakSecretProblems({
      ...good,
      DATABASE_URL: "postgresql://radio:change-me@postgres:5432/radio?schema=public",
      REDIS_URL: "redis://:change-me@redis:6379",
      S3_SECRET_ACCESS_KEY: "change-me",
      ICECAST_ADMIN_PASSWORD: "change-me",
    });
    expect(problems).toHaveLength(4);
    expect(problems.join("\n")).toMatch(/POSTGRES_PASSWORD/);
    expect(
      weakSecretProblems({
        ...good,
        DATABASE_URL: "postgresql://radio:s3cr3t%40x@postgres:5432/radio",
        REDIS_URL: "redis://redis:6379",
        ICECAST_ADMIN_PASSWORD: undefined,
      }),
    ).toEqual([]);
    expect(urlPassword("postgresql://radio:p%40ss@postgres/radio")).toBe("p@ss");
    expect(urlPassword("not a url")).toBeNull();
  });

  it("tells a development address from a real one", () => {
    for (const url of ["http://localhost", "http://localhost:8000", "http://radio.localhost", "http://127.0.0.1:8000", "http://192.168.1.20", "http://10.0.0.5", "http://172.20.1.1", "http://studio.local", "http://[::1]:8000", "", "localhost:8000", "http://nas:8000", "http://radio.lan", "http://localhost.", "http://100.100.1.2"]) {
      expect(isLocalBaseUrl(url), url).toBe(true);
    }
    for (const url of ["https://radio.example.com", "http://203.0.113.7", "http://172.32.0.1", "http://localhost.example.com", "radio.example.com", "http://100.128.0.1", "http://"]) {
      expect(isLocalBaseUrl(url), url).toBe(false);
    }
  });
});
