import { describe, expect, it, vi } from "vitest";
import { HEARTBEAT_STALE_MS } from "@spectado/shared-types";

vi.mock("@spectado/database", () => ({ prisma: {} }));
vi.mock("../../config/env.js", () => ({ config: { icecast: {} } }));

const { pickActiveOutput, pickActiveOutputMode } = await import("./activeOutputMode.js");

const now = 1_000_000;

describe("pickActiveOutputMode", () => {
  it("follows a fresh heartbeat over the saved mode", () => {
    expect(pickActiveOutputMode({ status: { outputMode: "ICECAST" }, receivedAt: now - 1000 }, "HLS", now)).toBe("ICECAST");
    expect(pickActiveOutputMode({ status: { outputMode: "HLS" }, receivedAt: now }, "ICECAST", now)).toBe("HLS");
  });

  it("falls back to the saved mode without a heartbeat or with a stale one", () => {
    expect(pickActiveOutputMode(null, "ICECAST", now)).toBe("ICECAST");
    const stale = { status: { outputMode: "HLS" as const }, receivedAt: now - HEARTBEAT_STALE_MS - 1 };
    expect(pickActiveOutputMode(stale, "ICECAST", now)).toBe("ICECAST");
  });
});

describe("pickActiveOutput", () => {
  const saved = { outputMode: "ICECAST" as const, codec: "MP3" as const, lowBitrateKbps: 64, highBitrateKbps: 192 };
  const running = { codec: "AAC" as const, lowBitrateKbps: 48, highBitrateKbps: 128, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false };

  it("takes mode, codec and bitrates from a fresh heartbeat that reports them", () => {
    expect(pickActiveOutput({ status: { outputMode: "ICECAST", runningSettings: running }, receivedAt: now }, saved, now)).toEqual({
      outputMode: "ICECAST",
      codec: "AAC",
      lowBitrateKbps: 48,
      highBitrateKbps: 128,
    });
  });

  it("takes only the mode from an encoder that does not report its settings", () => {
    expect(pickActiveOutput({ status: { outputMode: "HLS" }, receivedAt: now }, saved, now)).toEqual({ ...saved, outputMode: "HLS" });
  });

  it("uses the saved settings without a fresh heartbeat", () => {
    const stale = { status: { outputMode: "HLS" as const, runningSettings: running }, receivedAt: now - HEARTBEAT_STALE_MS - 1 };
    expect(pickActiveOutput(stale, saved, now)).toEqual(saved);
    expect(pickActiveOutput(null, saved, now)).toEqual(saved);
  });
});
