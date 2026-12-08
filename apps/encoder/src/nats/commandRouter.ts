import {
  NATS_SUBJECTS,
  NATS_WILDCARDS,
  AdvanceCommandSchema,
  SetModeCommandSchema,
  JinglePlayCommandSchema,
  JingleStopCommandSchema,
  LiveStartCommandSchema,
  LiveStopCommandSchema,
  LiveMusicVolumeCommandSchema,
  RelayStartCommandSchema,
  RelayStopCommandSchema,
  RelayCancelCommandSchema,
  OutputReloadCommandSchema,
  CommandAckStatusSchema,
  type CommandAckStatus,
  type OutputReloadResults,
} from "@spectado/shared-types";
import type { z } from "zod";
import type { NatsClient } from "./natsClient.js";
import type { QueueController } from "../controllers/queueController.js";
import type { JingleController } from "../controllers/jingleController.js";
import type { RelayController } from "../controllers/relayController.js";
import type { LiveMicController } from "../controllers/liveMicController.js";
import { reloadFailureMessage, type OutputReloader } from "../process/outputReloader.js";
import type { Logger } from "../util/logger.js";

interface CommandEntry {
  name: string;
  schema: z.ZodTypeAny;
}

/**
 * Maps every concrete `radio.encoder.cmd.*` subject to its zod schema from
 * @spectado/shared-types, so the router can validate on the way in without
 * redefining any schema itself.
 */
const COMMAND_SCHEMAS: Record<string, CommandEntry> = {
  [NATS_SUBJECTS.cmd.advance]: { name: "advance", schema: AdvanceCommandSchema },
  [NATS_SUBJECTS.cmd.setMode]: { name: "setMode", schema: SetModeCommandSchema },
  [NATS_SUBJECTS.cmd.jinglePlay]: { name: "jingle.play", schema: JinglePlayCommandSchema },
  [NATS_SUBJECTS.cmd.jingleStop]: { name: "jingle.stop", schema: JingleStopCommandSchema },
  [NATS_SUBJECTS.cmd.liveStart]: { name: "live.start", schema: LiveStartCommandSchema },
  [NATS_SUBJECTS.cmd.liveStop]: { name: "live.stop", schema: LiveStopCommandSchema },
  [NATS_SUBJECTS.cmd.liveMusicVolume]: { name: "live.musicVolume", schema: LiveMusicVolumeCommandSchema },
  [NATS_SUBJECTS.cmd.relayStart]: { name: "relay.start", schema: RelayStartCommandSchema },
  [NATS_SUBJECTS.cmd.relayStop]: { name: "relay.stop", schema: RelayStopCommandSchema },
  [NATS_SUBJECTS.cmd.relayCancel]: { name: "relay.cancel", schema: RelayCancelCommandSchema },
  [NATS_SUBJECTS.cmd.outputReload]: { name: "output.reload", schema: OutputReloadCommandSchema },
};

export interface CommandControllers {
  queueController: QueueController;
  jingleController: JingleController;
  relayController: RelayController;
  liveMicController: LiveMicController;
  /**
   * "Apply and Restart": starts, stops or restarts the outputs that differ from the saved settings and resolves with
   * each output's outcome (the ack's `outputs`); rejects only when the settings could not be read.
   */
  outputReloader: Pick<OutputReloader, "reload">;
}

/** Payload keys whose values must never reach a log line (the live mic session token). */
const REDACTED_KEYS = new Set(["token"]);

/** Shallow copy of a command payload with secret fields replaced, for logging. */
export function redactCommandPayload(data: unknown): unknown {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return data;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) copy[key] = REDACTED_KEYS.has(key) ? "[redacted]" : value;
  return copy;
}

/**
 * Subscribes to every `radio.encoder.cmd.*` subject (via NATS_WILDCARDS.cmd), validates each payload against its
 * schema, dispatches it to the owning controller, and publishes the CommandAck only after the handler has
 * finished: ok:true when it returned, ok:false with the error message when it threw (e.g. live.start while
 * another mic session is active). A payload that fails validation is acked ok:false straight away.
 * Payloads are logged with secrets redacted (see `redactCommandPayload`).
 */
export function startCommandRouter(natsClient: NatsClient, logger: Logger, controllers: CommandControllers): void {
  natsClient.subscribe(NATS_WILDCARDS.cmd, (subject, data) => {
    void handleCommand(natsClient, logger, controllers, subject, data);
  });

  logger.info({ subject: NATS_WILDCARDS.cmd }, "command router subscribed");
}

