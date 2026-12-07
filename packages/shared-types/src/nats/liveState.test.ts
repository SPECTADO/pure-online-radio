import { describe, expect, it } from "vitest";
import {
  HeartbeatStatusSchema,
  LiveLevelsStatusSchema,
  LiveStartCommandSchema,
  LiveStateSnapshotSchema,
  LiveStateStatusSchema,
  legacyPrimaryLiveSession,
} from "./messages.js";
import { LiveMicConflictSchema, LiveMicStartRequestSchema, LiveMicStateSchema } from "../dto/live-mic.js";
import { NATS_SUBJECTS } from "./subjects.js";

const TS = "2026-12-07T12:00:00.000Z";
const session = (sessionId: string, state: "live" | "ending" = "live") => ({
  sessionId,
  userId: "u1",
  userName: "pat",
  startedAt: TS,
  expiresAt: TS,
  state,
});

describe("live.state with several sessions (v0.4.0)", () => {
  it("parses `sessions`", () => {
    const parsed = LiveStateStatusSchema.parse({ ts: TS, sessions: [session("a"), session("b")], musicVolume: 0.3 });
    expect(parsed.sessions.map((s) => s.sessionId)).toEqual(["a", "b"]);
  });

  it("upgrades a pre-0.4.0 single `session` (one release of compatibility) in live.state, the heartbeat and GET /state", () => {
    expect(LiveStateStatusSchema.parse({ ts: TS, session: session("a"), musicVolume: 0.3 }).sessions).toEqual([session("a")]);
    expect(LiveStateSnapshotSchema.parse({ session: null, musicVolume: 0.3 }).sessions).toEqual([]);
    expect(LiveMicStateSchema.parse({ session: session("x"), musicVolume: 0.3 }).sessions).toHaveLength(1);
    const heartbeat = HeartbeatStatusSchema.parse({
      ts: TS,
      uptimeSec: 1,
      activeSlots: { primary: "track", jingle: false, mic: true },
      mixerUnderruns: 0,
      hlsWriterHealthy: true,
      currentSegment: null,
      live: { session: session("h"), musicVolume: 0.3 },
    });
    expect(heartbeat.live.sessions.map((s) => s.sessionId)).toEqual(["h"]);
    expect(heartbeat.activeSlots.micSessions).toBeUndefined();
  });

  it("prefers `sessions` when both are present", () => {
    expect(LiveStateSnapshotSchema.parse({ sessions: [], session: session("a"), musicVolume: 0.3 }).sessions).toEqual([]);
  });

  it("legacyPrimaryLiveSession: the first session not ending, else the first, else null", () => {
    expect(legacyPrimaryLiveSession([session("a", "ending"), session("b")])?.sessionId).toBe("b");
    expect(legacyPrimaryLiveSession([session("a", "ending")])?.sessionId).toBe("a");
    expect(legacyPrimaryLiveSession([])).toBeNull();
  });
});

describe("live.levels and start contract", () => {
  it("live.levels is its own subject with per-session talking flags", () => {
    expect(NATS_SUBJECTS.encoderStatus.liveLevels).toBe("radio.encoder.status.live.levels");
    expect(LiveLevelsStatusSchema.parse({ ts: TS, sessions: [{ sessionId: "a", userId: null, talking: true }] }).sessions[0]!.talking).toBe(true);
    expect(LiveLevelsStatusSchema.safeParse({ ts: TS, sessions: [{ sessionId: "a", userId: null }] }).success).toBe(false);
  });

  it("live.start defaults replaceSessionId to null (an older api does not send it)", () => {
    const cmd = LiveStartCommandSchema.parse({
      commandId: "c",
      sessionId: "s",
      token: "t",
      expiresAt: TS,
      userId: "u",
      userName: "pat",
      musicVolume: 0.3,
    });
    expect(cmd.replaceSessionId).toBeNull();
    expect(cmd.takeOver).toBe(false);
  });

  it("POST /live-mic/session accepts replaceSessionId and the legacy takeOver; the 409 body lists every session", () => {
    expect(LiveMicStartRequestSchema.parse({ replaceSessionId: "s1", takeOver: true })).toEqual({ replaceSessionId: "s1", takeOver: true });
    expect(LiveMicStartRequestSchema.safeParse({ replaceSessionId: "" }).success).toBe(false);
    const conflict = LiveMicConflictSchema.parse({
      error: "full",
      reason: "capReached",
      max: 4,
      sessions: [{ sessionId: "a", userId: "u", userName: "pat", startedAt: TS }],
    });
    expect(conflict.active).toBeUndefined();
    expect(conflict.sessions).toHaveLength(1);
  });
});
