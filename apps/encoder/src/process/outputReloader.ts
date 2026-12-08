import {
  STREAM_OUTPUT_KEYS,
  STREAM_OUTPUT_LABELS,
  outputPipelineDifferences,
  type HlsPipelineSettings,
  type IcecastPipelineSettings,
  type OutputReloadResult,
  type OutputReloadResults,
  type StreamOutputKey,
  type StreamSettingsDTO,
} from "@spectado/shared-types";
import type { Logger } from "../util/logger.js";
import type { BuiltOutput, OutputHost, OutputSlot } from "./outputHost.js";

/** How long a reload waits for a started output to report healthy before it answers "not healthy". */
export const RELOAD_HEALTH_TIMEOUT_MS = 10_000;
/**
 * A started output must stay healthy this long before the reload answers "applied". An HLS pipeline counts as
 * healthy from the moment its ffmpeg is spawned, so without this an ffmpeg that dies right away (and is respawned
 * with backoff, dying again) would be acked as on air.
 */
export const RELOAD_HEALTH_STABLE_MS = 1_500;
const HEALTH_POLL_MS = 250;
/**
 * An enabled output that is off because its start() threw (and had no previous pipeline to fall back to, e.g. at
 * boot) is started again after this delay, doubling up to START_RETRY_MAX_MS while it keeps failing.
 */
export const START_RETRY_INITIAL_MS = 5_000;
export const START_RETRY_MAX_MS = 60_000;

/**
 * Per output: the pipeline for its saved settings, or null when it cannot run (Icecast without its source password;
 * the reason is `refusal(key)`). Must not start anything.
 */
export interface OutputBuilders {
  hls: (settings: HlsPipelineSettings) => BuiltOutput<"hls"> | null;
  icecast: (settings: IcecastPipelineSettings) => BuiltOutput<"icecast"> | null;
}

export interface OutputReloaderDeps {
  host: OutputHost;
  /** GET /internal/stream-settings; null when the api could not be read. */
  fetchSettings: () => Promise<StreamSettingsDTO | null>;
  build: OutputBuilders;
  /** Why this output cannot run on this encoder (Icecast without ICECAST_SOURCE_PASSWORD); null when it can. */
  refusal: (key: StreamOutputKey) => string | null;
  /** Publishes a `status.error` for the output (the refusal of the Icecast output). */
  reportRefusal: (message: string) => void;
  logger: Logger;
  /**
   * Called when a reload has finished, either way, before its ack goes out: the encoder publishes a heartbeat
   * there, so the api knows what runs now by the time the ack (and the panel's refetch) reaches it.
   */
  onSettled?: () => void;
  healthTimeoutMs?: number;
  healthStableMs?: number;
  healthPollMs?: number;
  startRetryInitialMs?: number;
  startRetryMaxMs?: number;
}

/**
 * Brings both outputs to these saved settings, each on its own and at the same time: an output whose saved settings
 * match what it runs is left alone (`unchanged`, no listener drop); one that is saved off is stopped; one that is
 * saved on and not running is started; one whose settings differ is restarted. Every output that is saved on --
 * left alone, started or restarted -- must then be (stably) healthy. Never rejects: each output's outcome, failure included, is in the result.
 *
 * Used by the reload (`radio.encoder.cmd.output.reload`) and at boot.
 */
export async function bringOutputsTo(
  settings: StreamSettingsDTO,
  deps: Omit<OutputReloaderDeps, "fetchSettings" | "onSettled">,
  /** Recorded as the applied settings' `updatedAt`; null = the built-in defaults (the api was unreachable at boot). */
  updatedAt: string | null = settings.updatedAt,
): Promise<OutputReloadResults> {
  const [hls, icecast] = await Promise.all(STREAM_OUTPUT_KEYS.map((key) => bringOutputTo(key, settings, deps)));
  deps.host.markApplied(updatedAt);
  return { hls: hls!, icecast: icecast! };
}

