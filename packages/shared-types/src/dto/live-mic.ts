import { z } from "zod";
import { LiveStateSnapshotSchema } from "../nats/messages.js";

/** GET /live-mic/state -- the api's mirror of the encoder's `live.state`. */
export const LiveMicStateSchema = LiveStateSnapshotSchema;
export type LiveMicStateDTO = z.infer<typeof LiveMicStateSchema>;

/** POST /live-mic/session request body. */
export const LiveMicStartRequestSchema = z.object({
  // End whoever is currently on air and start this session instead.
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

/** POST /live-mic/session 409 body: someone else is on air and takeOver was not set. */
export const LiveMicConflictSchema = z.object({
  error: z.string(),
  active: z.object({
    sessionId: z.string(),
    userName: z.string(),
    startedAt: z.string().datetime(),
  }),
});
export type LiveMicConflictDTO = z.infer<typeof LiveMicConflictSchema>;

/** POST /live-mic/music-volume request body (linear gain of the music under the mic). */
export const LiveMicMusicVolumeRequestSchema = z.object({
  volume: z.number().min(0).max(1),
});
export type LiveMicMusicVolumeRequest = z.infer<typeof LiveMicMusicVolumeRequestSchema>;
