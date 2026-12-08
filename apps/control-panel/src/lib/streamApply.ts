import type { StreamOutputMode, StreamPipelineSettings } from "@spectado/shared-types";

const FIELD_LABELS: Record<string, string> = {
  outputMode: "output",
  codec: "codec",
  lowBitrateKbps: "low bitrate",
  highBitrateKbps: "high bitrate",
  segmentSeconds: "segment length",
  segmentCount: "segment count",
  lowLatencyEnabled: "low latency",
  updatedAt: "settings",
};

/** "output, high bitrate" -- the saved fields the encoder does not run yet, for the "not applied" banner. */
export function describeDifferences(differences: readonly string[]): string {
  return differences.map((field) => FIELD_LABELS[field] ?? field).join(", ");
}

export function outputModeLabel(mode: StreamOutputMode, lowLatency = false): string {
  if (mode === "ICECAST") return "Icecast";
  return lowLatency ? "LL-HLS" : "HLS";
}

/** "Icecast, MP3 64/192 kbps" -- what the encoder runs. */
export function describeRunning(running: StreamPipelineSettings): string {
  return `${outputModeLabel(running.outputMode, running.lowLatencyEnabled)}, ${running.codec} ${running.lowBitrateKbps}/${running.highBitrateKbps} kbps`;
}

/** The output switch an apply would make (the listener URL changes), or null when the output stays the same. */
export function applyModeSwitch(
  saved: StreamOutputMode,
  running: StreamPipelineSettings | null,
): { from: StreamOutputMode; to: StreamOutputMode } | null {
  if (!running || running.outputMode === saved) return null;
  return { from: running.outputMode, to: saved };
}
