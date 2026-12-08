import type { OutputReloadAction, OutputReloadResults } from "@spectado/shared-types";

const PAST: Record<OutputReloadAction, string> = {
  unchanged: "unchanged",
  started: "started",
  stopped: "stopped",
  restarted: "restarted",
};

/**
 * The sentence of a successful "Apply and Restart" (v0.7.0). With the encoder's per-output outcome it says what
 * happened to each output, so the operator sees that the other output was not touched; without it (an encoder that
 * predates the per-output ack) it stays the generic 0.6 sentence. With every output off it says so, because that is
 * a valid but silent station.
 */
export function applySuccessMessage(outputs: OutputReloadResults | undefined, anyRunning?: boolean): string {
  if (!outputs) return "The saved stream settings are on air.";
  const parts = `HLS ${PAST[outputs.hls.action]}, Icecast ${PAST[outputs.icecast.action]}`;
  const sentence = `The saved stream settings are on air (${parts}).`;
  return anyRunning === false ? `${sentence} No output is enabled: the station is not broadcasting.` : sentence;
}