async function bringOutputTo<K extends StreamOutputKey>(
  key: K,
  settings: StreamSettingsDTO,
  deps: Omit<OutputReloaderDeps, "fetchSettings" | "onSettled">,
): Promise<OutputReloadResult> {
  const { host, logger } = deps;
  const label = STREAM_OUTPUT_LABELS[key];
  const slot = host.slot(key);
  const saved = settings[key];
  const wasRunning = slot.running;

  const refusal = saved.enabled ? deps.refusal(key) : null;
  if (refusal) {
    // The configuration does not change at runtime, so a refused output is not running; stopped just in case.
    if (wasRunning) await slot.apply(null).catch(() => {});
    slot.setRefusal(refusal);
    logger.error({ output: key, refusal }, "refusing the saved output");
    deps.reportRefusal(refusal);
    return { action: wasRunning ? "stopped" : "unchanged", ok: false, error: refusal };
  }

  const differences = outputPipelineDifferences(key, saved, slot.runningSettings);
  if (differences.length === 0) {
    slot.setRefusal(null);
    if (!saved.enabled) {
      // Off and saved off: make sure nothing is left of it (at boot: stale HLS files from a previous run).
      await slot.apply(null).catch(() => {});
      return { action: "unchanged", ok: true, error: null };
    }
    logger.info({ output: key, settings: slot.runningSettings }, "output reload: already running these settings");
    // Not restarted, but "applied" still means on air (as in 0.6): an output that runs the saved settings and is
    // failing (the Icecast push cannot connect) is reported as such, not as applied.
    if (await waitUntilHealthy(slot, deps)) return { action: "unchanged", ok: true, error: null };
    return { action: "unchanged", ok: false, error: `the ${label} output is ${notHealthyReason(key, slot, deps)}` };
  }

  if (!saved.enabled) {
    logger.info({ output: key }, "output reload: stopping the output");
    try {
      await slot.apply(null);
      return { action: "stopped", ok: true, error: null };
    } catch (err) {
      return { action: "stopped", ok: false, error: errorMessage(err) };
    }
  }

  const action = wasRunning ? "restarted" : "started";
  const next = (deps.build[key] as (settings: StreamSettingsDTO[K]) => BuiltOutput<K> | null)(saved);
  if (!next) {
    // build() and refusal() disagree; treated as a refusal.
    const message = `${label} output could not be built`;
    slot.setRefusal(message);
    return { action: "unchanged", ok: false, error: message };
  }
  logger.info({ output: key, from: slot.runningSettings, to: next.settings, differences }, `output reload: ${action === "started" ? "starting" : "restarting"} the output`);
  try {
    await slot.apply(next);
  } catch (err) {
    const what = wasRunning ? "it runs its previous settings again" : "it is not running";
    return { action, ok: false, error: `the ${label} output could not be started (${errorMessage(err)}); ${what}` };
  }

  if (await waitUntilHealthy(slot, deps)) {
    logger.info({ output: key }, "output reload: the output is healthy");
    return { action, ok: true, error: null };
  }
  return { action, ok: false, error: `the new ${label} output is ${notHealthyReason(key, slot, deps)}` };
}

/** "not healthy after N s (why); it keeps retrying" for an output that did not become healthy in time. */
function notHealthyReason(key: StreamOutputKey, slot: OutputSlot<StreamOutputKey>, opts: { healthTimeoutMs?: number }): string {
  const seconds = Math.round((opts.healthTimeoutMs ?? RELOAD_HEALTH_TIMEOUT_MS) / 1000);
  const reason = slot.error ?? (key === "icecast" ? "no progress from the Icecast push" : "the encoder is not running");
  return `not healthy after ${seconds} s (${reason}); it keeps retrying`;
}

/**
 * True once the output has been healthy for `healthStableMs` without a gap. The timeout bounds how long it may
 * take to BECOME healthy: a streak that is still running at the deadline is allowed to finish.
 */
