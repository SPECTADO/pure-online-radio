import { Router } from "express";
import { NATS_WILDCARDS, NatsCredentialsSchema, type NatsCredentialsDTO } from "@spectado/shared-types";
import { config } from "../../config/env.js";
import { authOnly, publicRoute } from "../../middleware/routeAccess.js";
import { loadRequestUser, verifyRefreshToken, verifyToken } from "../auth/auth.service.js";

export const realtimeRoutes = Router();

/**
 * v1 simplification: every authenticated manager/admin is handed the SAME
 * static, subscribe-only NATS credential (a single "control-panel" user
 * configured subscribe-only at the NATS auth layer -- see
 * infra/docker/nats/nats-server.conf, owned by another engineer). It cannot
 * publish anything and cannot be revoked per-session.
 *
 * Future upgrade: issue per-session, individually revocable NATS credentials
 * via decentralized JWT/nkeys so a single manager's session can be revoked
 * without rotating a secret shared by everyone.
 *
 * Known limitation (ADR-0014): permissions gate only the HTTP writes. Every logged-in user may read the
 * whole status/control stream. Nothing can be published with this credential.
 *
 * Since 0.8.1 the credential alone no longer opens the stream from outside: Caddy asks GET /realtime/authorize
 * (below) before it proxies a websocket to NATS, so a deactivated or logged-out user who kept the password cannot
 * connect any more. A websocket that is already open stays open until it drops.
 */
realtimeRoutes.get("/nats-credentials", authOnly(), (_req, res) => {
  // Trailing slash is required: the Caddy `/realtime/*` matcher (see
  // apps/webserver/Caddyfile) only matches URIs literally starting with that trailing slash — a bare "/realtime" falls
  // through to the player SPA location instead and gets a normal 200 HTML
  // response rather than a 101 WebSocket upgrade. Unlike the equivalent
  // /manage vs /manage/ bug, this one can't be papered over with a redirect:
  // WebSocket clients don't follow HTTP redirects during the handshake, so
  // the URL has to be correct at the source.
  const wsUrl = `${config.publicBaseUrl.replace(/^http/, "ws")}/realtime/`;
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

  const credentials: NatsCredentialsDTO = {
    url: wsUrl,
    user: config.controlPanelNats.user,
    password: config.controlPanelNats.password,
    expiresAt,
    allowedSubjects: [NATS_WILDCARDS.encoderStatus, NATS_WILDCARDS.control],
  };

  res.json(NatsCredentialsSchema.parse(credentials));
});

/**
 * Caddy's `forward_auth` for `/realtime/*` (apps/webserver/Caddyfile): 204 lets the websocket through to NATS, 401
 * refuses it. The browser sends its cookies with the websocket handshake (same origin), so this is the same
 * question every api request answers: an active user, on the current session version, whose login was not logged
 * out. The refresh token counts too: the panel reconnects on its own after a network drop, possibly long after
 * the 15-minute access token ran out, and a websocket handshake cannot go through the panel's refresh-and-retry.
 * Public route: it does its own check and must not answer with the generic 401 handling of a missing access token.
 */
realtimeRoutes.get("/authorize", publicRoute(), async (req, res) => {
  for (const [cookie, typ] of [
    ["access_token", "access"],
    ["refresh_token", "refresh"],
  ] as const) {
    const token = req.cookies?.[cookie] as string | undefined;
    if (!token) continue;
    try {
      const claims = typ === "refresh" ? verifyRefreshToken(token) : verifyToken(token, typ);
      if (await loadRequestUser(claims)) {
        res.status(204).end();
        return;
      }
    } catch {
      // expired or invalid: try the other cookie
    }
  }
  res.status(401).json({ error: "not logged in" });
});
