import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_START_CAP_REACHED_ERROR,
  LiveLevelsStatusSchema,
  LiveStateStatusSchema,
  type LiveLevelsStatus,
  type LiveStartCommand,
  type LiveStateSnapshot,
} from "@spectado/shared-types";
import { LiveMicController, type MicMixer, type MicSocketServer } from "./liveMicController.js";
import type { Source } from "../core/types.js";
import type { MicSource } from "../sources/micSource.js";
import { f32Chunk, fakeDecoderFactory, toneSamples, type FakeMicDecoder } from "../sources/mic/__tests__/fakeMicDecoder.js";
import { capturingLogger } from "../__tests__/helpers.js";

/** The session a test cares about: the first one not `ending`, else the first, else null. */
function primary(snapshot: { sessions: import("@spectado/shared-types").LiveSessionInfo[] }): import("@spectado/shared-types").LiveSessionInfo | null {
  return snapshot.sessions.find((x) => x.state !== "ending") ?? snapshot.sessions[0] ?? null;
}


const T0 = Date.parse("2026-12-05T10:00:00.000Z");
const TOKEN = "s3cret-token-value-1234567890";

class FakeMixer implements MicMixer {
  readonly sources = new Set<Source>();
  musicVolume = -1;
  addMicSource(source: Source): void {
    this.sources.add(source);
  }
  removeMicSource(source: Source): void {
    this.sources.delete(source);
  }
  setMusicVolume(linear: number): void {
    this.musicVolume = linear;
  }
}

class FakeServer implements MicSocketServer {
  ended: { sessionId: string; reason: string; code: number | undefined }[] = [];
  closedSockets: { sessionId: string; code: number; reason: string }[] = [];
  endSession(sessionId: string, reason: string, code?: number): void {
    this.ended.push({ sessionId, reason, code });
  }
  closeSessionSocket(sessionId: string, code: number, reason: string): void {
    this.closedSockets.push({ sessionId, code, reason });
  }
}

/** `ms` of a constant-level signal as one fake chunk (the fake decoder passes raw f32 samples through). */
const chunk = (ms: number, level = 0.25) => f32Chunk(new Float32Array(Math.round(ms * 48)).fill(level));

function startCommand(overrides: Partial<LiveStartCommand> = {}): LiveStartCommand {
  return {
    commandId: "c1",
    sessionId: "sess-1",
    token: TOKEN,
    expiresAt: new Date(T0 + 6 * 3600_000).toISOString(),
    userId: "u1",
    userName: "Alice",
    musicVolume: 0.25,
    replaceSessionId: null,
    ...overrides,
  };
}

const flushMicrotasks = () => Promise.resolve().then(() => Promise.resolve());

