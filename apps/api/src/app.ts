import { prisma } from "@spectado/database";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { logger } from "./logger.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { clockWheelsRoutes } from "./modules/clockWheels/clockWheels.routes.js";
import { externalStreamsRoutes } from "./modules/externalStreams/externalStreams.routes.js";
import { internalRoutes } from "./modules/internal/internal.routes.js";
import { adsRoutes } from "./modules/library/ads.routes.js";
import { categoriesRoutes } from "./modules/library/categories.routes.js";
import { jinglesRoutes } from "./modules/library/jingles.routes.js";
import { songsRoutes } from "./modules/library/songs.routes.js";
import { voiceTracksRoutes } from "./modules/library/voiceTracks.routes.js";
import { liveMicRoutes } from "./modules/liveMic/liveMic.routes.js";
import { podcastsRoutes } from "./modules/podcasts/podcasts.routes.js";
import { publicRoutes } from "./modules/public/public.routes.js";
import { queueRoutes } from "./modules/queue/queue.routes.js";
import { realtimeRoutes } from "./modules/realtime/realtime.routes.js";
import { scheduleRoutes } from "./modules/schedule/schedule.routes.js";
import { scratchPadRoutes } from "./modules/settings/scratchPad.routes.js";
import { separationRulesRoutes } from "./modules/settings/separationRules.routes.js";
import { stationRoutes } from "./modules/settings/station.routes.js";
import { streamSettingsRoutes } from "./modules/settings/streamSettings.routes.js";
import { statusRoutes } from "./modules/status/status.routes.js";
import { isNatsConnected } from "./nats/client.js";
import { redis } from "./redis/client.js";

export function createApp(): Express {
  const app = express();

  // Exactly one reverse-proxy hop (Caddy, apps/webserver/Caddyfile) sits in front of the api and
  // sets X-Forwarded-For. Trusting one hop makes req.ip the real client address, which the rate
  // limiters key on. Must be set before them. A client that reaches the api without that hop could
  // fake XFF, so nothing else may expose it: the dev override publishes the port on 127.0.0.1 only,
  // and the Vite dev proxies set `xfwd` so they append the real peer address like Caddy does.
  app.set("trust proxy", 1);

  app.use(helmet());
  // Same-origin via the Caddy proxy in front of api/control-panel/player, so a
  // permissive reflect-origin CORS config is fine for v1.
  app.use(cors({ origin: true, credentials: true }));
  app.use(cookieParser());
  app.use(express.json());
  app.use(pinoHttp({ logger }));

  app.get("/healthz", async (_req, res) => {
    const checks: Record<string, "ok" | "error"> = {
      database: "ok",
      redis: "ok",
      nats: "ok",
    };

    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch {
      checks.database = "error";
    }

    try {
      await redis.ping();
    } catch {
      checks.redis = "error";
    }

    if (!isNatsConnected()) {
      checks.nats = "error";
    }

    const healthy = Object.values(checks).every((status) => status === "ok");
    res.status(healthy ? 200 : 503).json({ status: healthy ? "ok" : "error", checks });
  });

  app.use("/auth", authRoutes);
  app.use("/realtime", realtimeRoutes);
  app.use("/library/categories", categoriesRoutes);
  app.use("/library/songs", songsRoutes);
  app.use("/library/jingles", jinglesRoutes);
  app.use("/library/ads", adsRoutes);
  app.use("/library/voice-tracks", voiceTracksRoutes);
  app.use("/podcasts", podcastsRoutes);
  app.use("/queue", queueRoutes);
  app.use("/schedule", scheduleRoutes);
  app.use("/clock-wheels", clockWheelsRoutes);
  app.use("/settings/separation-rules", separationRulesRoutes);
  app.use("/settings/station", stationRoutes);
  app.use("/settings/scratch-pad", scratchPadRoutes);
  app.use("/settings/stream", streamSettingsRoutes);
  app.use("/external-streams", externalStreamsRoutes);
  app.use("/live-mic", liveMicRoutes);
  app.use("/internal", internalRoutes);
  app.use("/public", publicRoutes);
  app.use("/status", statusRoutes);

  app.use(errorHandler);

  return app;
}
