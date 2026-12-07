import { describe, expect, it } from "vitest";
import {
  HeartbeatStatusSchema,
  LiveLevelsStatusSchema,
  LiveStartCommandSchema,
  LiveStateSnapshotSchema,
  LiveStateStatusSchema,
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

  it("no longer accepts the pre-0.4.0 single `session` (compatibility removed after 0.5.0)", () => {
    expect(LiveStateStatusSchema.safeParse({ ts: TS, session: session("a"), musicVolume: 0.3 }).success).toBe(false);
    expect(LiveStateSnapshotSchema.safeParse({ session: null, musicVolume: 0.3 }).success).toBe(false);
    expect(LiveMicStateSchema.safeParse({ session: session("x"), musicVolume: 0.3 }).success).toBe(false);
  });

  it("requires the heartbeat's micSessions", () => {
    const heartbeat = {
      ts: TS,
      uptimeSec: 1,
      activeSlots: { primary: "track", jingle: false, mic: true },
      mixerUnderruns: 0,
      hlsWriterHealthy: true,
      currentSegment: null,
      live: { sessions: [session("h")], musicVolume: 0.3 },
    };
    expect(HeartbeatStatusSchema.safeParse(heartbeat).success).toBe(false);
    const ok = HeartbeatStatusSchema.parse({ ...heartbeat, activeSlots: { ...heartbeat.activeSlots, micSessions: 1 } });
    expect(ok.activeSlots.micSessions).toBe(1);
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
    expect("takeOver" in cmd).toBe(false);
  });

  it("POST /live-mic/session accepts replaceSessionId (the legacy takeOver is stripped); the 409 body lists every session", () => {
    expect(LiveMicStartRequestSchema.parse({ replaceSessionId: "s1", takeOver: true })).toEqual({ replaceSessionId: "s1" });
    expect(LiveMicStartRequestSchema.safeParse({ replaceSessionId: "" }).success).toBe(false);
    const conflict = LiveMicConflictSchema.parse({
      error: "full",
      reason: "capReached",
      max: 4,
      sessions: [{ sessionId: "a", userId: "u", userName: "pat", startedAt: TS }],
    });
    expect("active" in conflict).toBe(false);
    expect(conflict.sessions).toHaveLength(1);
  });
});
