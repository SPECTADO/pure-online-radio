import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_START_ALREADY_ACTIVE_ERROR,
  LiveStateStatusSchema,
  type LiveStartCommand,
  type LiveStateSnapshot,
} from "@spectado/shared-types";
import { LiveMicController, type MicMixer, type MicSocketServer } from "./liveMicController.js";
import type { Source } from "../core/types.js";
import { capturingLogger } from "../__tests__/helpers.js";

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
  endSession(sessionId: string, reason: string, code?: number): void {
    this.ended.push({ sessionId, reason, code });
  }
}

function startCommand(overrides: Partial<LiveStartCommand> = {}): LiveStartCommand {
  return {
    commandId: "c1",
    sessionId: "sess-1",
    token: TOKEN,
    expiresAt: new Date(T0 + 6 * 3600_000).toISOString(),
    userId: "u1",
    userName: "Alice",
    musicVolume: 0.25,
    takeOver: false,
    ...overrides,
  };
}

const flushMicrotasks = () => Promise.resolve().then(() => Promise.resolve());

describe("LiveMicController", () => {
  let mixer: FakeMixer;
  let server: FakeServer;
  let published: LiveStateSnapshot[];
  let lines: string[];
  let controller: LiveMicController;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    mixer = new FakeMixer();
    server = new FakeServer();
    published = [];
    const captured = capturingLogger();
    lines = captured.lines;
    controller = new LiveMicController({
      mixer,
      server,
      publishState: (s) => published.push(structuredClone(s)),
      logger: captured.logger,
    });
  });

  afterEach(() => {
    controller.shutdown();
    vi.useRealTimers();
  });

  const state = () => controller.snapshot().session?.state ?? null;

  it("authorizes a session as `connecting`, mounts its source without audio, and publishes it", async () => {
    await controller.handleLiveStart(startCommand());
    const snap = controller.snapshot();
    expect(snap).toEqual({
      session: {
        sessionId: "sess-1",
        userId: "u1",
        userName: "Alice",
        startedAt: new Date(T0).toISOString(),
        expiresAt: new Date(T0 + 6 * 3600_000).toISOString(),
        state: "connecting",
      },
      musicVolume: 0.25,
    });
    expect(published.at(-1)).toEqual(snap);
    expect(LiveStateStatusSchema.parse({ ts: new Date().toISOString(), ...snap })).toBeTruthy();
    expect(mixer.musicVolume).toBe(0.25);
    expect(mixer.sources.size).toBe(1);
    // Mounted but silent: nothing for the mixer to duck on.
    expect([...mixer.sources][0]!.getFrame()).toBeNull();
  });

  it("checks the token on hello and never logs it", async () => {
    await controller.handleLiveStart(startCommand());
    expect(controller.authorize("sess-1", "wrong")).toBe("unauthorized");
    expect(controller.authorize("other", TOKEN)).toBe("unauthorized");
    expect(controller.authorize("sess-1", TOKEN)).toBe("ok");
    controller.attach("sess-1", 48_000);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });

  it("goes connecting -> live -> reconnecting -> live, publishing every change", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", 48_000);
    expect(state()).toBe("live");
    controller.dropped("sess-1", "closed (1006)");
    expect(state()).toBe("reconnecting");
    vi.advanceTimersByTime(19_000);
    expect(state()).toBe("reconnecting");
    controller.attach("sess-1", 48_000);
    expect(state()).toBe("live");
    controller.audio("sess-1", 0, new Int16Array(960)); // audio flowing again cancels the grace timer
    vi.advanceTimersByTime(60_000);
    expect(state()).toBe("live");
    expect(published.map((p) => p.session?.state)).toEqual(["connecting", "live", "reconnecting", "live"]);
  });

  it("ends a session whose socket keeps reconnecting without ever sending audio, 20 s after the first drop", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", 48_000);
    // The server's no-audio watchdog drops the socket every ~5 s; the client reconnects at once each time.
    for (let i = 0; i < 3; i++) {
      controller.dropped("sess-1", "no audio");
      expect(state()).toBe("reconnecting");
      vi.advanceTimersByTime(100);
      expect(controller.authorize("sess-1", TOKEN)).toBe("ok");
      controller.attach("sess-1", 48_000);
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
    controller.attach("sess-1", 48_000);
    controller.dropped("sess-1", "no audio");
    vi.advanceTimersByTime(18_000);
    controller.attach("sess-1", 48_000);
    vi.advanceTimersByTime(2_000);
    expect(server.ended.map((e) => e.reason)).toEqual(["reconnect timeout"]);
  });

  it("ends a session that does not reconnect within the 20 s grace", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", 48_000);
    controller.dropped("sess-1", "no audio");
    vi.advanceTimersByTime(20_000);
    expect(server.ended).toEqual([{ sessionId: "sess-1", reason: "reconnect timeout", code: LIVE_MIC_CLOSE_CODES.sessionEnded }]);
    await flushMicrotasks();
    expect(controller.snapshot().session).toBeNull();
    expect(mixer.sources.size).toBe(0);
    expect(published.map((p) => p.session?.state ?? null)).toEqual(["connecting", "live", "reconnecting", "ending", null]);
    expect(controller.authorize("sess-1", TOKEN)).toBe("ended");
  });

  it("ends a session that never connects after 30 s (connect timeout)", async () => {
    await controller.handleLiveStart(startCommand());
    vi.advanceTimersByTime(29_999);
    expect(state()).toBe("connecting");
    vi.advanceTimersByTime(1);
    expect(server.ended[0]?.reason).toBe("connect timeout");
    await flushMicrotasks();
    expect(controller.snapshot().session).toBeNull();
  });

  it("ends the session at its expiresAt", async () => {
    await controller.handleLiveStart(startCommand({ expiresAt: new Date(T0 + 60_000).toISOString() }));
    controller.attach("sess-1", 48_000);
    vi.advanceTimersByTime(59_999);
    expect(state()).toBe("live");
    vi.advanceTimersByTime(1);
    expect(server.ended[0]).toEqual({ sessionId: "sess-1", reason: "expired", code: LIVE_MIC_CLOSE_CODES.sessionEnded });
  });

  it("rejects an already-expired start", async () => {
    await expect(controller.handleLiveStart(startCommand({ expiresAt: new Date(T0 - 1).toISOString() }))).rejects.toThrow(
      /expired/,
    );
    expect(controller.snapshot().session).toBeNull();
  });

  it("rejects a second session unless takeOver is set; takeOver ends the old one with `taken over`", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", 48_000);
    const before = published.length;
    const refusal = controller.handleLiveStart(startCommand({ sessionId: "sess-2", userName: "Bob" }));
    await expect(refusal).rejects.toThrow(new RegExp(`^${LIVE_MIC_START_ALREADY_ACTIVE_ERROR} \\(sess-1, Alice\\)$`));
    // The refusal re-publishes the current state (before the ack) so the api can answer 409 with who is on air.
    expect(published.slice(before).map((p) => p.session?.sessionId)).toEqual(["sess-1"]);
    expect(controller.snapshot().session?.sessionId).toBe("sess-1");

    await controller.handleLiveStart(startCommand({ sessionId: "sess-2", userName: "Bob", takeOver: true }));
    expect(server.ended).toEqual([{ sessionId: "sess-1", reason: "taken over", code: LIVE_MIC_CLOSE_CODES.sessionEnded }]);
    expect(controller.snapshot().session).toMatchObject({ sessionId: "sess-2", userName: "Bob", state: "connecting" });
    await flushMicrotasks();
    // The old (silent) session's source is gone; the new one is mounted.
    expect(mixer.sources.size).toBe(1);
    // The taken-over browser is told its session ended (terminal 4008), not that its token is bad.
    expect(controller.authorize("sess-1", TOKEN)).toBe("ended");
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
    expect(controller.snapshot().session).toBeNull();
    expect(mixer.sources.size).toBe(0);
  });

  it("stops via live.stop (4008 `stopped`) and via client bye (1000)", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", 48_000);
    await controller.handleLiveStop({ commandId: "c2", sessionId: "sess-1" });
    expect(server.ended[0]).toEqual({ sessionId: "sess-1", reason: "stopped", code: LIVE_MIC_CLOSE_CODES.sessionEnded });
    await flushMicrotasks();
    expect(controller.snapshot().session).toBeNull();

    await controller.handleLiveStart(startCommand({ sessionId: "sess-2" }));
    controller.attach("sess-2", 48_000);
    controller.bye("sess-2");
    expect(server.ended[1]).toEqual({ sessionId: "sess-2", reason: "stopped", code: LIVE_MIC_CLOSE_CODES.normal });
  });

  it("drains buffered audio on stop before unmounting, then publishes the end", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", 48_000);
    const pcm = new Int16Array(960).fill(8000);
    for (let seq = 0; seq < 20; seq++) controller.audio("sess-1", seq, pcm); // 400 ms buffered
    const source = [...mixer.sources][0]!;
    expect(source.getFrame()).not.toBeNull(); // over the 250 ms start threshold

    await controller.handleLiveStop({ commandId: "c2", sessionId: "sess-1" });
    expect(state()).toBe("ending");
    let frames = 0;
    while (source.getFrame()) frames += 1;
    // Everything that was buffered still plays: 19 frames, plus one mostly-padding frame when the drift
    // ratio left a sample or two of fractional remainder.
    expect(frames).toBeGreaterThanOrEqual(19);
    expect(frames).toBeLessThanOrEqual(20);
    await flushMicrotasks();
    expect(mixer.sources.size).toBe(0);
    expect(controller.snapshot().session).toBeNull();
  });

  it("a quick restart plays the previous session's tail out completely and starts the new one right after it", async () => {
    // Regression (e2e scenario 6): a stop immediately followed by a new start used to fade the previous
    // session out within one frame, losing the last ~180 ms of what the presenter said before stopping.
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", 48_000);
    const pcm = new Int16Array(960).fill(8000);
    for (let seq = 0; seq < 15; seq++) controller.audio("sess-1", seq, pcm); // 300 ms buffered
    const old = [...mixer.sources][0]!;
    expect(old.getFrame()).not.toBeNull();
    controller.bye("sess-1");
    await controller.handleLiveStart(startCommand({ sessionId: "sess-2" }));
    controller.attach("sess-2", 48_000);
    const next = [...mixer.sources].find((s) => s !== old)!;
    for (let seq = 0; seq < 20; seq++) controller.audio("sess-2", seq, pcm); // already past its start threshold

    // Mixer order: the old source is ticked first. Every remaining old frame plays and the new one stays silent;
    // it starts (faded in) on the tick of the old tail's final, faded-out frame -- a one-frame crossfade.
    let oldFrames = 1;
    let newStarted = false;
    for (let tick = 0; tick < 100 && !newStarted; tick++) {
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
    expect(oldFrames).toBeGreaterThanOrEqual(15);
    await flushMicrotasks();
    expect(mixer.sources.has(old)).toBe(false);
    expect(controller.snapshot().session?.sessionId).toBe("sess-2");
  });

  it("a new session fades out a previous session's unusually long backlog instead of waiting for it", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", 48_000);
    const pcm = new Int16Array(960).fill(8000);
    for (let seq = 0; seq < 75; seq++) controller.audio("sess-1", seq, pcm); // 1.5 s buffered (> 1 s)
    const old = [...mixer.sources][0]!;
    old.getFrame();
    await controller.handleLiveStop({ commandId: "c2", sessionId: "sess-1" });
    await controller.handleLiveStart(startCommand({ sessionId: "sess-2" }));
    // The old source plays exactly one more frame, faded to silence, then is gone.
    const last = old.getFrame();
    expect(last).not.toBeNull();
    expect(Math.abs(last![last!.length - 1]!)).toBeLessThan(0.001);
    expect(old.getFrame()).toBeNull();
    await flushMicrotasks();
    expect(mixer.sources.has(old)).toBe(false);
    expect(controller.snapshot().session?.sessionId).toBe("sess-2");
  });

  it("applies and publishes music volume changes", async () => {
    controller.handleSetMusicVolume({ commandId: "c3", volume: 0.6 });
    expect(mixer.musicVolume).toBe(0.6);
    expect(published.at(-1)).toEqual({ session: null, musicVolume: 0.6 });
  });

  it("reports stats for the session's socket", async () => {
    await controller.handleLiveStart(startCommand());
    controller.attach("sess-1", 48_000);
    controller.audio("sess-1", 0, new Int16Array(960).fill(16384));
    const stats = controller.stats("sess-1")!;
    expect(stats.state).toBe("live");
    expect(stats.bufferMs).toBe(20);
    expect(stats.targetMs).toBe(250);
    expect(stats.underruns).toBe(0);
    expect(stats.levelDb).toBeCloseTo(-6.02, 1);
    expect(controller.stats("sess-1")!.levelDb).toBe(-100); // peak since the previous stats
  });
});
