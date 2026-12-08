import { describe, expect, it, vi } from "vitest";
import { HEARTBEAT_STALE_MS } from "@spectado/shared-types";

vi.mock("@spectado/database", () => ({ prisma: {} }));
vi.mock("../../config/env.js", () => ({ config: { icecast: {} } }));

const { pickActiveOutputs } = await import("./activeOutputs.js");

const now = 1_000_000;
const hlsPipeline = { codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false } as const;
const icecastPipeline = { codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 192 } as const;
const saved = {
  hls: { enabled: true, ...hlsPipeline },
  icecast: { enabled: false, ...icecastPipeline },
};
const off = { running: false, healthy: false, runningSettings: null, error: null };

function hb(outputs: Record<string, unknown>, receivedAt = now - 1000) {
  return { status: { outputs: { hls: off, icecast: off, ...outputs } }, receivedAt } as never;
}

describe("pickActiveOutputs", () => {
  it("follows a fresh heartbeat over the saved settings, with the settings each output runs", () => {
    const running = { ...icecastPipeline, codec: "AAC" as const, highBitrateKbps: 128 };
    expect(
      pickActiveOutputs(hb({ icecast: { running: true, healthy: true, runningSettings: running, error: null } }), saved, now),
    ).toEqual({ hls: null, icecast: running });
  });

  it("has both outputs when both run, and none when none runs", () => {
    const both = hb({
      hls: { running: true, healthy: true, runningSettings: hlsPipeline, error: null },
      icecast: { running: true, healthy: false, runningSettings: icecastPipeline, error: "x" },
    });
    expect(pickActiveOutputs(both, saved, now)).toEqual({ hls: hlsPipeline, icecast: icecastPipeline });
    expect(pickActiveOutputs(hb({}), saved, now)).toEqual({ hls: null, icecast: null });
  });

  it("uses the saved settings for a running output that does not report them (a 0.5 encoder)", () => {
    expect(pickActiveOutputs(hb({ hls: { running: true, healthy: true, runningSettings: null, error: null } }), saved, now)).toEqual({
      hls: hlsPipeline,
      icecast: null,
    });
  });

  it("uses the saved enabled outputs without a fresh heartbeat", () => {
    const stale = hb({}, now - HEARTBEAT_STALE_MS - 1);
    expect(pickActiveOutputs(stale, saved, now)).toEqual({ hls: hlsPipeline, icecast: null });
    const icecastOnly = { hls: { ...saved.hls, enabled: false }, icecast: { ...saved.icecast, enabled: true } };
    expect(pickActiveOutputs(null, icecastOnly, now)).toEqual({ hls: null, icecast: icecastPipeline });
  });
});