async function waitUntilHealthy(
  slot: OutputSlot<StreamOutputKey>,
  opts: { healthTimeoutMs?: number; healthStableMs?: number; healthPollMs?: number },
): Promise<boolean> {
  const timeoutMs = opts.healthTimeoutMs ?? RELOAD_HEALTH_TIMEOUT_MS;
  const stableMs = opts.healthStableMs ?? RELOAD_HEALTH_STABLE_MS;
  const pollMs = opts.healthPollMs ?? HEALTH_POLL_MS;
  const deadline = Date.now() + timeoutMs;
  let healthySince: number | null = null;
  for (;;) {
    const now = Date.now();
    if (slot.isHealthy()) {
      healthySince ??= now;
      if (now - healthySince >= stableMs) return true;
    } else {
      healthySince = null;
      if (now >= deadline) return false;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The ack's `error` for a reload: each failed output's reason, or null when every output reached its saved state. */
export function reloadFailureMessage(results: OutputReloadResults): string | null {
  const failed = STREAM_OUTPUT_KEYS.filter((key) => !results[key].ok).map(
    (key) => `${STREAM_OUTPUT_LABELS[key]}: ${results[key].error ?? "failed"}`,
  );
  return failed.length ? failed.join("; ") : null;
}

/**
 * "Apply and Restart" (`radio.encoder.cmd.output.reload`; per output since v0.7.0): re-reads the saved stream
 * settings and brings each output to them (bringOutputsTo). Only the outputs that differ are started, stopped or
 * restarted; the other output keeps its ffmpeg and its listeners, and the mixer, queue, live mic and relay keep
 * running. A restarted output's listeners drop for a few seconds while its FIFO has no reader.
 *
 * Resolves with each output's outcome (the ack's `outputs`); an output that failed has ok:false and its reason:
 *  - the Icecast output is refused (no ICECAST_SOURCE_PASSWORD): it does not run, the refusal stays in the
 *    heartbeat's `outputs.icecast.error`;
 *  - a new pipeline's start() throws: the slot restarts its previous pipeline (old settings), or stays off -- then
 *    with the error recorded on the output (heartbeat `error`) and a retry of that output alone, with the same
 *    settings, after START_RETRY_INITIAL_MS (doubling up to START_RETRY_MAX_MS) until it starts or the next reload;
 *  - an enabled output (also one left unchanged) is not (stably) healthy within RELOAD_HEALTH_TIMEOUT_MS: it stays in place and keeps
 *    retrying with the supervisor's backoff (not rolled back -- the saved settings are what runs, just not healthy
 *    yet).
 * Rejects only when the settings cannot be read: then nothing changes.
 * Reloads are serialized: a second one waits for the first.
 */
export class OutputReloader {
  private chain: Promise<unknown> = Promise.resolve();
  private startRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private startRetryDelayMs: number;
  /** Bumped by every boot/reload: a start retry scheduled before it is void. */
  private generation = 0;

  constructor(private readonly deps: OutputReloaderDeps) {
    this.startRetryDelayMs = deps.startRetryInitialMs ?? START_RETRY_INITIAL_MS;
  }

  reload(): Promise<OutputReloadResults> {
    return this.enqueue(async (use) => {
      const settings = await this.deps.fetchSettings();
      if (!settings) {
        throw new Error("could not read the saved stream settings from the api; the outputs were not changed");
      }
      use(settings);
      return bringOutputsTo(settings, this.deps);
    });
  }

  /**
   * Boot: brings the outputs to the settings read at startup (`updatedAt` null = the built-in defaults), in the same
   * queue as the reloads, so an "Apply and Restart" that arrives meanwhile waits for it.
   */
  applyAtBoot(settings: StreamSettingsDTO, updatedAt: string | null): Promise<OutputReloadResults> {
    return this.enqueue((use) => {
      use(settings);
      return bringOutputsTo(settings, this.deps, updatedAt);
    });
  }

  /** Stops retrying failed starts (shutdown). */
  stop(): void {
    this.clearStartRetry();
  }

  private enqueue(
    work: (use: (settings: StreamSettingsDTO) => void) => Promise<OutputReloadResults>,
  ): Promise<OutputReloadResults> {
    // A boot or reload supersedes a pending start retry and restarts its backoff.
    this.clearStartRetry();
    this.startRetryDelayMs = this.deps.startRetryInitialMs ?? START_RETRY_INITIAL_MS;
    const generation = ++this.generation;
    let applied: StreamSettingsDTO | null = null;
    const run = this.chain
      .then(() =>
        work((settings) => {
          applied = settings;
        }),
      )
      .then((results) => {
        this.deps.logger.info({ results }, "outputs brought to the saved settings");
        return results;
      })
      .finally(() => {
        if (generation === this.generation) this.scheduleStartRetry(applied);
        try {
          this.deps.onSettled?.();
        } catch (err) {
          this.deps.logger.warn({ err }, "output reload: onSettled failed");
        }
      });
    this.chain = run.catch(() => {});
    return run;
  }

  /** The enabled outputs of `settings` that are off because their start threw. */
  private failedStarts(settings: StreamSettingsDTO): StreamOutputKey[] {
    return STREAM_OUTPUT_KEYS.filter((key) => settings[key].enabled && this.deps.host.slot(key).startFailure !== null);
  }

  /**
   * After a boot, reload or retry that left an enabled output off because its start threw: start it again later, with
   * the same (applied) settings -- not re-read ones, which may hold a change that was saved but not applied.
   */
  private scheduleStartRetry(settings: StreamSettingsDTO | null): void {
    this.clearStartRetry();
    if (!settings || this.failedStarts(settings).length === 0) return;
    const generation = this.generation;
    const delayMs = this.startRetryDelayMs;
    this.startRetryDelayMs = Math.min(delayMs * 2, this.deps.startRetryMaxMs ?? START_RETRY_MAX_MS);
    this.deps.logger.warn({ outputs: this.failedStarts(settings), retryInMs: delayMs }, "an enabled output could not be started; retrying");
    this.startRetryTimer = setTimeout(() => {
      this.startRetryTimer = null;
      if (generation === this.generation) this.retryFailedStarts(settings, generation);
    }, delayMs);
    this.startRetryTimer.unref?.();
  }

  private retryFailedStarts(settings: StreamSettingsDTO, generation: number): void {
    const run = this.chain
      .then(async () => {
        // A boot or reload queued meanwhile has run first and decides the outputs; this retry is void.
        if (generation !== this.generation) return;
        // Only the outputs still off from a failed start; the other output is not touched (no health wait, no
        // second refusal report).
        const keys = this.failedStarts(settings);
        const results = await Promise.all(keys.map(async (key) => [key, await bringOutputTo(key, settings, this.deps)] as const));
        this.deps.logger.info({ results: Object.fromEntries(results) }, "output start retried");
      })
      .catch((err: unknown) => this.deps.logger.warn({ err }, "output start retry failed"))
      .finally(() => {
        try {
          this.deps.onSettled?.();
        } catch (err) {
          this.deps.logger.warn({ err }, "output reload: onSettled failed");
        }
        // A boot or reload enqueued meanwhile owns the next retry.
        if (generation === this.generation) this.scheduleStartRetry(settings);
      });
    this.chain = run;
  }

  private clearStartRetry(): void {
    if (this.startRetryTimer) clearTimeout(this.startRetryTimer);
    this.startRetryTimer = null;
  }
}
