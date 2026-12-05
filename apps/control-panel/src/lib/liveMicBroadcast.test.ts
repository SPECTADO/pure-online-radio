import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIVE_MIC_BYE_CLOSE_TIMEOUT_MS,
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_RECONNECT_GRACE_MS,
  decodeMicFrame,
} from "@spectado/shared-types";
import { LIVE_MIC_LINK_SILENCE_TIMEOUT_MS, LiveMicLink, type LiveMicLinkOptions } from "./liveMicBroadcast";

/** Minimal stand-in for the browser WebSocket: records what the link sends and lets the test drive events. */
class FakeSocket {
  readyState = 0;
  bufferedAmount = 0;
  binaryType = "blob";
  sent: Array<string | ArrayBuffer> = [];
  closedWith: number | undefined | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== 1) throw new Error("not open");
    this.sent.push(data);
  }
  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
  }

  // --- test drivers ---
  serverOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  serverSend(message: object): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  texts(): Array<Record<string, unknown>> {
    return this.sent.filter((m): m is string => typeof m === "string").map((m) => JSON.parse(m));
  }
  frames() {
    return this.sent.filter((m): m is ArrayBuffer => m instanceof ArrayBuffer).map((m) => decodeMicFrame(m)!);
  }
}

function setup(overrides: Partial<LiveMicLinkOptions> = {}) {
  const sockets: FakeSocket[] = [];
  const events = {
    ready: vi.fn(),
    reconnecting: vi.fn(),
    stats: vi.fn(),
    ending: vi.fn(),
    backpressure: vi.fn(),
    terminal: vi.fn(),
  };
  const link = new LiveMicLink({
    url: "ws://panel.test/live-mic/s1",
    token: "secret-token",
    sampleRate: 48_000,
    onReady: events.ready,
    onReconnecting: events.reconnecting,
    onStats: events.stats,
    onEnding: events.ending,
    onBackpressure: events.backpressure,
    onTerminal: events.terminal,
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    ...overrides,
  });
  const last = () => sockets[sockets.length - 1]!;
  const handshake = () => {
    last().serverOpen();
    last().serverSend({ type: "ready" });
  };
  return { link, sockets, events, last, handshake };
}

const frame = (value = 1) => new Int16Array(960).fill(value);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("LiveMicLink handshake", () => {
  it("sends hello with the token in the message (never the URL) and reports ready only after `ready`", () => {
    const { link, last, events } = setup();
    link.connect();
    expect(last().url).toBe("ws://panel.test/live-mic/s1");
    expect(last().binaryType).toBe("arraybuffer");

    last().serverOpen();
    expect(last().texts()).toEqual([{ type: "hello", v: 2, token: "secret-token", sampleRate: 48_000 }]);
    expect(events.ready).not.toHaveBeenCalled();
    expect(link.isReady).toBe(false);

    last().serverSend({ type: "ready" });
    expect(events.ready).toHaveBeenCalledTimes(1);
    expect(link.isReady).toBe(true);
  });

  it("queues audio captured before ready and sends it, in order, right after ready", () => {
    const { link, last, handshake } = setup();
    link.connect();
    link.pushFrame(frame(1));
    link.pushFrame(frame(2));
    last().serverOpen();
    expect(last().frames()).toHaveLength(0); // nothing before `ready`
    last().serverSend({ type: "ready" });
    link.pushFrame(frame(7));
    const frames = last().frames();
    expect(frames.map((f) => f.seq)).toEqual([0, 1, 2]);
    expect(frames.map((f) => f.pcm[0])).toEqual([1, 2, 7]);
  });

  it("forwards stats and ending messages and ignores garbage", () => {
    const { link, last, handshake, events } = setup();
    link.connect();
    handshake();
    last().onmessage?.({ data: "not json" });
    last().serverSend({ type: "stats", state: "live", bufferMs: 240, targetMs: 250, levelDb: -18, underruns: 0 });
    last().serverSend({ type: "ending", reason: "taken over" });
    expect(events.stats).toHaveBeenCalledWith(expect.objectContaining({ bufferMs: 240 }));
    expect(events.ending).toHaveBeenCalledWith({ type: "ending", reason: "taken over" });
  });
});

