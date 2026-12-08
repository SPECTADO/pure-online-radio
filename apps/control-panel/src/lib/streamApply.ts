import {
  STREAM_OUTPUT_KEYS,
  STREAM_OUTPUT_LABELS,
  type HlsPipelineSettings,
  type IcecastPipelineSettings,
  type HeartbeatOutputs,
  type StreamApplyStatusDTO,
  type StreamOutputKey,
} from "@spectado/shared-types";

const FIELD_LABELS: Record<string, string> = {
  enabled: "on/off",
  codec: "codec",
  lowBitrateKbps: "low bitrate",
  highBitrateKbps: "high bitrate",
  segmentSeconds: "segment length",
  segmentCount: "segment count",
  lowLatencyEnabled: "low latency",
  updatedAt: "settings",
};

/** "high bitrate, low latency" -- the saved fields of one output the encoder does not run yet. */
export function describeDifferences(differences: readonly string[]): string {
  return differences.map((field) => FIELD_LABELS[field] ?? field).join(", ");
}

/** "HLS: high bitrate; Icecast: on/off" -- every output that differs, for the "not applied" banner. */
export function describeApplyDifferences(apply: StreamApplyStatusDTO): string {
  return STREAM_OUTPUT_KEYS.filter((key) => apply[key].differences.length > 0)
    .map((key) => `${STREAM_OUTPUT_LABELS[key]}: ${describeDifferences(apply[key].differences)}`)
    .join("; ");
}

/** "HLS" or "LL-HLS" -- how the HLS output is called, by its Low-Latency flag. */
export function hlsLabel(lowLatency: boolean): string {
  return lowLatency ? "LL-HLS" : "HLS";
}

/** "LL-HLS, AAC 64/256 kbps" / "Icecast, MP3 64/192 kbps" -- one running output. */
export function describeRunning(output: StreamOutputKey, running: HlsPipelineSettings | IcecastPipelineSettings): string {
  const name = output === "icecast" ? STREAM_OUTPUT_LABELS.icecast : hlsLabel("lowLatencyEnabled" in running && running.lowLatencyEnabled);
  return `${name}, ${running.codec} ${running.lowBitrateKbps}/${running.highBitrateKbps} kbps`;
}

/** Every output the encoder runs, or null when it runs none (or does not say). */
export function describeRunningOutputs(apply: StreamApplyStatusDTO): string | null {
  const parts: string[] = [];
  if (apply.hls.running) parts.push(describeRunning("hls", apply.hls.running));
  if (apply.icecast.running) parts.push(describeRunning("icecast", apply.icecast.running));
  return parts.length > 0 ? parts.join(" and ") : null;
}

/** What "Apply and Restart" does to one output: nothing, switch it on, switch it off, or restart it with new settings. */
export type ApplyAction = "none" | "start" | "stop" | "restart";

/**
 * What an apply would do to each output, from the apply status of GET /settings/stream: a difference named `enabled`
 * is a start (the output does not run yet) or a stop (it runs and is saved off), any other difference a restart.
 * All "none" while the encoder is offline or the api sends no status (the saved settings then apply when it starts).
 */
export function planApply(apply: StreamApplyStatusDTO | undefined): Record<StreamOutputKey, ApplyAction> {
  const plan: Record<StreamOutputKey, ApplyAction> = { hls: "none", icecast: "none" };
  if (!apply || apply.state === "encoderOffline") return plan;
  for (const key of STREAM_OUTPUT_KEYS) {
    const output = apply[key];
    if (output.differences.length === 0) continue;
    plan[key] = output.differences.includes("enabled") ? (output.running ? "stop" : "start") : "restart";
  }
  return plan;
}

const ACTION_VERBS: Record<Exclude<ApplyAction, "none">, string> = {
  start: "will start",
  stop: "will stop",
  restart: "will restart",
};

/** Which outputs the encoder runs now, from the apply status (what "not touched" means for each: on air or off). */
export function runningOutputs(apply: StreamApplyStatusDTO | undefined): Record<StreamOutputKey, boolean> {
  return { hls: !!apply?.hls.running, icecast: !!apply?.icecast.running };
}

/**
 * "HLS will restart. Icecast is not touched: it keeps playing." -- the outputs an apply changes, and what happens to
 * the others: one that runs keeps playing undisturbed, one that is off stays off ("HLS will stop. Icecast stays
 * off." -- never a promise that something keeps playing when nothing does). Empty when nothing changes.
 */
export function describeApplyPlan(
  plan: Record<StreamOutputKey, ApplyAction>,
  running: Record<StreamOutputKey, boolean>,
): string {
  const changed = STREAM_OUTPUT_KEYS.filter((key) => plan[key] !== "none");
  if (changed.length === 0) return "";
  const parts = changed.map((key) => `${STREAM_OUTPUT_LABELS[key]} ${ACTION_VERBS[plan[key] as Exclude<ApplyAction, "none">]}`);
  const sentences = [`${parts.join(" and ")}.`];
  for (const key of STREAM_OUTPUT_KEYS) {
    if (plan[key] !== "none") continue;
    sentences.push(
      running[key] ? `${STREAM_OUTPUT_LABELS[key]} is not touched: it keeps playing.` : `${STREAM_OUTPUT_LABELS[key]} stays off.`,
    );
  }
  return sentences.join(" ");
}

/** True when nothing would be on air: both outputs switched off. */
export function broadcastsNothing(settings: { hls: { enabled: boolean }; icecast: { enabled: boolean } }): boolean {
  return !settings.hls.enabled && !settings.icecast.enabled;
}

/** One output as System Status shows it (from the encoder heartbeat). */
export interface OutputStateView {
  state: "on-air" | "unhealthy" | "failed" | "off";
  label: string;
  /** What the encoder runs ("LL-HLS, AAC 64/256 kbps"); null when it does not run it. */
  running: string | null;
  /** The encoder's reason for a failure or an unhealthy output; null when fine. */
  error: string | null;
}

/**
 * The state of one output from the heartbeat: on air (running and healthy), unhealthy (running, not healthy), failed
 * (not running although it reports an error, e.g. Icecast refused for a missing source password) or off.
 */
export function describeOutputState(key: StreamOutputKey, output: HeartbeatOutputs[StreamOutputKey]): OutputStateView {
  const running = output.running && output.runningSettings ? describeRunning(key, output.runningSettings) : null;
  if (output.running) {
    return output.healthy
      ? { state: "on-air", label: "On air", running, error: output.error }
      : { state: "unhealthy", label: "Unhealthy", running, error: output.error };
  }
  if (output.error) return { state: "failed", label: "Not running", running: null, error: output.error };
  return { state: "off", label: "Off", running: null, error: null };
}
