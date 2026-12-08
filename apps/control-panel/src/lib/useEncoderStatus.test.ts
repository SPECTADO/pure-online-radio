import { describe, expect, it, vi } from "vitest";
import { HeartbeatStatusSchema } from "@spectado/shared-types";

vi.mock("./natsClient", () => ({ useConnectionStatus: () => "connected", useNatsSubject: () => {} }));
const { noOutputRunning } = await import("./useEncoderStatus");

const off = { running: false, healthy: false, runningSettings: null, error: null };
const hlsOn = { running: true, healthy: true, runningSettings: null, error: null };
const base = {
  ts: "2026-12-08T12:00:00.000Z",
  uptimeSec: 10,
  activeSlots: { primary: "track", jingle: false, mic: false, micSessions: 0 },
  mixerUnderruns: 0,
  hlsWriterHealthy: true,
  currentSegment: null,
  live: { sessions: [], musicVolume: 1 },
};
const parse = (extra: object) => HeartbeatStatusSchema.parse({ ...base, ...extra });

describe("noOutputRunning", () => {
  it("is true only when neither output runs", () => {
    expect(noOutputRunning(parse({ outputs: { hls: off, icecast: off } }))).toBe(true);
    expect(noOutputRunning(parse({ outputs: { hls: hlsOn, icecast: off } }))).toBe(false);
    expect(noOutputRunning(parse({ outputs: { hls: off, icecast: hlsOn } }))).toBe(false);
  });

  it("reads a 0.6 heartbeat (one output, no outputs field) as that output running", () => {
    expect(noOutputRunning(parse({ outputMode: "ICECAST", runningSettings: null, outputError: null }))).toBe(false);
  });
});