describe("LiveMicLink backpressure", () => {
  it("drops frames while more than ~1 s of audio is buffered, keeping seq contiguous across the gap", () => {
    const { link, last, handshake, events } = setup();
    link.connect();
    handshake();
    link.pushFrame(frame()); // seq 0 sent
    last().bufferedAmount = 48_000 * 2 + 1; // just over 1 s of 48 kHz s16 mono
    link.pushFrame(frame()); // seq 1 dropped
    expect(events.backpressure).toHaveBeenCalledTimes(1);
    last().bufferedAmount = 0;
    link.pushFrame(frame()); // seq 2 sent
    expect(last().frames().map((f) => f.seq)).toEqual([0, 2]);
  });
});

describe("LiveMicLink reconnect", () => {
  it("reconnects at once after an unexpected close, reusing the token, and reports reconnecting", () => {
    const { link, sockets, last, handshake, events } = setup();
    link.connect();
    handshake();
    last().serverClose(1006);
    expect(events.reconnecting).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(1);

    vi.advanceTimersByTime(0); // the first retry is immediate
    expect(sockets).toHaveLength(2);
    handshake();
    expect(last().texts()[0]).toMatchObject({ type: "hello", token: "secret-token" });
    expect(events.ready).toHaveBeenCalledTimes(2);
    expect(events.terminal).not.toHaveBeenCalled();
  });

  it("retries at once, then backs off 250 -> 500 -> 1000 -> 2000 -> 2000 ms between failed attempts", () => {
    const { link, sockets, last } = setup();
    link.connect();
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      last().serverClose(1006);
      const before = sockets.length;
      let waited = 0;
      vi.advanceTimersByTime(0);
      while (sockets.length === before) {
        vi.advanceTimersByTime(10);
        waited += 10;
      }
      delays.push(waited);
    }
    expect(delays).toEqual([0, 250, 500, 1000, 2000, 2000]);
  });

  it("replays the audio captured while reconnecting after the next ready, keeping at most ~1 s", () => {
    const { link, last, handshake } = setup();
    link.connect();
    handshake();
    link.pushFrame(frame()); // seq 0, sent
    last().serverClose(1006);
    for (let i = 0; i < 3; i++) link.pushFrame(frame()); // seq 1..3 while reconnecting
    vi.advanceTimersByTime(0);
    handshake();
    expect(last().frames().map((f) => f.seq)).toEqual([1, 2, 3]);

    // A long outage: only the newest 50 frames (1 s) are kept; the gap before them is visible as a seq jump.
    last().serverClose(1006);
    for (let i = 0; i < 80; i++) link.pushFrame(frame()); // seq 4..83
    vi.advanceTimersByTime(0);
    handshake();
    const seqs = last().frames().map((f) => f.seq);
    expect(seqs).toHaveLength(50);
    expect(seqs[0]).toBe(34);
    expect(seqs.at(-1)).toBe(83);
  });

  it("queues nothing once closed", () => {
    const { link, last, handshake } = setup();
    link.connect();
    handshake();
    const socket = last();
    link.close();
    link.pushFrame(frame());
    expect(socket.frames()).toHaveLength(0);
  });

  it.each([LIVE_MIC_CLOSE_CODES.unauthorized, LIVE_MIC_CLOSE_CODES.sessionEnded, LIVE_MIC_CLOSE_CODES.replaced])(
    "gives up immediately on terminal close code %i",
    (code) => {
      const { link, sockets, last, handshake, events } = setup();
      link.connect();
      handshake();
      last().serverClose(code);
      vi.advanceTimersByTime(10_000);
      expect(events.terminal).toHaveBeenCalledWith(code);
      expect(events.reconnecting).not.toHaveBeenCalled();
      expect(sockets).toHaveLength(1);
    },
  );

  it("gives up after the reconnect grace when the server stays unreachable", () => {
    const { link, last, handshake, events } = setup();
    link.connect();
    handshake();
    last().serverClose(1006);
    for (let t = 0; t < LIVE_MIC_RECONNECT_GRACE_MS + 5_000 && !events.terminal.mock.calls.length; t += 50) {
      vi.advanceTimersByTime(50);
      const s = last();
      if (s.readyState === 0 && s.onclose) s.serverClose(1006);
    }
    expect(events.terminal).toHaveBeenCalledWith(null);
    const callsAfterGiveUp = events.terminal.mock.calls.length;
    vi.advanceTimersByTime(30_000);
    expect(events.terminal.mock.calls.length).toBe(callsAfterGiveUp);
  });

  it("treats a ready socket that goes silent (half-open) as dropped and replaces it", () => {
    const { link, sockets, last, handshake, events } = setup();
    link.connect();
    handshake();
    const dead = last();
    vi.advanceTimersByTime(LIVE_MIC_LINK_SILENCE_TIMEOUT_MS);
    expect(dead.closedWith).not.toBeNull();
    expect(dead.onclose).toBeNull();
    expect(events.reconnecting).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(250);
    expect(sockets).toHaveLength(2);
  });

  it("keeps a socket that receives regular stats", () => {
    const { link, sockets, last, handshake } = setup();
    link.connect();
    handshake();
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(500);
      last().serverSend({ type: "stats", state: "live", bufferMs: 0, targetMs: 250, levelDb: -100, underruns: 0 });
    }
    expect(sockets).toHaveLength(1);
  });

  it("replaces a connection attempt that never opens", () => {
    const { link, sockets } = setup();
    link.connect();
    vi.advanceTimersByTime(LIVE_MIC_LINK_SILENCE_TIMEOUT_MS + 250);
    expect(sockets).toHaveLength(2);
  });
});

