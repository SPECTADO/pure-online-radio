import { createServer } from "node:http";
import { prisma } from "@spectado/database";
import { createApp } from "./app.js";
import { config } from "./config/env.js";
import { logger } from "./logger.js";
import { connectNats, disconnectNats } from "./nats/client.js";
import { startEncoderStatusSubscriber } from "./nats/subscriber.js";
import { startSongMetadataBackfill } from "./modules/library/songMetadataBackfill.js";
import { startListenerCollector, stopListenerCollector } from "./modules/listeners/listenerService.js";
import { startLiveMicRevocationGuard } from "./modules/users/liveMicRevocation.js";
import { redis } from "./redis/client.js";
import { startPresenceSweeper, startScheduler, stopScheduler } from "./scheduler/index.js";

async function main(): Promise<void> {
  // Prisma connects lazily on first query; referencing the singleton here just
  // makes bootstrap order explicit (it's already imported by app.ts's routes).
  void prisma;

  await connectNats();
  startLiveMicRevocationGuard();
  startEncoderStatusSubscriber();
  const schedulerTimer = startScheduler();
  const presenceTimer = startPresenceSweeper();
  // Caddy's .m3u8 access log (a rolling file on the shared listener_log volume) -> live listener count, minute samples, listenersAtStart (ADR-0020).
  void startListenerCollector();
  // One-shot, fire-and-forget: fills rights metadata (v0.5.0) on songs never scanned; logs its counts.
  startSongMetadataBackfill();

  const app = createApp();
  const server = createServer(app);

  server.listen(config.port, () => {
    logger.info({ port: config.port }, "api listening");
  });

  let shuttingDown = false;
  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "shutting down");

    stopScheduler(schedulerTimer);
    stopScheduler(presenceTimer);
    stopListenerCollector();
    server.close();

    await Promise.allSettled([disconnectNats(), redis.quit(), prisma.$disconnect()]);

    process.exit(0);
  }

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  logger.error({ err }, "fatal error during bootstrap");
  process.exit(1);
});
