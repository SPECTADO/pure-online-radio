import type { StreamSettingsDTO } from "@spectado/shared-types";
import { loadConfig } from "./config.js";
import { logger } from "./util/logger.js";
import type { Logger } from "./util/logger.js";
import { FifoWriter } from "./core/fifoWriter.js";
import { Mixer } from "./core/mixer.js";
import { SilenceSource } from "./sources/silenceSource.js";
import { OutputHost, createOutputPipeline } from "./process/outputHost.js";
import { OutputReloader } from "./process/outputReloader.js";
import { NatsClient } from "./nats/natsClient.js";
import { startCommandRouter } from "./nats/commandRouter.js";
import { StatusPublisher } from "./nats/statusPublisher.js";
import { MonitorStateTracker, monitorMicFromLiveState } from "./nats/monitorState.js";
import { HealthMonitor } from "./health/healthMonitor.js";
import { ApiClient, DEFAULT_STREAM_SETTINGS } from "./api/apiClient.js";
import { QueueController } from "./controllers/queueController.js";
import { JingleController } from "./controllers/jingleController.js";
import { RelayController } from "./controllers/relayController.js";
import { LiveMicController } from "./controllers/liveMicController.js";
import { LiveMicServer } from "./ws/liveMicServer.js";

const BOOT_STREAM_SETTINGS_ATTEMPTS = 5;
const BOOT_STREAM_SETTINGS_RETRY_DELAY_MS = 1000;

/**
 * Stream Settings (output mode/codec/bitrate/segment/low-latency) are read here at boot, not polled. A saved
 * change is applied by "Apply and Restart" in the control panel (`radio.encoder.cmd.output.reload` -> OutputReloader,
 * which re-reads them and swaps the output pipeline) or by the next encoder restart. Retries a few times since the API
 * may not be up yet (same startup race as any other cross-service
 * dependency in this stack), then falls back to the pipeline's original
 * hardcoded defaults so a stream still comes up even if the API never
 * answers.
 */
async function fetchStreamSettingsAtBoot(
  apiClient: ApiClient,
  logger: Logger,
): Promise<{ settings: StreamSettingsDTO; fromApi: boolean }> {
  for (let attempt = 1; attempt <= BOOT_STREAM_SETTINGS_ATTEMPTS; attempt++) {
    const settings = await apiClient.fetchStreamSettings();
    if (settings) return { settings, fromApi: true };
    logger.warn({ attempt, of: BOOT_STREAM_SETTINGS_ATTEMPTS }, "could not fetch stream settings from API at boot; retrying");
    await new Promise((resolve) => setTimeout(resolve, BOOT_STREAM_SETTINGS_RETRY_DELAY_MS));
  }
  logger.error("could not fetch stream settings from API after retries; falling back to defaults");
  return { settings: DEFAULT_STREAM_SETTINGS, fromApi: false };
}

