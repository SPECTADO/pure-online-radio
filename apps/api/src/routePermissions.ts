import type { Permission } from "@spectado/shared-types";
import type { RouteAccess } from "./middleware/routeAccess.js";

/**
 * The reviewed access matrix of every api route (ADR-0014, brief §2.1 / amendment 9). Each route
 * declares its guard inline where it is registered (middleware/routeAccess.ts); routeAccess.test.ts
 * fails unless the routes actually registered in createApp() match this table exactly, and calls every
 * permission-guarded route as a user lacking the key, expecting 403. So adding or changing a route
 * means updating this table too -- which is the point: access changes get reviewed in one place.
 *
 * Paths are as the api sees them (Caddy adds the `/api` prefix publicly). Some routes refine the
 * rule inside the handler; those are noted here:
 * - PATCH /library/{songs,jingles,ads,voice-tracks}/:id with an audio `file` also needs that kind's `upload`.
 * - POST /queue/jingle/play: `queue.manage` fires any jingle; `scratchpad.play` only scratch-pad jingles.
 * - PATCH /settings/station: changed programming fields need `rules.manage`, station fields `settings.station`.
 * - POST /live-mic/{session (replaceSessionId),stop,session/:id/stop} on someone else's session need `live.manageOthers`.
 * - POST/PATCH /users: anti-escalation and lockout rules (modules/users/userPolicy.ts).
 * - POST /users/:id/reset-two-factor: the same rules as a password reset.
 * - PATCH /settings/security: ADMIN only.
 */
const PUBLIC: RouteAccess = { kind: "public" };
const AUTH: RouteAccess = { kind: "authOnly" };
const BEARER: RouteAccess = { kind: "internal", via: "bearer" };
const SIGNED: RouteAccess = { kind: "internal", via: "signed" };
const all = (...keys: Permission[]): RouteAccess => ({ kind: "all", keys });
const any = (...keys: Permission[]): RouteAccess => ({ kind: "any", keys });

