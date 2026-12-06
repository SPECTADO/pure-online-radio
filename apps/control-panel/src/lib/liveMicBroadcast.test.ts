import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIVE_MIC_BYE_CLOSE_TIMEOUT_MS,
  LIVE_MIC_CLIENT_WATERMARK_BYTES,
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_FLUSH_STOP_TIMEOUT_MS,
  LIVE_MIC_OPUS_BITRATE,
  LIVE_MIC_RECONNECT_GRACE_MS,
  LIVE_MIC_TIMESLICE_MS,
} from "@spectado/shared-types";
import {
  LIVE_MIC_LINK_SILENCE_TIMEOUT_MS,
  LiveMicLink,
  pickLiveMicFormat,
  type LiveMicLinkOptions,
  type LiveMicRecorder,
} from "./liveMicBroadcast";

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
  /** First byte of every binary chunk sent (the tests tag each chunk with it). */
  chunks(): number[] {
    return this.sent.filter((m): m is ArrayBuffer => m instanceof ArrayBuffer).map((m) => new Uint8Array(m)[0]!);
  }
}

/** Stand-in for MediaRecorder: the test emits chunks; `stop()` emits the final chunk (if set) and then `stop`. */
class FakeRecorder implements LiveMicRecorder {
  state: "inactive" | "recording" | "paused" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  timeslice: number | undefined;
  /** Tag of the chunk `stop()` flushes; null = the recorder hangs on stop (never fires `stop`). */
  finalChunk: number | null = 99;
  stopCalls = 0;

  constructor(
    readonly stream: MediaStream,
    readonly options: MediaRecorderOptions,
  ) {}
  start(timeslice?: number): void {
    this.timeslice = timeslice;
    this.state = "recording";
  }
  stop(): void {
    this.stopCalls++;
    if (this.state === "inactive") return;
    this.state = "inactive";
    if (this.finalChunk === null) return;
    this.emit(this.finalChunk);
    this.onstop?.();
  }
  emit(tag: number, size = 1000): void {
    const bytes = new Uint8Array(size);
    bytes[0] = tag;
    this.ondataavailable?.({ data: new Blob([bytes]) });
  }
}

function setup(overrides: Partial<LiveMicLinkOptions> = {}) {
  const sockets: FakeSocket[] = [];
  const recorders: FakeRecorder[] = [];
  const taps: Array<{ stream: MediaStream; release: ReturnType<typeof vi.fn> }> = [];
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
    format: "opus-webm",
    createTap: () => {
      const tap = { stream: { id: `tap-${taps.length}` } as unknown as MediaStream, release: vi.fn() };
      taps.push(tap);
      return tap;
    },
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
    createRecorder: (stream, options) => {
      const recorder = new FakeRecorder(stream, options);
      recorders.push(recorder);
      return recorder;
    },
    ...overrides,
  });
  const last = () => sockets[sockets.length - 1]!;
  const recorder = () => recorders[recorders.length - 1]!;
  const handshake = () => {
    last().serverOpen();
    last().serverSend({ type: "ready" });
  };
  return { link, sockets, recorders, taps, events, last, recorder, handshake };
}

