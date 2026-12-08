import { describe, expect, it } from "vitest";
import type { StreamOutputKey, StreamPipelineSettingsByOutput } from "@spectado/shared-types";
import { HLS_PLAYLIST_STALE_MS, HealthMonitor, type OutputSlotHealth, type OutputsHealth } from "./healthMonitor.js";

const HLS = { codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false } as const;
const ICECAST = { codec: "MP3", lowBitrateKbps: 96, highBitrateKbps: 192 } as const;

function slot<K extends StreamOutputKey>(
  settings: StreamPipelineSettingsByOutput[K],
  state: Partial<{
    running: boolean;
    healthy: boolean;
    startedAt: number;
    refusedBecause: string | null;
    startFailure: string | null;
    error: string | null;
  }> = {},
): OutputSlotHealth<K> {
  const running = state.running ?? false;
  return {
    running,
    runningSettings: running ? settings : null,
    startedAt: running ? (state.startedAt ?? 0) : null,
    refusedBecause: state.refusedBecause ?? null,
    startFailure: running ? null : (state.startFailure ?? null),
    error: state.error ?? null,
    isHealthy: () => running && (state.healthy ?? true),
  };
}

const NOW = 1_000_000_000;

function monitor(outputs: Omit<OutputsHealth, "appliedSettingsUpdatedAt">, playlistMtime: number | null = NOW - 1_000) {
  return new HealthMonitor({ appliedSettingsUpdatedAt: null, ...outputs }, () => playlistMtime, () => NOW);
}

describe("HealthMonitor", () => {
  it("no output enabled is its own state, and a healthy container", () => {
    const m = monitor({ hls: slot<"hls">(HLS), icecast: slot<"icecast">(ICECAST) }, null);
    expect(m.outputsState()).toBe("noOutput");
    expect(m.runningOutputsHealthy()).toBe(true);
    expect(m.isContainerHealthy()).toBe(true);
    expect(m.heartbeatOutputs()).toEqual({
      hls: { running: false, healthy: false, runningSettings: null, error: null },
      icecast: { running: false, healthy: false, runningSettings: null, error: null },
    });
  });

  it("is healthy with HLS only, Icecast only, or both, while each runs healthily", () => {
    const hls = slot<"hls">(HLS, { running: true });
    const ice = slot<"icecast">(ICECAST, { running: true });
    for (const outputs of [
      { hls, icecast: slot<"icecast">(ICECAST) },
      { hls: slot<"hls">(HLS), icecast: ice },
      { hls, icecast: ice },
    ]) {
      const m = monitor(outputs);
      expect(m.outputsState()).toBe("healthy");
      expect(m.isContainerHealthy()).toBe(true);
    }
  });

  it("reports each output in the heartbeat with its settings, health and error", () => {
    const m = monitor({
      hls: slot<"hls">(HLS, { running: true }),
      icecast: slot<"icecast">(ICECAST, { running: true, healthy: false, error: "Icecast push failed, retrying: 401" }),
    });
    expect(m.heartbeatOutputs()).toEqual({
      hls: { running: true, healthy: true, runningSettings: HLS, error: null },
      icecast: { running: true, healthy: false, runningSettings: ICECAST, error: "Icecast push failed, retrying: 401" },
    });
    expect(m.runningOutputsHealthy()).toBe(false);
    expect(m.outputsState()).toBe("unhealthy");
    expect(m.isContainerHealthy()).toBe(false);
    expect(m.isHlsRunning()).toBe(true);
  });

  it("a refused output is configuration, not a fault: the container stays healthy on the other output", () => {
    const refused = slot<"icecast">(ICECAST, { refusedBecause: "no source password", error: "no source password" });
    const m = monitor({ hls: slot<"hls">(HLS, { running: true }), icecast: refused });
    expect(m.outputsState()).toBe("healthy");
    expect(m.isContainerHealthy()).toBe(true);
    expect(m.runningOutputsHealthy()).toBe(true);
    // The refusal is still reported, in the heartbeat.
    expect(m.heartbeatOutputs().icecast).toEqual({ running: false, healthy: false, runningSettings: null, error: "no source password" });
    // Refused and nothing else enabled: nothing runs, as with no output enabled.
    const alone = monitor({ hls: slot<"hls">(HLS), icecast: refused }, null);
    expect(alone.outputsState()).toBe("noOutput");
    expect(alone.isContainerHealthy()).toBe(true);
  });

  it("an enabled output whose start failed makes it unhealthy, even with the other one fine", () => {
    const failed = slot<"icecast">(ICECAST, { startFailure: "spawn exploded", error: "could not be started (spawn exploded)" });
    for (const hls of [slot<"hls">(HLS, { running: true }), slot<"hls">(HLS)]) {
      const m = monitor({ hls, icecast: failed });
      expect(m.outputsState()).toBe("unhealthy");
      expect(m.isContainerHealthy()).toBe(false);
    }
  });

  it("flags a running HLS output whose playlist stopped being written, after the start grace period", () => {
    const hls = slot<"hls">(HLS, { running: true, startedAt: NOW - HLS_PLAYLIST_STALE_MS - 1 });
    const ice = slot<"icecast">(ICECAST);
    expect(monitor({ hls, icecast: ice }, NOW - 5_000).isContainerHealthy()).toBe(true);
    expect(monitor({ hls, icecast: ice }, NOW - HLS_PLAYLIST_STALE_MS - 1).isContainerHealthy()).toBe(false);
    expect(monitor({ hls, icecast: ice }, null).isContainerHealthy()).toBe(false);
    // Just started: no playlist yet is fine.
    const fresh = slot<"hls">(HLS, { running: true, startedAt: NOW - 2_000 });
    expect(monitor({ hls: fresh, icecast: ice }, null).isContainerHealthy()).toBe(true);
  });
});
