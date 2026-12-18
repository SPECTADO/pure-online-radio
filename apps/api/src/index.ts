import { createServer } from "node:http";
import { prisma } from "@spectado/database";
import { createApp } from "./app.js";
import { config } from "./config/env.js";
import { logger } from "./logger.js";
import { connectNats, disconnectNats } from "./nats/client.js";
import { startEncoderStatusSubscriber } from "./nats/subscriber.js";
import { startSongMetadataBackfill } from "./modules/library/songMetadataBackfill.js";
import { startIcecastPoller, stopIcecastPoller } from "./modules/icecast/icecastPoller.js";
import { startIcecastTitleSync, stopIcecastTitleSync } from "./modules/icecast/icecastTitleSync.js";
import { startListenerCollector, stopListenerCollector } from "./modules/listeners/listenerService.js";
import { startLiveMicRevocationGuard } from "./modules/users/liveMicRevocation.js";
import { createRedisLoginStateStore, setLoginStateStore } from "./modules/auth/loginState.js";
import { createRedisRevocationStore, setSessionRevocationStore } from "./modules/auth/sessionRevocation.js";
import { redis } from "./redis/client.js";
import { startPresenceSweeper, startScheduler, stopScheduler } from "./scheduler/index.js";

async function main(): Promise<void> {
  // Prisma connects lazily on first query; referencing the singleton here just
  // makes bootstrap order explicit (it's already imported by app.ts's routes).
  void prisma;

  await connectNats();
  // "Log out" revocations live in Redis so they survive an api restart (auth/sessionRevocation.ts).
  setSessionRevocationStore(createRedisRevocationStore(redis));
  // Pending logins, passkey challenges and the count of wrong codes (auth/loginState.ts).
  setLoginStateStore(createRedisLoginStateStore(redis));
  startLiveMicRevocationGuard();
  startEncoderStatusSubscriber();
  const schedulerTimer = startScheduler();
  const presenceTimer = startPresenceSweeper();
  // Listener counts from the active output's source: Caddy's .m3u8 access log (HLS, a rolling file on the shared
  // listener_log_v2 volume, ADR-0020) or Icecast's /admin/stats (ADR-0030); also live count, minute samples, listenersAtStart.
  void startListenerCollector();
  // One /admin/stats poll every 10 s, shared by the Icecast listener source and System Status (no requests when
  // Icecast is not configured).
  startIcecastPoller();
  // While the Icecast output runs: a connected mount whose track title is missing or stale (a source reconnect clears it) gets it again
  // from the same poll. Now-playing changes push the title from the NATS subscriber.
  startIcecastTitleSync();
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
    stopIcecastPoller();
    stopIcecastTitleSync();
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