/** Validates, dispatches and acks one command. Never rejects. Exported for tests. */
export async function handleCommand(
  natsClient: Pick<NatsClient, "publish">,
  logger: Logger,
  controllers: CommandControllers,
  subject: string,
  data: unknown,
): Promise<void> {
  const entry = COMMAND_SCHEMAS[subject];
  if (!entry) {
    logger.warn({ subject }, "received command on unrecognized subject");
    return;
  }

  const parsed = entry.schema.safeParse(data);
  if (!parsed.success) {
    logger.error({ subject, command: entry.name, issues: parsed.error.issues }, "command payload failed schema validation");
    const commandId = extractCommandId(data);
    if (commandId) publishAck(natsClient, logger, { commandId, ok: false, error: parsed.error.message });
    return;
  }

  const commandId = extractCommandId(parsed.data) ?? "unknown";
  logger.info({ subject, command: entry.name, commandId, payload: redactCommandPayload(parsed.data) }, `received cmd ${entry.name}`);

  let error: string | null = null;
  let outputs: OutputReloadResults | undefined;
  try {
    const result = await dispatch(subject, parsed.data, controllers);
    if (result) {
      // output.reload: ok only when every output reached its saved state; the ack carries each output's outcome.
      outputs = result;
      error = reloadFailureMessage(result);
      if (error) logger.error({ subject, command: entry.name, commandId, outputs }, "output reload did not fully apply");
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    logger.error({ err, subject, command: entry.name, commandId }, "command handler threw");
  }

  try {
    publishAck(natsClient, logger, { commandId, ok: error === null, error, ...(outputs ? { outputs } : {}) });
  } catch (err) {
    logger.error({ err, subject, commandId }, "failed to publish command ack");
  }
}

/** Runs one command. Resolves with the per-output outcome for `output.reload`, with nothing for every other command. */
async function dispatch(subject: string, data: unknown, controllers: CommandControllers): Promise<OutputReloadResults | void> {
  switch (subject) {
    case NATS_SUBJECTS.cmd.advance:
      await controllers.queueController.handleAdvance(data as z.infer<typeof AdvanceCommandSchema>);
      return;
    case NATS_SUBJECTS.cmd.setMode:
      await controllers.queueController.handleSetMode(data as z.infer<typeof SetModeCommandSchema>);
      return;
    case NATS_SUBJECTS.cmd.jinglePlay:
      await controllers.jingleController.handleJinglePlay(data as z.infer<typeof JinglePlayCommandSchema>);
      return;
    case NATS_SUBJECTS.cmd.jingleStop:
      await controllers.jingleController.handleJingleStop(data as z.infer<typeof JingleStopCommandSchema>);
      return;
    case NATS_SUBJECTS.cmd.relayStart:
      await controllers.relayController.handleRelayStart(data as z.infer<typeof RelayStartCommandSchema>);
      return;
    case NATS_SUBJECTS.cmd.relayStop:
      await controllers.relayController.handleRelayStop(data as z.infer<typeof RelayStopCommandSchema>);
      return;
    case NATS_SUBJECTS.cmd.relayCancel:
      await controllers.relayController.handleRelayCancel(data as z.infer<typeof RelayCancelCommandSchema>);
      return;
    case NATS_SUBJECTS.cmd.liveStart:
      await controllers.liveMicController.handleLiveStart(data as z.infer<typeof LiveStartCommandSchema>);
      return;
    case NATS_SUBJECTS.cmd.liveStop:
      await controllers.liveMicController.handleLiveStop(data as z.infer<typeof LiveStopCommandSchema>);
      return;
    case NATS_SUBJECTS.cmd.liveMusicVolume:
      controllers.liveMicController.handleSetMusicVolume(data as z.infer<typeof LiveMusicVolumeCommandSchema>);
      return;
    case NATS_SUBJECTS.cmd.outputReload:
      return controllers.outputReloader.reload();
    default:
      return;
  }
}

function extractCommandId(data: unknown): string | null {
  if (typeof data === "object" && data !== null && "commandId" in data) {
    const value = (data as { commandId: unknown }).commandId;
    if (typeof value === "string") return value;
  }
  return null;
}

function publishAck(natsClient: Pick<NatsClient, "publish">, logger: Logger, ack: CommandAckStatus): void {
  const validated = CommandAckStatusSchema.parse(ack);
  natsClient.publish(NATS_SUBJECTS.encoderStatus.commandAck, validated);
  logger.debug({ ack: validated }, "published command ack");
}
