import { prisma } from "@spectado/database";
import cookieParser from "cookie-parser";
import express, { type Express } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { config } from "./config/env.js";
import { logger } from "./logger.js";
import { corsMiddleware, crossSiteWriteGuard, publicResourcePolicy } from "./middleware/cors.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { createApiRateLimit } from "./middleware/rateLimit.js";
import { mountRoutes, publicRoute, reviewedMiddleware } from "./middleware/routeAccess.js";
import { auditRoutes } from "./modules/audit/audit.routes.js";
import { reportsRoutes } from "./modules/reports/reports.routes.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { verifyToken } from "./modules/auth/auth.service.js";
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
import { presenceRoutes } from "./modules/presence/presence.routes.js";
import { publicRoutes } from "./modules/public/public.routes.js";
import { queueRoutes } from "./modules/queue/queue.routes.js";
import { realtimeRoutes } from "./modules/realtime/realtime.routes.js";
import { scheduleRoutes } from "./modules/schedule/schedule.routes.js";
import { scratchPadRoutes } from "./modules/settings/scratchPad.routes.js";
import { securityRoutes } from "./modules/settings/security.routes.js";
import { separationRulesRoutes } from "./modules/settings/separationRules.routes.js";
import { stationRoutes } from "./modules/settings/station.routes.js";
import { streamSettingsRoutes } from "./modules/settings/streamSettings.routes.js";
import { statusRoutes } from "./modules/status/status.routes.js";
import { usersRoutes } from "./modules/users/users.routes.js";
import { isNatsConnected } from "./nats/client.js";
import { redis } from "./redis/client.js";

export function createApp(): Express {
  const app = express();

  // Exactly one reverse-proxy hop (Caddy, apps/webserver/Caddyfile) sits in front of the api and
  // sets X-Forwarded-For (to its resolved client, which is the real client behind a proxy listed in the
  // webserver's TRUSTED_PROXIES). Trusting one hop makes req.ip the real client address, which the rate
  // limiters key on. Must be set before them. A client that reaches the api without that hop could
  // fake XFF, so nothing else may expose it: the dev override publishes the port on 127.0.0.1 only,
  // and the Vite dev proxies set `xfwd` so they append the real peer address like Caddy does.
  app.set("trust proxy", 1);

  // Plain `app.use` middleware must be wrapped in reviewedMiddleware(): routeAccess.test.ts reports any
  // other `use` layer as an unguarded endpoint (brief amendment 9).

  app.use(reviewedMiddleware(helmet()));
  // The player embedded on another website shows cover art and the logo from /public/*.
  app.use(reviewedMiddleware(publicResourcePolicy()));
  // Same-origin via the Caddy proxy in front of api/control-panel/player: no cross-origin access except the
  // public read-only routes and the origins the operator lists (middleware/cors.ts).
  app.use(reviewedMiddleware(corsMiddleware(config.corsAllowedOrigins)));
  app.use(reviewedMiddleware(crossSiteWriteGuard(config.corsAllowedOrigins)));
  app.use(reviewedMiddleware(cookieParser()));
  app.use(reviewedMiddleware(express.json()));
  app.use(reviewedMiddleware(pinoHttp({ logger })));
  // One request ceiling for every logged-in route (middleware/rateLimit.ts); /auth and /public have their own,
  // /internal (the encoder) and /healthz are exempt.
  app.use(reviewedMiddleware(createApiRateLimit(accessTokenUserId)));

  app.get("/healthz", publicRoute(), async (_req, res) => {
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

  // Every route below is registered with an access guard as its first handler (middleware/routeAccess.ts);
  // routeAccess.test.ts checks them all against the reviewed table in routePermissions.ts.
  mountRoutes(app, "/auth", authRoutes);
  mountRoutes(app, "/realtime", realtimeRoutes);
  mountRoutes(app, "/library/categories", categoriesRoutes);
  mountRoutes(app, "/library/songs", songsRoutes);
  mountRoutes(app, "/library/jingles", jinglesRoutes);
  mountRoutes(app, "/library/ads", adsRoutes);
  mountRoutes(app, "/library/voice-tracks", voiceTracksRoutes);
  mountRoutes(app, "/podcasts", podcastsRoutes);
  mountRoutes(app, "/queue", queueRoutes);
  mountRoutes(app, "/schedule", scheduleRoutes);
  mountRoutes(app, "/clock-wheels", clockWheelsRoutes);
  mountRoutes(app, "/settings/separation-rules", separationRulesRoutes);
  mountRoutes(app, "/settings/station", stationRoutes);
  mountRoutes(app, "/settings/scratch-pad", scratchPadRoutes);
  mountRoutes(app, "/settings/stream", streamSettingsRoutes);
  mountRoutes(app, "/settings/security", securityRoutes);
  mountRoutes(app, "/external-streams", externalStreamsRoutes);
  mountRoutes(app, "/live-mic", liveMicRoutes);
  mountRoutes(app, "/internal", internalRoutes);
  mountRoutes(app, "/public", publicRoutes);
  mountRoutes(app, "/status", statusRoutes);
  mountRoutes(app, "/users", usersRoutes);
  mountRoutes(app, "/audit", auditRoutes);
  mountRoutes(app, "/reports", reportsRoutes);
  mountRoutes(app, "/presence", presenceRoutes);

  app.use(reviewedMiddleware(errorHandler));

  return app;
}

/** The user id of a valid access token in the request's cookie (signature and expiry checked, no database read), for
 * the rate limiter's key. Whether the user may do anything is decided later by the route's guard. */
function accessTokenUserId(req: express.Request): string | undefined {
  const token = (req.cookies as Record<string, unknown> | undefined)?.access_token;
  if (typeof token !== "string") return undefined;
  try {
    return verifyToken(token, "access").id;
  } catch {
    return undefined;
  }
}
