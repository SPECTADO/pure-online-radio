import type { ErrorStatus, StreamSettingsDTO } from "@spectado/shared-types";
import { loadConfig } from "./config.js";
import { logger } from "./util/logger.js";
import type { Logger } from "./util/logger.js";
import { FifoWriter } from "./core/fifoWriter.js";
import { PcmFanOut } from "./core/pcmFanOut.js";
import { Mixer } from "./core/mixer.js";
import { SilenceSource } from "./sources/silenceSource.js";
import { OutputHost, createHlsPipeline, createIcecastPipeline, icecastRefusal } from "./process/outputHost.js";
import { OutputReloader, type OutputBuilders } from "./process/outputReloader.js";
import { hlsPlaylistMtimeMs, removeHlsOutput } from "./process/hlsOutputFiles.js";
import { NatsClient } from "./nats/natsClient.js";
import { startCommandRouter } from "./nats/commandRouter.js";
import { StatusPublisher } from "./nats/statusPublisher.js";
import { MonitorStateTracker, monitorMicFromLiveState } from "./nats/monitorState.js";
import { HealthMonitor, type OutputsState } from "./health/healthMonitor.js";
import { HealthFile } from "./health/healthFile.js";
import { ApiClient, DEFAULT_STREAM_SETTINGS } from "./api/apiClient.js";
import { QueueController } from "./controllers/queueController.js";
import { JingleController } from "./controllers/jingleController.js";
import { RelayController } from "./controllers/relayController.js";
import { LiveMicController } from "./controllers/liveMicController.js";
import { LiveMicServer } from "./ws/liveMicServer.js";

const BOOT_STREAM_SETTINGS_ATTEMPTS = 5;
const BOOT_STREAM_SETTINGS_RETRY_DELAY_MS = 1000;