describe("LiveMicController", () => {
  let mixer: FakeMixer;
  let server: FakeServer;
  let published: LiveStateSnapshot[];
  let levels: Omit<LiveLevelsStatus, "ts">[];
  let lines: string[];
  let decoders: FakeMicDecoder[];
  let controller: LiveMicController;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    mixer = new FakeMixer();
    server = new FakeServer();
    published = [];
    levels = [];
    const captured = capturingLogger();
    lines = captured.lines;
    const fake = fakeDecoderFactory();
    decoders = fake.created;
    controller = new LiveMicController({
      mixer,
      server,
      publishState: (s) => published.push(structuredClone(s)),
      publishLevels: (l) => levels.push(structuredClone(l)),
      maxSessions: 2,
      logger: captured.logger,
      micSourceOptions: { createDecoder: fake.factory },
    });
  });

  afterEach(() => {
    controller.shutdown();
    vi.useRealTimers();
  });

  const state = () => primary(controller.snapshot())?.state ?? null;

  it("authorizes a session as `connecting`, mounts its source without audio, and publishes it", async () => {
    await controller.handleLiveStart(startCommand());
    const snap = controller.snapshot();
    const info = {
      sessionId: "sess-1",
      userId: "u1",
      sessionVersion: null,
      userName: "Alice",
      startedAt: new Date(T0).toISOString(),
      expiresAt: new Date(T0 + 6 * 3600_000).toISOString(),
      state: "connecting",
    };
    expect(snap).toEqual({ sessions: [info], musicVolume: 0.25 });
    expect(published.at(-1)).toEqual(snap);
    expect(LiveStateStatusSchema.parse({ ts: new Date().toISOString(), ...snap })).toBeTruthy();
    expect(mixer.musicVolume).toBe(0.25);
    expect(mixer.sources.size).toBe(1);
    // Mounted but silent: nothing for the mixer to duck on.
    expect([...mixer.sources][0]!.getFrame()).toBeNull();
  });

  it("reports the issuing sessionVersion back in the snapshot, so the api can stop a revoked session", async () => {
    await controller.handleLiveStart(startCommand({ sessionVersion: 3 }));
    expect(controller.snapshot().sessions[0]!.sessionVersion).toBe(3);
  });

  it("checks the token on hello and never logs it", async () => {
    await controller.handleLiveStart(startCommand());
    expect(controller.authorize("sess-1", "wrong")).toBe("unauthorized");
    expect(controller.authorize("other", TOKEN)).toBe("unauthorized");
    expect(controller.authorize("sess-1", TOKEN)).toBe("ok");
    controller.attach("sess-1", "opus-webm");
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });

  it("goes connecting -> live -> reconnecting -> live, publishing every change", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    expect(state()).toBe("live");
    controller.dropped("sess-1", "closed (1006)");
    expect(state()).toBe("reconnecting");
    vi.advanceTimersByTime(19_000);
    expect(state()).toBe("reconnecting");
    controller.attach("sess-1", "opus-webm");
    expect(state()).toBe("live");
    controller.audio("sess-1", chunk(20)); // audio flowing again cancels the grace timer
    vi.advanceTimersByTime(60_000);
    expect(state()).toBe("live");
    expect(published.map((p) => primary(p)?.state)).toEqual(["connecting", "live", "reconnecting", "live"]);
  });

  it("ends a session whose socket keeps reconnecting without ever sending audio, 20 s after the first drop", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    // The server's no-audio watchdog drops the socket every ~5 s; the client reconnects at once each time.
    for (let i = 0; i < 3; i++) {
      controller.dropped("sess-1", "no audio");
      expect(state()).toBe("reconnecting");
      vi.advanceTimersByTime(100);
      expect(controller.authorize("sess-1", TOKEN)).toBe("ok");
      controller.attach("sess-1", "opus-webm");
      expect(state()).toBe("live");
      vi.advanceTimersByTime(5_000);
    }
    expect(server.ended).toEqual([]);
    controller.dropped("sess-1", "no audio"); // 15.3 s after the first drop
    vi.advanceTimersByTime(4_700);
    expect(server.ended).toEqual([{ sessionId: "sess-1", reason: "reconnect timeout", code: LIVE_MIC_CLOSE_CODES.sessionEnded }]);
    expect(state()).toBe("ending");
  });

  it("also ends at the first drop's deadline when the silent socket is still attached (`live`) at that moment", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.dropped("sess-1", "no audio");
    vi.advanceTimersByTime(18_000);
    controller.attach("sess-1", "opus-webm");
    vi.advanceTimersByTime(2_000);
    expect(server.ended.map((e) => e.reason)).toEqual(["reconnect timeout"]);
  });

  it("ends a session that does not reconnect within the 20 s grace", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.dropped("sess-1", "no audio");
    vi.advanceTimersByTime(20_000);
    expect(server.ended).toEqual([{ sessionId: "sess-1", reason: "reconnect timeout", code: LIVE_MIC_CLOSE_CODES.sessionEnded }]);
    await flushMicrotasks();
    expect(primary(controller.snapshot())).toBeNull();
    expect(mixer.sources.size).toBe(0);
    expect(published.map((p) => primary(p)?.state ?? null)).toEqual(["connecting", "live", "reconnecting", "ending", null]);
    expect(controller.authorize("sess-1", TOKEN)).toBe("ended");
  });

  it("ends a session that never connects after 30 s (connect timeout)", async () => {
    await controller.handleLiveStart(startCommand());
    vi.advanceTimersByTime(29_999);
    expect(state()).toBe("connecting");
    vi.advanceTimersByTime(1);
    expect(server.ended[0]?.reason).toBe("connect timeout");
    await flushMicrotasks();
    expect(primary(controller.snapshot())).toBeNull();
  });

  it("ends the session at its expiresAt", async () => {
    await controller.handleLiveStart(startCommand({ expiresAt: new Date(T0 + 60_000).toISOString() }));
    controller.attach("sess-1", "opus-webm");
    vi.advanceTimersByTime(59_999);
    expect(state()).toBe("live");
    vi.advanceTimersByTime(1);
    expect(server.ended[0]).toEqual({ sessionId: "sess-1", reason: "expired", code: LIVE_MIC_CLOSE_CODES.sessionEnded });
  });

  it("rejects an already-expired start", async () => {
    await expect(controller.handleLiveStart(startCommand({ expiresAt: new Date(T0 - 1).toISOString() }))).rejects.toThrow(
      /expired/,
    );
    expect(primary(controller.snapshot())).toBeNull();
  });

  it("a new session of the same user replaces their own (another tab) with `replaced by your new session`", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    await controller.handleLiveStart(startCommand({ sessionId: "sess-2", commandId: "c2" }));
    expect(server.ended).toEqual([
      { sessionId: "sess-1", reason: "replaced by your new session", code: LIVE_MIC_CLOSE_CODES.sessionEnded },
    ]);
    // The replaced session is no longer published, only the new one.
    expect(controller.snapshot().sessions.map((s) => s.sessionId)).toEqual(["sess-2"]);
    await flushMicrotasks();
    expect(mixer.sources.size).toBe(1);
    // The replaced browser is told its session ended (terminal 4008), not that its token is bad.
    expect(controller.authorize("sess-1", TOKEN)).toBe("ended");
  });

  it("two users are on air at once; stopping one keeps the other", async () => {
    await controller.handleLiveStart(startCommand());
    await controller.handleLiveStart(startCommand({ sessionId: "sess-b", commandId: "c2", userId: "u2", userName: "Bob" }));
    controller.attach("sess-1", "opus-webm");
    controller.attach("sess-b", "opus-webm");
    expect(server.ended).toEqual([]);
    expect(controller.snapshot().sessions.map((s) => [s.sessionId, s.state])).toEqual([
      ["sess-1", "live"],
      ["sess-b", "live"],
    ]);
    expect(controller.onAirCount).toBe(2);
    expect(mixer.sources.size).toBe(2);
    // Each socket is routed to its own session.
    controller.audio("sess-b", chunk(20, 0.5));
    expect(controller.stats("sess-b")!.bufferMs).toBe(20);
    expect(controller.stats("sess-1")!.bufferMs).toBe(0);
    expect(controller.authorize("sess-b", TOKEN)).toBe("ok");

    await controller.handleLiveStop({ commandId: "c3", sessionId: "sess-1" });
    await flushMicrotasks();
    expect(controller.snapshot().sessions.map((s) => [s.sessionId, s.state])).toEqual([["sess-b", "live"]]);
    expect(server.ended.map((e) => e.sessionId)).toEqual(["sess-1"]);
    expect(mixer.sources.size).toBe(1);
  });

  it("refuses a start beyond the cap (state published first); replaceSessionId makes room with `taken over`", async () => {
    await controller.handleLiveStart(startCommand());
    await controller.handleLiveStart(startCommand({ sessionId: "sess-b", commandId: "c2", userId: "u2", userName: "Bob" }));
    const before = published.length;
    const refusal = controller.handleLiveStart(startCommand({ sessionId: "sess-c", commandId: "c3", userId: "u3", userName: "Cid" }));
    await expect(refusal).rejects.toThrow(new RegExp(`^${LIVE_MIC_START_CAP_REACHED_ERROR} \\(2\\)$`));
    // The refusal re-publishes the current state (before the ack) so the api can answer 409 with who is on air.
    expect(published.slice(before).map((p) => p.sessions.map((s) => s.sessionId))).toEqual([["sess-1", "sess-b"]]);
    expect(mixer.sources.size).toBe(2);

    // The same user is never refused: their own session is replaced, so the count stays at the cap.
    await controller.handleLiveStart(startCommand({ sessionId: "sess-b2", commandId: "c4", userId: "u2", userName: "Bob" }));
    expect(controller.snapshot().sessions.map((s) => s.sessionId)).toEqual(["sess-1", "sess-b2"]);

    // A replaceSessionId that is not on air does not make room.
    await expect(
      controller.handleLiveStart(startCommand({ sessionId: "sess-c", commandId: "c5", userId: "u3", replaceSessionId: "nope" })),
    ).rejects.toThrow(LIVE_MIC_START_CAP_REACHED_ERROR);

    await controller.handleLiveStart(
      startCommand({ sessionId: "sess-c", commandId: "c6", userId: "u3", userName: "Cid", replaceSessionId: "sess-1" }),
    );
    expect(server.ended.at(-1)).toEqual({ sessionId: "sess-1", reason: "taken over", code: LIVE_MIC_CLOSE_CODES.sessionEnded });
    expect(controller.snapshot().sessions.map((s) => s.sessionId)).toEqual(["sess-b2", "sess-c"]);
  });

  it("an `ending` session does not count toward the cap", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.audio("sess-1", chunk(1_000));
    await controller.handleLiveStart(startCommand({ sessionId: "sess-b", commandId: "c2", userId: "u2" }));
    await controller.handleLiveStop({ commandId: "c3", sessionId: "sess-1" });
    expect(controller.snapshot().sessions.map((s) => s.state)).toEqual(["ending", "connecting"]);
    await controller.handleLiveStart(startCommand({ sessionId: "sess-c", commandId: "c4", userId: "u3" }));
    expect(controller.onAirCount).toBe(2);
  });

  it("one presenter's draining tail does not hold back another presenter's new session", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.audio("sess-1", chunk(1_500));
    const alice = [...mixer.sources][0]!;
    vi.advanceTimersByTime(600);
    expect(alice.getFrame()).not.toBeNull();
    controller.bye("sess-1"); // Alice's tail is draining

    await controller.handleLiveStart(startCommand({ sessionId: "sess-b", commandId: "c2", userId: "u2", userName: "Bob" }));
    controller.attach("sess-b", "opus-webm");
    const bob = [...mixer.sources].find((s) => s !== alice)!;
    controller.audio("sess-b", chunk(1_000));
    vi.advanceTimersByTime(600);
    // Both play in the same tick: Bob does not wait for Alice's tail (unlike a new session of Alice herself).
    expect(alice.getFrame()).not.toBeNull();
    expect(bob.getFrame()).not.toBeNull();
    // Alice's ending session is still published until her tail has drained.
    expect(controller.snapshot().sessions.map((s) => [s.sessionId, s.state])).toEqual([
      ["sess-1", "ending"],
      ["sess-b", "live"],
    ]);
  });

  it("publishes live.levels talking flags on change only, and an empty list once the last session is gone", async () => {
    await controller.handleLiveStart(startCommand());
    await controller.handleLiveStart(startCommand({ sessionId: "sess-b", commandId: "c2", userId: "u2", userName: "Bob" }));
    controller.attach("sess-1", "opus-webm");
    controller.attach("sess-b", "opus-webm");
    controller.audio("sess-1", chunk(2_000, 0.5)); // Alice talks (-6 dBFS)
    controller.audio("sess-b", chunk(2_000, 0.001)); // Bob's open mic is quiet (-60 dBFS)
    const [alice, bob] = [...mixer.sources];
    vi.advanceTimersByTime(600);
    for (let i = 0; i < 5; i++) {
      alice!.getFrame();
      bob!.getFrame();
    }
    controller.tickLevels();
    expect(levels.at(-1)).toEqual({
      sessions: [
        { sessionId: "sess-1", userId: "u1", talking: true },
        { sessionId: "sess-b", userId: "u2", talking: false },
      ],
    });
    expect(LiveLevelsStatusSchema.parse({ ts: new Date().toISOString(), ...levels.at(-1)! })).toBeTruthy();
    const count = levels.length;
    controller.tickLevels(); // nothing played since, but within the hold: unchanged -> not re-published
    expect(levels.length).toBe(count);
    vi.advanceTimersByTime(1_500); // past the hold with nothing played: Alice stops talking
    expect(levels.at(-1)!.sessions.map((l) => l.talking)).toEqual([false, false]);

    await controller.handleLiveStop({ commandId: "c3", sessionId: "sess-1" });
    await controller.handleLiveStop({ commandId: "c4", sessionId: "sess-b" });
    controller.shutdown();
    controller.tickLevels();
    expect(levels.at(-1)).toEqual({ sessions: [] });
  });

  it("treats a duplicate live.start for the active session as a no-op", async () => {
    await controller.handleLiveStart(startCommand());
    const count = published.length;
    await controller.handleLiveStart(startCommand());
    expect(published.length).toBe(count);
  });

  it("refuses to restart a session id that already ended (late or redelivered live.start)", async () => {
    await controller.handleLiveStart(startCommand());
    await controller.handleLiveStop({ commandId: "c2", sessionId: "sess-1" });
    await flushMicrotasks();
    await expect(controller.handleLiveStart(startCommand())).rejects.toThrow("already ended");
    expect(primary(controller.snapshot())).toBeNull();
    expect(mixer.sources.size).toBe(0);
  });

  it("stops via live.stop (4008 `stopped`) and via client bye (1000)", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    await controller.handleLiveStop({ commandId: "c2", sessionId: "sess-1" });
    expect(server.ended[0]).toEqual({ sessionId: "sess-1", reason: "stopped", code: LIVE_MIC_CLOSE_CODES.sessionEnded });
    await flushMicrotasks();
    expect(primary(controller.snapshot())).toBeNull();

    await controller.handleLiveStart(startCommand({ sessionId: "sess-2" }));
    controller.attach("sess-2", "opus-webm");
    controller.bye("sess-2");
    expect(server.ended[1]).toEqual({ sessionId: "sess-2", reason: "stopped", code: LIVE_MIC_CLOSE_CODES.normal });
  });

  it("drains buffered audio on stop before unmounting, then publishes the end", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.audio("sess-1", chunk(2_000));
    const source = [...mixer.sources][0]!;
    expect(source.getFrame()).toBeNull(); // holding
    vi.advanceTimersByTime(600);
    expect(source.getFrame()).not.toBeNull(); // the 600 ms hold is over

    await controller.handleLiveStop({ commandId: "c2", sessionId: "sess-1" });
    expect(state()).toBe("ending");
    let frames = 0;
    while (source.getFrame()) frames += 1;
    // Everything that was buffered still plays.
    expect(frames).toBe(99);
    await flushMicrotasks();
    expect(mixer.sources.size).toBe(0);
    expect(primary(controller.snapshot())).toBeNull();
  });

  it("a quick restart plays the previous session's tail out completely and starts the new one right after it", async () => {
    // Regression (e2e scenario 6): a stop immediately followed by a new start used to fade the previous
    // session out within one frame, losing the last ~180 ms of what the presenter said before stopping.
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.audio("sess-1", chunk(1_500)); // a normal tail: one 250 ms chunk on top of the hold (+ jitter), < 2 s
    const old = [...mixer.sources][0]!;
    vi.advanceTimersByTime(600);
    expect(old.getFrame()).not.toBeNull();
    controller.bye("sess-1");
    await controller.handleLiveStart(startCommand({ sessionId: "sess-2" }));
    controller.attach("sess-2", "opus-webm");
    const next = [...mixer.sources].find((s) => s !== old)!;
    controller.audio("sess-2", chunk(2_000));
    vi.advanceTimersByTime(600); // the new session is already past its hold

    // Mixer order: the old source is ticked first. Every remaining old frame plays and the new one stays silent;
    // it starts (faded in) on the tick of the old tail's final, faded-out frame -- a one-frame crossfade.
    let oldFrames = 1;
    let newStarted = false;
    for (let tick = 0; tick < 200 && !newStarted; tick++) {
      const o = old.getFrame();
      const n = next.getFrame();
      if (o) oldFrames += 1;
      if (n) {
        newStarted = true;
        expect(old.getFrame()).toBeNull(); // nothing of the old tail remains once the new session plays
      } else {
        expect(o).not.toBeNull(); // no silent tick between the two
      }
    }
    expect(newStarted).toBe(true);
    expect(oldFrames).toBe(75);
    await flushMicrotasks();
    expect(mixer.sources.has(old)).toBe(false);
    expect(primary(controller.snapshot())?.sessionId).toBe("sess-2");
  });

  it("a new session fades out a previous session's unusually long backlog instead of waiting for it", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.audio("sess-1", chunk(4_000)); // 4 s buffered (> 2 s): a stall backlog
    const old = [...mixer.sources][0]!;
    vi.advanceTimersByTime(600);
    expect(old.getFrame()).not.toBeNull();
    await controller.handleLiveStop({ commandId: "c2", sessionId: "sess-1" });
    await controller.handleLiveStart(startCommand({ sessionId: "sess-2" }));
    // The old source plays exactly one more frame, faded to silence, then is gone.
    const last = old.getFrame();
    expect(last).not.toBeNull();
    expect(Math.abs(last![last!.length - 1]!)).toBeLessThan(0.001);
    expect(old.getFrame()).toBeNull();
    await flushMicrotasks();
    expect(mixer.sources.has(old)).toBe(false);
    expect(primary(controller.snapshot())?.sessionId).toBe("sess-2");
  });

  it("spawns a decoder per attached socket in the announced format, and ends it when the socket drops", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-ogg");
    expect(decoders.map((d) => d.options.format)).toEqual(["opus-ogg"]);
    controller.audio("sess-1", chunk(100));
    expect(decoders[0]!.stats.chunksIn).toBe(1);
    controller.dropped("sess-1", "closed (1006)");
    expect(decoders[0]!.ended).toBe(true); // what it received still decodes and plays out
    controller.attach("sess-1", "opus-webm");
    expect(decoders.map((d) => d.options.format)).toEqual(["opus-ogg", "opus-webm"]);
  });

  it("closes the socket with 4500 when its decoder dies and waits for the reconnect (grace keeps running)", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.audio("sess-1", chunk(100));
    decoders[0]!.crash();
    expect(server.closedSockets).toEqual([{ sessionId: "sess-1", code: LIVE_MIC_CLOSE_CODES.encoderError, reason: "encoder error" }]);
    expect(state()).toBe("reconnecting");
    // The client reconnects at once; audio on the new socket cancels the grace.
    controller.attach("sess-1", "opus-webm");
    controller.audio("sess-1", chunk(100));
    vi.advanceTimersByTime(30_000);
    expect(state()).toBe("live");
    expect(server.ended).toEqual([]);
    // An ended decoder exiting later is not a failure.
    controller.dropped("sess-1", "closed (1006)");
    expect(server.closedSockets.length).toBe(1);
  });

  it("ends a session whose chunks never decode: the 4500 reconnect loop does not cancel the grace", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    // Every connection delivers a chunk that passes the container check, and its decoder dies without output.
    for (let i = 0; i < 9; i++) {
      decoders[i]!.hold(); // nothing is ever decoded
      controller.audio("sess-1", chunk(2_000));
      decoders[i]!.crash();
      expect(state()).toBe("reconnecting");
      expect(server.ended).toEqual([]);
      vi.advanceTimersByTime(2_000);
      controller.attach("sess-1", "opus-webm"); // the client reconnects at once after 4500
      expect(state()).toBe("live");
    }
    expect(server.closedSockets.length).toBe(9);
    vi.advanceTimersByTime(2_000); // 20 s after the first failure
    expect(server.ended).toEqual([{ sessionId: "sess-1", reason: "reconnect timeout", code: LIVE_MIC_CLOSE_CODES.sessionEnded }]);
  });

  it("a chunk that arrives after the drop, or decodes only after it, does not cancel the grace", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.dropped("sess-1", "closed (1006)");
    controller.attach("sess-1", "opus-webm");
    decoders[1]!.hold();
    controller.audio("sess-1", chunk(2_000));
    controller.dropped("sess-1", "closed (1006)"); // the socket is gone before its chunk decoded
    decoders[1]!.finish();
    vi.advanceTimersByTime(20_000);
    expect(server.ended.map((e) => e.reason)).toEqual(["reconnect timeout"]);
  });

  it("drain waits for the chunk still being decoded at stop before unmounting", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.audio("sess-1", chunk(1_000));
    const source = [...mixer.sources][0]! as MicSource;
    vi.advanceTimersByTime(600);
    decoders[0]!.hold();
    controller.audio("sess-1", chunk(240)); // the final chunk (<= one 250 ms timeslice), flushed just before bye
    controller.bye("sess-1");
    // The drain deadline allows for the buffered audio plus one chunk still being decoded.
    vi.advanceTimersByTime(2_000);
    expect(mixer.sources.has(source)).toBe(true);
    decoders[0]!.finish();
    let frames = 0;
    while (source.getFrame()) frames += 1;
    expect(frames).toBe(62);
    await flushMicrotasks();
    expect(mixer.sources.size).toBe(0);
  });

  it("micPlayoutLagMs: 0 without a session, the live session's lag while on air, the draining tail after bye", async () => {
    expect(controller.micPlayoutLagMs()).toBe(0);
    await controller.handleLiveStart(startCommand());
    expect(controller.micPlayoutLagMs()).toBe(0); // connecting: nothing captured has reached the encoder
    controller.attach("sess-1", "opus-webm");
    controller.audio("sess-1", chunk(250));
    const source = [...mixer.sources][0]! as MicSource;
    expect(controller.micPlayoutLagMs()).toBe(600 + 250); // the hold still to run + the buffered chunk
    vi.advanceTimersByTime(600);
    expect(source.getFrame()).not.toBeNull();
    vi.advanceTimersByTime(100);
    // 230 ms buffered + the 700 ms recorded since the chunk arrived (still in the browser or on the way).
    expect(controller.micPlayoutLagMs()).toBeCloseTo(230 + 700, 5);
    controller.bye("sess-1");
    // Draining: only the buffered tail is left to play.
    expect(controller.micPlayoutLagMs()).toBeCloseTo(230, 5);
    while (source.getFrame());
    await flushMicrotasks();
    expect(mixer.sources.size).toBe(0);
    expect(controller.micPlayoutLagMs()).toBe(0);
  });

  it("applies and publishes music volume changes", async () => {
    controller.handleSetMusicVolume({ commandId: "c3", volume: 0.6 });
    expect(mixer.musicVolume).toBe(0.6);
    expect(published.at(-1)).toEqual({ sessions: [], musicVolume: 0.6 });
  });

  it("reports stats for the session's socket", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", "opus-webm");
    controller.audio("sess-1", chunk(20, 0.5));
    const stats = controller.stats("sess-1")!;
    expect(stats.state).toBe("live");
    expect(stats.bufferMs).toBe(20);
    expect(stats.targetMs).toBe(600);
    expect(stats.underruns).toBe(0);
    expect(stats.levelDb).toBeCloseTo(-6.02, 1);
    expect(controller.stats("sess-1")!.levelDb).toBe(-100); // peak since the previous stats
  });
});