async function main(): Promise<void> {
  const config = loadConfig();
  logger.info({ nodeEnv: config.nodeEnv, hlsOutputDir: config.hlsOutputDir, fifoPath: config.pcmFifoPath }, "starting spectado encoder");

  // --- the one thing that must genuinely work: FIFO -> mixer output -> HLS or Icecast encode ---
  const apiClient = new ApiClient(config, logger);
  const { settings: streamSettings, fromApi } = await fetchStreamSettingsAtBoot(apiClient, logger);
  logger.info({ streamSettings }, "using stream settings");
  // Output errors can happen before NATS is up (the pipeline starts first); they go to the log until the status
  // publisher exists, then out as `status.error` too.
  let unpublishedOutputError: string | null = null;
  let publishOutputError = (message: string): void => {
    // The pipeline reports each distinct reason once, so the latest one is replayed when the publisher exists.
    unpublishedOutputError = message;
    logger.warn({ message }, "output error (not published yet)");
  };
  // Also kept by the OutputHost (built right below) for the heartbeat's `outputError`.
  let noteOutputError: (message: string) => void = () => {};
  const reportOutputError = (message: string): void => {
    noteOutputError(message);
    publishOutputError(message);
  };
  const buildPipeline = (settings: StreamSettingsDTO) => createOutputPipeline(config, settings, logger, reportOutputError);
  const { pipeline, refusal } = buildPipeline(streamSettings);
  if (refusal) logger.error({ refusal }, "refusing the saved output mode");
  // Held by HealthMonitor and shutdown, so the pipeline inside can be swapped ("Apply and Restart", OutputReloader).
  const output = new OutputHost(pipeline, {
    updatedAt: fromApi ? streamSettings.updatedAt : null,
    settings: streamSettings,
    refusal,
  });
  noteOutputError = (message) => output.noteError(message);
  output.start();

  const healthMonitor = new HealthMonitor(output);

  const fifoWriter = new FifoWriter(config.pcmFifoPath, logger);
  fifoWriter.open();

  const mixer = new Mixer(new SilenceSource(), "none", fifoWriter, logger);
  mixer.start();

  // --- control plane: NATS commands in, status out ---
  const natsClient = await NatsClient.connect(config, logger);

  // --- live mic: the websocket server reports socket events to the controller (its session handler);
  // the controller ends sockets through the server and publishes live.state through statusPublisher. ---
  const liveMicServer = new LiveMicServer({ port: config.liveMicWsPort, logger });
  let liveMicController: LiveMicController | null = null;
  const getLiveState = () =>
    liveMicController ? liveMicController.snapshot() : { sessions: [], session: null, musicVolume: mixer.musicVolume };
  const statusPublisher = new StatusPublisher(natsClient, healthMonitor, mixer, logger, config.hlsOutputDir, getLiveState);
  publishOutputError = (message) => statusPublisher.publishError("output", message);
  if (unpublishedOutputError) statusPublisher.publishError("output", unpublishedOutputError);
  if (refusal) statusPublisher.publishError("output", refusal, "critical", false);
  // --- realtime monitor: the resolved mix state for the control panel (status.monitor), re-sent on every
  // heartbeat tick, on every live-mic change and whenever the mixer's mic duck engages or releases ---
  const monitorState = new MonitorStateTracker({
    publish: (state) => statusPublisher.publishMonitor(state),
    readMic: () => monitorMicFromLiveState(getLiveState(), mixer.micDuckEngaged),
    logger,
  });
  mixer.onMicDuckChange = () => monitorState.republish();
  liveMicController = new LiveMicController({
    mixer,
    server: liveMicServer,
    publishState: (snapshot) => {
      statusPublisher.publishLiveState(snapshot);
      monitorState.republish();
    },
    publishLevels: (levels) => statusPublisher.publishLiveLevels(levels),
    logger,
  });
  liveMicServer.setHandler(liveMicController);
  const heartbeatTimer = statusPublisher.startHeartbeatLoop(config.heartbeatIntervalMs, () => monitorState.republish());

  // --- playback queue: real ffmpeg-decoded audio, one queue item after
  // another, falling back to silence when the queue empties ---
  const queueController = new QueueController(mixer, apiClient, statusPublisher, monitorState, logger, {
    micPlayout: liveMicController,
  });
  const jingleController = new JingleController(mixer, statusPublisher, monitorState, logger);
  const relayController = new RelayController(mixer, queueController, statusPublisher, monitorState, logger);

  const outputReloader = new OutputReloader({
    host: output,
    fetchSettings: () => apiClient.fetchStreamSettings(),
    build: buildPipeline,
    reportRefusal: (message) => statusPublisher.publishError("output", message, "critical", false),
    logger: logger.child({ component: "outputReloader" }),
    onSettled: () => statusPublisher.publishHeartbeat(),
  });

  startCommandRouter(natsClient, logger, {
    queueController,
    jingleController,
    relayController,
    liveMicController,
    outputReloader,
  });
  queueController.start();

  await liveMicServer.start();
  // Tell subscribers (the api) the encoder's live-mic state right away -- after an encoder restart that is
  // "no session", which lets the api clear a session it was still mirroring.
  liveMicController.publish();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "shutting down encoder");

    clearInterval(heartbeatTimer);
    await liveMicServer.stop().catch((err: unknown) => logger.warn({ err }, "error stopping live-mic websocket server"));
    liveMicController?.shutdown();
    mixer.stop();
    await output.stop();
    fifoWriter.close();

    try {
      await natsClient.close();
    } catch (err) {
      logger.warn({ err }, "error closing NATS connection during shutdown");
    }

    logger.info("shutdown complete");
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("uncaughtException", (err) => {
    logger.fatal({ err }, "uncaught exception");
    void shutdown("uncaughtException");
  });
  process.on("unhandledRejection", (reason) => {
    logger.error({ reason }, "unhandled promise rejection");
  });
}

main().catch((err: unknown) => {
  logger.fatal({ err }, "fatal error during encoder startup");
  process.exit(1);
});