/** Lets the link's Blob -> ArrayBuffer conversions (real promises) settle. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("pickLiveMicFormat", () => {
  it("prefers WebM Opus, then Ogg Opus, and reports none for a browser that records neither", () => {
    expect(pickLiveMicFormat(() => true)).toEqual({ format: "opus-webm", mimeType: "audio/webm;codecs=opus" });
    expect(pickLiveMicFormat((t) => t.startsWith("audio/ogg"))).toEqual({
      format: "opus-ogg",
      mimeType: "audio/ogg;codecs=opus",
    });
    expect(pickLiveMicFormat(() => false)).toBeNull();
    expect(
      pickLiveMicFormat(() => {
        throw new Error("unknown type");
      }),
    ).toBeNull();
  });
});

describe("LiveMicLink handshake", () => {
  it("sends hello with the token and format (never in the URL) and starts recording only after `ready`", () => {
    const { link, last, recorders, events } = setup();
    link.connect();
    expect(last().url).toBe("ws://panel.test/live-mic/s1");
    expect(last().binaryType).toBe("arraybuffer");

    last().serverOpen();
    expect(last().texts()).toEqual([{ type: "hello", v: 3, token: "secret-token", format: "opus-webm" }]);
    expect(recorders).toHaveLength(0);
    expect(events.ready).not.toHaveBeenCalled();

    last().serverSend({ type: "ready" });
    expect(recorders).toHaveLength(1);
    expect(recorders[0]!.options).toEqual({ mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: LIVE_MIC_OPUS_BITRATE });
    expect(recorders[0]!.timeslice).toBe(LIVE_MIC_TIMESLICE_MS);
    expect(events.ready).toHaveBeenCalledTimes(1);
    expect(link.isReady).toBe(true);
  });

  it("sends each recorder chunk as one binary message, in recording order", async () => {
    const { link, last, recorder, handshake } = setup();
    link.connect();
    handshake();
    recorder().emit(1);
    recorder().emit(2);
    recorder().emit(3);
    await settle();
    expect(last().chunks()).toEqual([1, 2, 3]);
    expect(link.chunksSent).toBe(3);
  });

  it("forwards stats and ending messages and ignores garbage", () => {
    const { link, last, handshake, events } = setup();
    link.connect();
    handshake();
    last().onmessage?.({ data: "not json" });
    last().serverSend({ type: "stats", state: "live", bufferMs: 2400, targetMs: 600, levelDb: -18, underruns: 0 });
    last().serverSend({ type: "ending", reason: "taken over" });
    expect(events.stats).toHaveBeenCalledWith(expect.objectContaining({ bufferMs: 2400 }));
    expect(events.ending).toHaveBeenCalledWith({ type: "ending", reason: "taken over" });
  });

  it("gives up with the error when the recorder cannot be created", () => {
    const { link, last, taps, events } = setup({
      createRecorder: () => {
        throw new Error("NotSupportedError");
      },
    });
    link.connect();
    last().serverOpen();
    last().serverSend({ type: "ready" });
    expect(events.terminal).toHaveBeenCalledWith(null, expect.objectContaining({ message: "NotSupportedError" }));
    expect(taps[0]!.release).toHaveBeenCalled();
    expect(last().closedWith).not.toBeNull();
    expect(events.ready).not.toHaveBeenCalled();
  });
});

describe("LiveMicLink backpressure", () => {
  it("reconnects with a fresh recorder instead of dropping a chunk when the send buffer is over the watermark", async () => {
    const { link, sockets, recorders, taps, last, handshake, events } = setup();
    link.connect();
    handshake();
    const first = last();
    recorders[0]!.emit(1);
    await settle();
    first.bufferedAmount = LIVE_MIC_CLIENT_WATERMARK_BYTES + 1;
    recorders[0]!.emit(2);
    await settle();
    expect(events.backpressure).toHaveBeenCalledTimes(1);
    expect(first.chunks()).toEqual([1]); // chunk 2 was not sent mid-stream
    expect(first.closedWith).not.toBeNull();
    expect(recorders[0]!.state).toBe("inactive");
    expect(taps[0]!.release).toHaveBeenCalled();
    expect(events.reconnecting).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(0); // immediate retry
    expect(sockets).toHaveLength(2);
    handshake();
    expect(recorders).toHaveLength(2);
    recorders[1]!.emit(3);
    recorders[0]!.emit(4); // a late chunk of the old recorder never reaches the new socket
    await settle();
    expect(last().chunks()).toEqual([3]);
  });
});

describe("LiveMicLink reconnect", () => {
  it("reconnects at once after an unexpected close with a fresh recorder and tap, reusing the token", async () => {
    const { link, sockets, recorders, taps, last, handshake, events } = setup();
    link.connect();
    handshake();
    last().serverClose(1006);
    expect(events.reconnecting).toHaveBeenCalledTimes(1);
    expect(recorders[0]!.state).toBe("inactive");
    expect(taps[0]!.release).toHaveBeenCalled();
    expect(sockets).toHaveLength(1);

    vi.advanceTimersByTime(0); // the first retry is immediate
    expect(sockets).toHaveLength(2);
    last().serverOpen();
    expect(recorders).toHaveLength(1); // not before `ready`
    last().serverSend({ type: "ready" });
    expect(last().texts()[0]).toMatchObject({ type: "hello", token: "secret-token" });
    expect(recorders).toHaveLength(2);
    expect(recorders[1]!.stream).not.toBe(recorders[0]!.stream);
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

  const STATS_AUDIO = { type: "stats", state: "live", bufferMs: 1_800, targetMs: 600, levelDb: -20, underruns: 0 };
  const STATS_NO_AUDIO = { type: "stats", state: "live", bufferMs: 0, targetMs: 600, levelDb: -100, underruns: 0 };

  it("reconnects immediately after an encoder error (4500) on a connection that carried audio", () => {
    const { link, sockets, last, handshake } = setup();
    link.connect();
    last().serverClose(1006);
    vi.advanceTimersByTime(0);
    last().serverClose(1006); // the next retry waits 250 ms
    vi.advanceTimersByTime(250);
    expect(sockets).toHaveLength(3);
    handshake();
    last().serverSend(STATS_AUDIO); // the encoder decoded this connection's audio: the backoff starts over
    last().serverClose(LIVE_MIC_CLOSE_CODES.encoderError);
    vi.advanceTimersByTime(0);
    expect(sockets).toHaveLength(4);
  });

  it("backs off when the decoder dies on every attempt (4500 without audio), and gives up after the grace", () => {
    const { link, sockets, last, handshake, events } = setup();
    link.connect();
    handshake();
    last().serverSend(STATS_AUDIO);
    const delays: number[] = [];
    const startedAt = Date.now();
    // Every reconnect is accepted (`ready`) and its decoder dies before any audio came out.
    while (!events.terminal.mock.calls.length && Date.now() - startedAt < 60_000) {
      last().serverSend(STATS_NO_AUDIO);
      last().serverClose(LIVE_MIC_CLOSE_CODES.encoderError);
      if (events.terminal.mock.calls.length) break;
      const before = sockets.length;
      let waited = 0;
      vi.advanceTimersByTime(0);
      while (sockets.length === before) {
        vi.advanceTimersByTime(10);
        waited += 10;
      }
      delays.push(waited);
      handshake();
    }
    // Not a zero-delay spawn loop: `ready` alone does not reset the backoff...
    expect(delays.slice(0, 6)).toEqual([0, 250, 500, 1000, 2000, 2000]);
    // ...nor the grace: the link ends the broadcast, naming the decoder rather than the network.
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(LIVE_MIC_RECONNECT_GRACE_MS);
    expect(Date.now() - startedAt).toBeLessThan(LIVE_MIC_RECONNECT_GRACE_MS + 2_500);
    expect(events.terminal).toHaveBeenCalledTimes(1);
    expect(events.terminal).toHaveBeenCalledWith(LIVE_MIC_CLOSE_CODES.encoderError);
  });

  it("the grace starts over once a reconnected link carries audio again (also a muted, digitally silent one)", () => {
    const { link, last, handshake, events } = setup();
    link.connect();
    handshake();
    last().serverSend(STATS_AUDIO);
    for (let i = 0; i < 4; i++) {
      for (let t = 0; t < 15_000; t += 500) {
        vi.advanceTimersByTime(500);
        last().serverSend({ ...STATS_AUDIO, levelDb: -100 }); // buffered audio, all zeros
      }
      last().serverClose(1006);
      vi.advanceTimersByTime(0);
      handshake();
      // Accepted, but nothing decoded yet: the grace keeps counting from the drop.
      vi.advanceTimersByTime(500);
      last().serverSend(STATS_NO_AUDIO);
    }
    expect(events.terminal).not.toHaveBeenCalled();
    expect(events.reconnecting).toHaveBeenCalledTimes(4);
  });

  it.each([
    LIVE_MIC_CLOSE_CODES.unauthorized,
    LIVE_MIC_CLOSE_CODES.sessionEnded,
    LIVE_MIC_CLOSE_CODES.replaced,
    LIVE_MIC_CLOSE_CODES.badStream,
  ])("gives up immediately on terminal close code %i", (code) => {
    const { link, sockets, recorders, last, handshake, events } = setup();
    link.connect();
    handshake();
    last().serverClose(code);
    vi.advanceTimersByTime(10_000);
    expect(events.terminal).toHaveBeenCalledWith(code);
    expect(events.reconnecting).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(1);
    expect(recorders[0]!.state).toBe("inactive");
  });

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
    const { link, sockets, recorders, last, handshake, events } = setup();
    link.connect();
    handshake();
    const dead = last();
    vi.advanceTimersByTime(LIVE_MIC_LINK_SILENCE_TIMEOUT_MS);
    expect(dead.closedWith).not.toBeNull();
    expect(dead.onclose).toBeNull();
    expect(recorders[0]!.state).toBe("inactive");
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
      last().serverSend({ type: "stats", state: "live", bufferMs: 0, targetMs: 600, levelDb: -100, underruns: 0 });
    }
    expect(sockets).toHaveLength(1);
  });

  it("replaces a connection attempt that never opens", () => {
    const { link, sockets } = setup();
    link.connect();
    vi.advanceTimersByTime(LIVE_MIC_LINK_SILENCE_TIMEOUT_MS + 250);
    expect(sockets).toHaveLength(2);
  });

  it("a recorder error replaces the connection", () => {
    const { link, sockets, recorder, handshake, events } = setup();
    link.connect();
    handshake();
    recorder().onerror?.(new Event("error"));
    expect(events.reconnecting).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(0);
    expect(sockets).toHaveLength(2);
  });
});

describe("LiveMicLink stop", () => {
  it("bye: flushes the recorder's final chunk, then sends bye, resolves true on the server's close, never reconnects", async () => {
    const { link, sockets, recorders, taps, last, handshake, events } = setup();
    link.connect();
    handshake();
    recorders[0]!.emit(3);
    await settle();
    const done = link.bye();
    await settle();
    expect(last().chunks()).toEqual([3, 99]); // 99 = the chunk recorder.stop() flushed
    const sent = last().sent;
    expect(sent[sent.length - 1]).toBe(JSON.stringify({ type: "bye" }));
    expect(taps[0]!.release).toHaveBeenCalled();
    last().serverClose(LIVE_MIC_CLOSE_CODES.normal);
    await expect(done).resolves.toBe(true);
    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(1);
    expect(events.terminal).not.toHaveBeenCalled();
    expect(events.reconnecting).not.toHaveBeenCalled();
  });

  it("bye: waits for the socket to drain the final chunk before sending bye (bounded)", async () => {
    const { link, last, handshake } = setup();
    link.connect();
    handshake();
    const socket = last();
    socket.bufferedAmount = 5000; // still sending
    const done = link.bye();
    await settle();
    await vi.advanceTimersByTimeAsync(100);
    expect(socket.chunks()).toEqual([99]);
    expect(socket.texts().some((m) => m.type === "bye")).toBe(false);
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(60);
    expect(socket.texts().at(-1)).toEqual({ type: "bye" });
    socket.serverClose(LIVE_MIC_CLOSE_CODES.normal);
    await expect(done).resolves.toBe(true);
  });

  it("bye: a recorder that never stops delays bye by at most the flush timeout", async () => {
    const { link, last, recorder, handshake } = setup();
    link.connect();
    handshake();
    recorder().finalChunk = null;
    const done = link.bye();
    await vi.advanceTimersByTimeAsync(LIVE_MIC_FLUSH_STOP_TIMEOUT_MS - 10);
    expect(last().texts().some((m) => m.type === "bye")).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(last().texts().at(-1)).toEqual({ type: "bye" });
    last().serverClose(LIVE_MIC_CLOSE_CODES.normal);
    await expect(done).resolves.toBe(true);
  });

  it("bye: an abnormal close before the encoder answered is not a clean stop (the caller must end the session)", async () => {
    const { link, last, handshake } = setup();
    link.connect();
    handshake();
    const done = link.bye();
    await settle();
    last().serverClose(1006); // the connection broke with `bye` still in flight
    await expect(done).resolves.toBe(false);
  });

  it("bye: the session having been ended by the encoder meanwhile (4008) counts as a clean stop", async () => {
    const { link, last, handshake } = setup();
    link.connect();
    handshake();
    const done = link.bye();
    await settle();
    last().serverClose(LIVE_MIC_CLOSE_CODES.sessionEnded);
    await expect(done).resolves.toBe(true);
  });

  it("bye: resolves false and closes the socket when the server does not close in time", async () => {
    const { link, last, handshake } = setup();
    link.connect();
    handshake();
    const socket = last();
    const done = link.bye();
    await settle();
    await vi.advanceTimersByTimeAsync(LIVE_MIC_BYE_CLOSE_TIMEOUT_MS);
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
    expect(ready.recorder().state).toBe("inactive");

    const pending = setup();
    pending.link.connect();
    expect(pending.link.byeNow()).toBe(false);
    expect(pending.last().closedWith).toBeUndefined();
  });

  it("close: stops the recorder, sends nothing more and never retries", async () => {
    const { link, sockets, recorder, taps, last, handshake } = setup();
    link.connect();
    handshake();
    const rec = recorder();
    link.close();
    expect(rec.state).toBe("inactive");
    expect(taps[0]!.release).toHaveBeenCalled();
    rec.emit(5);
    await settle();
    expect(last().chunks()).toEqual([]);
    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(1);
  });
});
