import { describe, expect, it } from "vitest";
import { realtimeSocketUrl } from "./natsClient";

describe("realtimeSocketUrl", () => {
  it("uses the address the panel was opened on, not the api's PUBLIC_BASE_URL", () => {
    expect(realtimeSocketUrl("wss://radio.example.com/realtime/", { protocol: "http:", host: "192.168.1.10:8000" })).toBe(
      "ws://192.168.1.10:8000/realtime/",
    );
    expect(realtimeSocketUrl("ws://localhost/realtime/", { protocol: "https:", host: "radio.example.com" })).toBe(
      "wss://radio.example.com/realtime/",
    );
  });
  it("falls back to /realtime/ for a URL it cannot read", () => {
    expect(realtimeSocketUrl("nonsense", { protocol: "http:", host: "localhost:5173" })).toBe("ws://localhost:5173/realtime/");
  });
});