describe("LiveMicLink stop", () => {
  it("bye: sends bye after the last frame, resolves true on the server's close and never reconnects", async () => {
    const { link, sockets, last, handshake, events } = setup();
    link.connect();
    handshake();
    link.pushFrame(frame(3));
    const done = link.bye();
    const sent = last().sent;
    expect(sent[sent.length - 1]).toBe(JSON.stringify({ type: "bye" }));
    expect(sent[sent.length - 2]).toBeInstanceOf(ArrayBuffer);
    last().serverClose(LIVE_MIC_CLOSE_CODES.normal);
    await expect(done).resolves.toBe(true);
    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(1);
    expect(events.terminal).not.toHaveBeenCalled();
    expect(events.reconnecting).not.toHaveBeenCalled();
  });

  it("bye: resolves false and closes the socket when the server does not close in time", async () => {
    const { link, last, handshake } = setup();
    link.connect();
    handshake();
    const socket = last();
    const done = link.bye();
    vi.advanceTimersByTime(LIVE_MIC_BYE_CLOSE_TIMEOUT_MS);
    await expect(done).resolves.toBe(false);
    expect(socket.closedWith).not.toBeNull();
  });

  it("bye: resolves false at once when not connected", async () => {
    const { link } = setup();
    link.connect();
    await expect(link.bye()).resolves.toBe(false);
  });

  it("byeNow: queues bye then a normal close, and reports whether the encoder was told", () => {
    const ready = setup();
    ready.link.connect();
    ready.handshake();
    expect(ready.link.byeNow()).toBe(true);
    expect(ready.last().texts().pop()).toEqual({ type: "bye" });
    expect(ready.last().closedWith).toBe(LIVE_MIC_CLOSE_CODES.normal);

    const pending = setup();
    pending.link.connect();
    expect(pending.link.byeNow()).toBe(false);
    expect(pending.last().closedWith).toBeUndefined();
  });

  it("close: stops audio and retries", () => {
    const { link, sockets, last, handshake } = setup();
    link.connect();
    handshake();
    link.close();
    link.pushFrame(frame());
    expect(last().frames()).toHaveLength(0);
    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(1);
  });
});
