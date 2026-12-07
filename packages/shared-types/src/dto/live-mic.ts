import { z } from "zod";
import { LiveStateSnapshotSchema } from "../nats/messages.js";

/** GET /live-mic/state -- the api's mirror of the encoder's `live.state`. */
export const LiveMicStateSchema = LiveStateSnapshotSchema;
export type LiveMicStateDTO = z.infer<typeof LiveMicStateSchema>;

/** POST /live-mic/session request body. */
export const LiveMicStartRequestSchema = z.object({
  /**
   * When LIVE_MIC_MAX_SESSIONS presenters are already on air: end this session ("taken over") to make room. Needs
   * live.manageOthers unless the session is your own. Your own on-air session (another tab) is always replaced
   * without it -- one session per user.
   */
  replaceSessionId: z.string().min(1).optional(),
  /** Pre-0.4.0 flag ("end whoever is on air"). Accepted and ignored; use `replaceSessionId`. */
  takeOver: z.boolean().optional(),
});
export type LiveMicStartRequest = z.infer<typeof LiveMicStartRequestSchema>;

/** POST /live-mic/session 201 response. */
export const LiveMicSessionSchema = z.object({
  sessionId: z.string(),
  // Origin-relative path of the encoder's mic-ingest websocket (`/live-mic/<sessionId>`), proxied by Caddy
  // (apps/webserver/Caddyfile `/live-mic/*`) and by the control panel's Vite dev server. The browser turns it
  // into a ws(s):// URL against its own page origin. It carries no credentials: the token goes in the
  // websocket `hello` message.
  wsPath: z.string(),
  // Short-lived secret scoped to this session's websocket only -- not the manager's own JWT.
  token: z.string(),
  expiresAt: z.string().datetime(),
  musicVolume: z.number().min(0).max(1),
});
export type LiveMicSessionDTO = z.infer<typeof LiveMicSessionSchema>;

const LiveMicConflictSessionSchema = z.object({
  sessionId: z.string(),
  userId: z.string().nullable().optional(),
  userName: z.string(),
  startedAt: z.string().datetime(),
});

/**
 * POST /live-mic/session 409 body: LIVE_MIC_MAX_SESSIONS presenters are on air (`reason: "capReached"`, with all of
 * them in `sessions` and the limit in `max`), or the session named by `replaceSessionId` is no longer on air
 * (`reason: "replaceGone"`). `active` is the first of `sessions` (the pre-0.4.0 single-session field).
 */
export const LiveMicConflictSchema = z.object({
  error: z.string(),
  reason: z.enum(["capReached", "replaceGone"]).optional(),
  max: z.number().int().positive().optional(),
  sessions: z.array(LiveMicConflictSessionSchema).optional(),
  active: LiveMicConflictSessionSchema.optional(),
});
export type LiveMicConflictDTO = z.infer<typeof LiveMicConflictSchema>;

/** POST /live-mic/music-volume request body (linear gain of the music under the mic). */
export const LiveMicMusicVolumeRequestSchema = z.object({
  volume: z.number().min(0).max(1),
});
export type LiveMicMusicVolumeRequest = z.infer<typeof LiveMicMusicVolumeRequestSchema>;