/**
 * Stream Settings (each output's on/off, codec, bitrates; HLS's segments and low-latency) are read here at boot, not
 * polled. A saved change is applied by "Apply and Restart" in the control panel (`radio.encoder.cmd.output.reload` ->
 * OutputReloader, which re-reads them and starts, stops or restarts the outputs that differ) or by the next encoder
 * restart. Retries a few times since the API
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
  logger.info(
    { nodeEnv: config.nodeEnv, hlsOutputDir: config.hlsOutputDir, fifoPaths: config.pcmFifoPaths },
    "starting spectado encoder",
  );

  // --- the one thing that must genuinely work: mixer -> one FIFO per output -> HLS and/or Icecast encode ---
  const apiClient = new ApiClient(config, logger);
  const { settings: streamSettings, fromApi } = await fetchStreamSettingsAtBoot(apiClient, logger);
  logger.info({ streamSettings }, "using stream settings");

  // Errors can happen before NATS is up (the outputs start first); they go to the log until the status publisher
  // exists, then the latest few are sent out as `status.error`.
  const unpublishedErrors: Parameters<StatusPublisher["publishError"]>[] = [];
  let publishError = (component: string, message: string, severity: ErrorStatus["severity"] = "warning", willRetry = true): void => {
    unpublishedErrors.push([component, message, severity, willRetry]);
    if (unpublishedErrors.length > 5) unpublishedErrors.shift();
    logger.warn({ component, message }, "encoder error (not published yet)");
  };

  // One FIFO per output (created if missing), written only while that output runs (core/pcmFanOut.ts).
  const fifoWriters = {
    hls: new FifoWriter(config.pcmFifoPaths.hls, logger),
    icecast: new FifoWriter(config.pcmFifoPaths.icecast, logger),
  };
  fifoWriters.hls.open();
  fifoWriters.icecast.open();
  const fanOut = new PcmFanOut(fifoWriters);

  // Held by HealthMonitor, the reloader and shutdown; each output can be started, stopped or restarted on its own.
  const output = new OutputHost({
    appliedSettingsUpdatedAt: null,
    hooks: {
      hls: {
        beforeStart: () => fanOut.setActive("hls", true),
        afterStop: () => fanOut.setActive("hls", false),
        // HLS off: no playlist or segment may stay behind to be served.
        afterOff: () => removeHlsOutput(config.hlsOutputDir, logger),
      },
      icecast: {
        beforeStart: () => fanOut.setActive("icecast", true),
        afterStop: () => fanOut.setActive("icecast", false),
      },
    },
  });
  const reportIcecastError = (message: string): void => {
    output.icecast.noteError(message);
    publishError("output", message);
  };
  const build: OutputBuilders = {
    hls: (settings) => createHlsPipeline(config, settings, logger),
    icecast: (settings) => createIcecastPipeline(config, settings, logger, reportIcecastError),
  };

  const healthMonitor = new HealthMonitor(output, () => hlsPlaylistMtimeMs(config.hlsOutputDir));

  const mixer = new Mixer(new SilenceSource(), "none", fanOut, logger);
  mixer.start();

  // Set once the status publisher exists: a heartbeat right after every reload, so the api sees what runs now.
  let publishHeartbeat = (): void => {};
  const outputReloader = new OutputReloader({
    host: output,
    fetchSettings: () => apiClient.fetchStreamSettings(),
    build,
    refusal: (key) => (key === "icecast" ? icecastRefusal(config) : null),
    reportRefusal: (message) => publishError("output", message, "critical", false),
    logger: logger.child({ component: "outputReloader" }),
    onSettled: () => publishHeartbeat(),
  });
  void outputReloader.applyAtBoot(streamSettings, fromApi ? streamSettings.updatedAt : null).catch((err: unknown) => {
    logger.error({ err }, "could not start the outputs");
  });

  // --- container healthcheck: a file rewritten while every running output is on air and no enabled output failed to
  // start (a refused output, or none enabled, is configuration and keeps it healthy) ---
  const healthFile = new HealthFile(config.healthFile, logger);
  let lastOutputsState: OutputsState | null = null;
  const checkHealth = (): void => {
    const state = healthMonitor.outputsState();
    if (state !== lastOutputsState) {
      const outputs = healthMonitor.heartbeatOutputs();
      if (state === "noOutput") logger.warn("no output is enabled: the programme keeps running, nothing is broadcast");
      else if (state === "unhealthy") logger.warn({ outputs }, "an enabled output is not healthy");
      else logger.info({ outputs }, "every running output is healthy");
      lastOutputsState = state;
    }
    if (healthMonitor.isContainerHealthy()) healthFile.touch();
  };
  // First check one interval in: by then the boot start of the outputs is under way.
  const healthTimer = setInterval(checkHealth, config.heartbeatIntervalMs);

  // --- control plane: NATS commands in, status out ---
  const natsClient = await NatsClient.connect(config, logger);

  // --- live mic: the websocket server reports socket events to the controller (its session handler);
  // the controller ends sockets through the server and publishes live.state through statusPublisher. ---
  const liveMicServer = new LiveMicServer({ port: config.liveMicWsPort, logger });
  let liveMicController: LiveMicController | null = null;
  const getLiveState = () =>
    liveMicController ? liveMicController.snapshot() : { sessions: [], session: null, musicVolume: mixer.musicVolume };
  const statusPublisher = new StatusPublisher(natsClient, healthMonitor, mixer, logger, config.hlsOutputDir, getLiveState);
  publishError = (component, message, severity, willRetry) => statusPublisher.publishError(component, message, severity, willRetry);
  for (const args of unpublishedErrors.splice(0)) statusPublisher.publishError(...args);
  publishHeartbeat = () => statusPublisher.publishHeartbeat();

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
    clearInterval(healthTimer);
    await liveMicServer.stop().catch((err: unknown) => logger.warn({ err }, "error stopping live-mic websocket server"));
    liveMicController?.shutdown();
    mixer.stop();
    outputReloader.stop();
    await output.stop();
    fifoWriters.hls.close();
    fifoWriters.icecast.close();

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