export const ROUTE_PERMISSIONS: ReadonlyArray<readonly [method: string, path: string, access: RouteAccess]> = [
  ["GET", "/healthz", PUBLIC],

  ["POST", "/auth/login", PUBLIC],
  ["POST", "/auth/refresh", PUBLIC],
  ["POST", "/auth/logout", PUBLIC],
  ["GET", "/auth/me", AUTH],
  ["POST", "/auth/change-password", AUTH],
  ["POST", "/auth/logout-everywhere", AUTH],

  // The second login step and passkeys (v0.10.0). Public, because there is no session yet: each step checks the
  // pending login (httpOnly cookie + Redis) that only a correct password creates, or a signed passkey challenge.
  ["GET", "/auth/config", PUBLIC],
  ["POST", "/auth/login/code", PUBLIC],
  ["POST", "/auth/login/passkey/options", PUBLIC],
  ["POST", "/auth/login/passkey", PUBLIC],
  ["POST", "/auth/passkey/options", PUBLIC],
  ["POST", "/auth/passkey", PUBLIC],
  ["POST", "/auth/login/setup/totp", PUBLIC],
  ["POST", "/auth/login/setup/totp/confirm", PUBLIC],
  ["POST", "/auth/login/setup/passkey/options", PUBLIC],
  ["POST", "/auth/login/setup/passkey", PUBLIC],
  // One's own second factors; every change that matters also checks the current password.
  ["GET", "/auth/security", AUTH],
  ["POST", "/auth/totp/setup", AUTH],
  ["POST", "/auth/totp/confirm", AUTH],
  ["POST", "/auth/totp/disable", AUTH],
  ["POST", "/auth/passkeys/options", AUTH],
  ["POST", "/auth/passkeys", AUTH],
  ["PATCH", "/auth/passkeys/:id", AUTH],
  ["POST", "/auth/passkeys/:id/remove", AUTH],
  ["POST", "/auth/recovery-codes", AUTH],
  ["DELETE", "/auth/trusted-devices/:id", AUTH],
  ["DELETE", "/auth/trusted-devices", AUTH],

  ["GET", "/realtime/nats-credentials", AUTH],
  // Caddy's forward_auth for the NATS websocket; checks the session cookies itself (0.8.1).
  ["GET", "/realtime/authorize", PUBLIC],

  ["GET", "/library/categories", AUTH],
  ["POST", "/library/categories", all("library.categories.manage")],
  ["PATCH", "/library/categories/:id", all("library.categories.manage")],
  ["DELETE", "/library/categories/:id", all("library.categories.manage")],

  ["POST", "/library/songs/batch-delete", all("library.music.delete")],
  ["POST", "/library/songs/batch-category", all("library.music.edit")],
  ["POST", "/library/songs/rescan-metadata", all("library.music.edit")],
  ["GET", "/library/songs/metadata-search", all("library.music.edit")],
  ["GET", "/library/songs", AUTH],
  ["GET", "/library/songs/:id/cover-art", AUTH],
  ["GET", "/library/songs/:id/audio", AUTH],
  ["GET", "/library/songs/:id", AUTH],
  ["POST", "/library/songs", all("library.music.upload")],
  ["PATCH", "/library/songs/:id", all("library.music.edit")],
  ["POST", "/library/songs/:id/apply-metadata", all("library.music.edit")],
  ["DELETE", "/library/songs/:id", all("library.music.delete")],

  ["GET", "/library/jingles", AUTH],
  ["GET", "/library/jingles/:id/audio", AUTH],
  ["GET", "/library/jingles/:id", AUTH],
  ["POST", "/library/jingles", all("library.jingles.upload")],
  ["PATCH", "/library/jingles/:id", all("library.jingles.edit")],
  ["DELETE", "/library/jingles/:id", all("library.jingles.delete")],

  ["GET", "/library/ads", AUTH],
  ["GET", "/library/ads/:id", AUTH],
  ["GET", "/library/ads/:id/audio", AUTH],
  ["POST", "/library/ads", all("library.ads.upload")],
  ["PATCH", "/library/ads/:id", all("library.ads.edit")],
  ["DELETE", "/library/ads/:id", all("library.ads.delete")],

  ["GET", "/library/voice-tracks", AUTH],
  ["GET", "/library/voice-tracks/:id/audio", AUTH],
  ["GET", "/library/voice-tracks/:id", AUTH],
  ["POST", "/library/voice-tracks", all("library.voicetracks.upload")],
  ["PATCH", "/library/voice-tracks/:id", all("library.voicetracks.edit")],
  ["DELETE", "/library/voice-tracks/:id", all("library.voicetracks.delete")],

  ["GET", "/podcasts", AUTH],
  ["POST", "/podcasts", all("library.podcasts.subscribe")],
  ["GET", "/podcasts/episodes/:episodeId/audio", AUTH],
  ["GET", "/podcasts/:id", AUTH],
  ["PATCH", "/podcasts/:id", all("library.podcasts.edit")],
  ["DELETE", "/podcasts/:id", all("library.podcasts.delete")],
  ["POST", "/podcasts/:id/refresh", all("library.podcasts.edit")],
  ["GET", "/podcasts/:id/episodes", AUTH],

  ["GET", "/queue", AUTH],
  ["GET", "/queue/upcoming-triggers", AUTH],
  ["POST", "/queue/items", all("queue.manage")],
  ["DELETE", "/queue/items/:id", all("queue.manage")],
  ["DELETE", "/queue/rotation", all("queue.manage")],
  ["PATCH", "/queue/items/reorder", all("queue.manage")],
  ["POST", "/queue/skip", all("playout.control")],
  ["POST", "/queue/start", all("playout.control")],
  ["POST", "/queue/mode", all("playout.control")],
  ["POST", "/queue/jingle/play", any("queue.manage", "scratchpad.play")],
  ["POST", "/queue/jingle/stop", any("queue.manage", "scratchpad.play")],

  ["GET", "/schedule/upcoming", AUTH],
  ["GET", "/schedule", AUTH],
  ["GET", "/schedule/:id", AUTH],
  ["POST", "/schedule", all("rules.manage")],
  ["PATCH", "/schedule/:id", all("rules.manage")],
  ["DELETE", "/schedule/:id", all("rules.manage")],

  ["GET", "/clock-wheels", AUTH],
  ["GET", "/clock-wheels/:id", AUTH],
  ["POST", "/clock-wheels", all("rules.manage")],
  ["PATCH", "/clock-wheels/:id", all("rules.manage")],
  ["DELETE", "/clock-wheels/:id", all("rules.manage")],

  ["GET", "/settings/separation-rules", AUTH],
  ["PATCH", "/settings/separation-rules", all("rules.manage")],
  ["GET", "/settings/station", AUTH],
  ["PATCH", "/settings/station", any("settings.station", "rules.manage")],
  ["GET", "/settings/scratch-pad", AUTH],
  ["PUT", "/settings/scratch-pad", all("scratchpad.edit")],
  ["GET", "/settings/stream", all("settings.stream")],
  ["PATCH", "/settings/stream", all("settings.stream")],
  ["POST", "/settings/stream/apply", all("settings.stream")],
  ["GET", "/settings/security", all("users.manage")],
  ["PATCH", "/settings/security", all("users.manage")],

  ["GET", "/external-streams", AUTH],
  ["GET", "/external-streams/:id", AUTH],
  ["POST", "/external-streams", all("relays.manage")],
  ["PATCH", "/external-streams/:id", all("relays.manage")],
  ["DELETE", "/external-streams/:id", all("relays.manage")],

  ["GET", "/live-mic/state", AUTH],
  ["POST", "/live-mic/session", all("live.broadcast")],
  ["POST", "/live-mic/stop", all("live.broadcast")],
  ["POST", "/live-mic/session/:id/stop", all("live.broadcast")],
  ["POST", "/live-mic/music-volume", all("live.broadcast")],

  ["GET", "/internal/podcast-episodes/:episodeId/stream", SIGNED],
  ["POST", "/internal/playback/failed", BEARER],
  ["GET", "/internal/stream-settings", BEARER],
  ["GET", "/internal/playback/next", BEARER],

  ["GET", "/public/now-playing", PUBLIC],
  ["GET", "/public/station", PUBLIC],
  ["GET", "/public/stream", PUBLIC],
  ["GET", "/public/station/logo", PUBLIC],
  ["GET", "/public/songs/:id/cover-art", PUBLIC],
  ["GET", "/public/podcasts/:id/image", PUBLIC],

  ["GET", "/status", all("system.view")],
  ["GET", "/status/monitor", AUTH],
  ["GET", "/status/listeners", AUTH],
  ["GET", "/status/listeners/history", all("system.view")],
  ["GET", "/status/played", all("system.view")],

  // User management (users.routes.ts refines: only an ADMIN may touch ADMINs, change roles or grant
  // users.manage; others grant only keys they hold; no self-lockout; at least one active ADMIN remains).
  ["GET", "/users", all("users.manage")],
  ["POST", "/users", all("users.manage")],
  ["PATCH", "/users/:id", all("users.manage")],
  ["POST", "/users/:id/logout-everywhere", all("users.manage")],
  ["POST", "/users/:id/reset-two-factor", all("users.manage")],

  ["GET", "/audit", all("audit.view")],

  // Monthly airplay report + listeners chart (v0.5.0, ADR-0021).
  ["GET", "/reports/airplay", all("reports.view")],
  ["GET", "/reports/airplay.csv", all("reports.view")],
  ["GET", "/reports/listeners", all("reports.view")],

  // Presence (brief §3, amendment 9): every logged-in user, display only.
  ["GET", "/presence", AUTH],
  ["POST", "/presence/heartbeat", AUTH],
  ["DELETE", "/presence/:tabId", AUTH],
];
