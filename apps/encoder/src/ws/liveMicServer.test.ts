import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_PROTOCOL_VERSION,
  encodeMicFrame,
  isTerminalLiveMicCloseCode,
  parseLiveMicServerMessage,
  type LiveMicServerMessage,
  type LiveMicStatsMessage,
} from "@spectado/shared-types";
import { LiveMicServer, type LiveMicAuthResult, type LiveMicSessionHandler } from "./liveMicServer.js";
import { LiveMicController, type MicMixer } from "../controllers/liveMicController.js";
import type { Source } from "../core/types.js";
import { capturingLogger, silentLogger } from "../__tests__/helpers.js";

const TOKEN = "tok-abcdefghijklmnopqrstuvwxyz";

/** Records every handler call; authorizes `TOKEN` for any session id unless told otherwise. */
class SpyHandler implements LiveMicSessionHandler {
  calls: string[] = [];
  frames: { sessionId: string; seq: number; samples: number[] }[] = [];
  auth: LiveMicAuthResult = "ok";
  /** Session ids the handler knows; null = every id. */
  known: Set<string> | null = null;
  knows(sessionId: string): boolean {
    return this.known === null || this.known.has(sessionId);
  }
  authorize(sessionId: string, token: string): LiveMicAuthResult {
    this.calls.push(`authorize ${sessionId}`);
    return token === TOKEN ? this.auth : "unauthorized";
  }
  attach(sessionId: string, sampleRate: number): void {
    this.calls.push(`attach ${sessionId} ${sampleRate}`);
  }
  audio(sessionId: string, seq: number, pcm: Int16Array): void {
    this.frames.push({ sessionId, seq, samples: Array.from(pcm) });
  }
  bye(sessionId: string): void {
    this.calls.push(`bye ${sessionId}`);
  }
  dropped(sessionId: string, reason: string): void {
    this.calls.push(`dropped ${sessionId} ${reason}`);
  }
  stats(): Omit<LiveMicStatsMessage, "type"> | null {
    return { state: "live", bufferMs: 120, targetMs: 250, levelDb: -20, underruns: 0 };
  }
}

interface Client {
  ws: WebSocket;
  messages: LiveMicServerMessage[];
  closed: Promise<{ code: number; reason: string }>;
  next(type: LiveMicServerMessage["type"]): Promise<LiveMicServerMessage>;
}

function connect(port: number, path: string, options: WebSocket.ClientOptions = {}): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, options);
  const messages: LiveMicServerMessage[] = [];
  const waiters: { type: string; resolve: (m: LiveMicServerMessage) => void }[] = [];
  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    const msg = parseLiveMicServerMessage(data.toString());
    if (!msg) throw new Error(`unparseable server message: ${data.toString()}`);
    messages.push(msg);
    for (const w of waiters.splice(0)) {
      if (w.type === msg.type) w.resolve(msg);
      else waiters.push(w);
    }
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })),
  );
  const next = (type: LiveMicServerMessage["type"]) =>
    new Promise<LiveMicServerMessage>((resolve) => {
      const seen = messages.find((m) => m.type === type);
      if (seen) resolve(seen);
      else waiters.push({ type, resolve });
    });
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve({ ws, messages, closed, next }));
    ws.once("error", reject);
  });
}

function hello(client: Client, token = TOKEN, sampleRate = 48_000): void {
  client.ws.send(JSON.stringify({ type: "hello", v: LIVE_MIC_PROTOCOL_VERSION, token, sampleRate }));
}

const servers: LiveMicServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
});

async function startServer(handler: LiveMicSessionHandler, overrides: Partial<ConstructorParameters<typeof LiveMicServer>[0]> = {}) {
  const server = new LiveMicServer({ port: 0, logger: silentLogger(), ...overrides });
  server.setHandler(handler);
  servers.push(server);
  await server.start();
  return { server, port: server.port! };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("LiveMicServer protocol", () => {
  it("answers a valid hello with ready, then delivers binary frames (seq + s16le) to the handler", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const client = await connect(port, "/sess-1");
    hello(client, TOKEN, 44_100);
    await client.next("ready");
    expect(handler.calls).toEqual(["authorize sess-1", "attach sess-1 44100"]);
    client.ws.send(encodeMicFrame(7, new Int16Array([1, -2, 32767, -32768])));
    client.ws.send(encodeMicFrame(8, new Int16Array([5])));
    await sleep(50);
    expect(handler.frames).toEqual([
      { sessionId: "sess-1", seq: 7, samples: [1, -2, 32767, -32768] },
      { sessionId: "sess-1", seq: 8, samples: [5] },
    ]);
    client.ws.close();
  });

  it("accepts the unstripped /live-mic/<id> path too", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const client = await connect(port, "/live-mic/sess-9");
    hello(client);
    await client.next("ready");
    expect(handler.calls[1]).toBe("attach sess-9 48000");
    client.ws.close();
  });

  it.each([
    ["a wrong token", (c: Client) => hello(c, "nope")],
    ["a binary first message", (c: Client) => c.ws.send(encodeMicFrame(0, new Int16Array(4)))],
    ["a wrong protocol version", (c: Client) => c.ws.send(JSON.stringify({ type: "hello", v: 1, token: TOKEN, sampleRate: 48_000 }))],
    ["an out-of-range sample rate", (c: Client) => hello(c, TOKEN, 1_000_000)],
    ["bye before hello", (c: Client) => c.ws.send(JSON.stringify({ type: "bye" }))],
  ])("closes with 4001 on %s", async (_label, send) => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const client = await connect(port, "/sess-1");
    send(client);
    const { code } = await client.closed;
    expect(code).toBe(LIVE_MIC_CLOSE_CODES.unauthorized);
    expect(isTerminalLiveMicCloseCode(code)).toBe(true);
    expect(handler.calls.some((c) => c.startsWith("attach"))).toBe(false);
  });

  it("closes with 4001 when no hello arrives in time", async () => {
    const { port } = await startServer(new SpyHandler(), { helloTimeoutMs: 100 });
    const client = await connect(port, "/sess-1");
    const { code } = await client.closed;
    expect(code).toBe(LIVE_MIC_CLOSE_CODES.unauthorized);
  });

  it("refuses connections beyond the cap with 1013 (retryable), and rejects oversized messages", async () => {
    const { port } = await startServer(new SpyHandler());
    const idle: Client[] = [];
    for (let i = 0; i < 32; i++) idle.push(await connect(port, `/idle-${i}`));
    const extra = await connect(port, "/sess-1");
    const { code } = await extra.closed;
    expect(code).toBe(1013);
    expect(isTerminalLiveMicCloseCode(code)).toBe(false);
    for (const c of idle) c.ws.terminate();

    await sleep(50);
    const big = await connect(port, "/sess-2");
    hello(big);
    await big.next("ready");
    big.ws.send(new Uint8Array(64 * 1024 + 1));
    expect((await big.closed).code).toBe(1009); // ws maxPayload: "message too big"
  });

  it("closes sockets for unknown sessions with 4001 at once, without taking a slot from the real presenter", async () => {
    const handler = new SpyHandler();
    handler.known = new Set(["sess-1"]);
    const { port } = await startServer(handler);
    // An anonymous flood well past the cap, all held open (no hello) as long as the server lets them.
    const flood = await Promise.all(Array.from({ length: 40 }, (_, i) => connect(port, `/x-${i}`)));
    const presenter = await connect(port, "/sess-1");
    hello(presenter);
    await presenter.next("ready");
    for (const c of flood) expect((await c.closed).code).toBe(LIVE_MIC_CLOSE_CODES.unauthorized);
    expect(handler.calls).toEqual(["authorize sess-1", "attach sess-1 48000"]);
    presenter.ws.close();
  });

  it("closes with 4001 when the path has no valid session id", async () => {
    const { port } = await startServer(new SpyHandler());
    const client = await connect(port, "/");
    expect((await client.closed).code).toBe(LIVE_MIC_CLOSE_CODES.unauthorized);
  });

  it("closes with 4008 (after `ending`) when the session already ended", async () => {
    const handler = new SpyHandler();
    handler.auth = "ended";
    const { port } = await startServer(handler);
    const client = await connect(port, "/sess-1");
    hello(client);
    const { code } = await client.closed;
    expect(code).toBe(LIVE_MIC_CLOSE_CODES.sessionEnded);
    expect(client.messages.map((m) => m.type)).toEqual(["ending"]);
  });

  it("lets a newer socket for the same session win; the older one gets 4009 and no drop is reported", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const first = await connect(port, "/sess-1");
    hello(first);
    await first.next("ready");
    const second = await connect(port, "/sess-1");
    hello(second);
    await second.next("ready");
    expect((await first.closed).code).toBe(LIVE_MIC_CLOSE_CODES.replaced);
    // Frames from the new socket flow; nothing was reported as dropped.
    second.ws.send(encodeMicFrame(1, new Int16Array([3])));
    await sleep(50);
    expect(handler.frames.map((f) => f.seq)).toEqual([1]);
    expect(handler.calls.filter((c) => c.startsWith("dropped"))).toEqual([]);
    second.ws.close();
  });

  it("reports a peer close of the session socket as dropped", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const client = await connect(port, "/sess-1");
    hello(client);
    await client.next("ready");
    client.ws.close(4000, "network test");
    await sleep(50);
    expect(handler.calls.at(-1)).toBe("dropped sess-1 closed (4000)");
  });

  it("forwards bye", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const client = await connect(port, "/sess-1");
    hello(client);
    await client.next("ready");
    client.ws.send(JSON.stringify({ type: "bye" }));
    await sleep(50);
    expect(handler.calls.at(-1)).toBe("bye sess-1");
    client.ws.close();
  });

  it("sends stats periodically while connected", async () => {
    const { port } = await startServer(new SpyHandler(), { statsIntervalMs: 30 });
    const client = await connect(port, "/sess-1");
    hello(client);
    await client.next("ready");
    const keepAlive = setInterval(() => client.ws.send(encodeMicFrame(0, new Int16Array(4))), 20);
    const stats = await client.next("stats");
    clearInterval(keepAlive);
    expect(stats).toEqual({ type: "stats", state: "live", bufferMs: 120, targetMs: 250, levelDb: -20, underruns: 0 });
    client.ws.close();
  });

  it("drops a connected socket that delivers no audio (watchdog)", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler, { noAudioTimeoutMs: 150, statsIntervalMs: 25 });
    const client = await connect(port, "/sess-1");
    hello(client);
    await client.next("ready");
    const { code } = await client.closed;
    expect(code).toBe(1006); // terminated, not a terminal code: the browser reconnects
    expect(isTerminalLiveMicCloseCode(code)).toBe(false);
    expect(handler.calls.at(-1)).toBe("dropped sess-1 no audio");
  });

  it("terminates a socket that stops answering pings", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler, { pingIntervalMs: 50 });
    const client = await connect(port, "/sess-1", { autoPong: false });
    hello(client);
    await client.next("ready");
    const keepAlive = setInterval(() => client.ws.send(encodeMicFrame(0, new Int16Array(4))), 20);
    const { code } = await client.closed;
    clearInterval(keepAlive);
    expect(code).toBe(1006);
    expect(handler.calls.at(-1)).toBe("dropped sess-1 missed pong");
  });

  it("endSession sends `ending` with the reason, then closes with the given code, without a drop callback", async () => {
    const handler = new SpyHandler();
    const { server, port } = await startServer(handler);
    const client = await connect(port, "/sess-1");
    hello(client);
    await client.next("ready");
    server.endSession("sess-1", "taken over");
    const { code } = await client.closed;
    expect(code).toBe(LIVE_MIC_CLOSE_CODES.sessionEnded);
    expect(client.messages.at(-1)).toEqual({ type: "ending", reason: "taken over" });
    expect(handler.calls.some((c) => c.startsWith("dropped"))).toBe(false);
  });
});

describe("LiveMicServer + LiveMicController end to end", () => {
  class RecordingMixer implements MicMixer {
    readonly sources = new Set<Source>();
    addMicSource(s: Source): void {
      this.sources.add(s);
    }
    removeMicSource(s: Source): void {
      this.sources.delete(s);
    }
    setMusicVolume(): void {}
  }

  it("authorizes, buffers audio, reconnects within grace, and ends on stop -- without ever logging the token", async () => {
    const { logger, lines } = capturingLogger();
    const server = new LiveMicServer({ port: 0, logger, statsIntervalMs: 40 });
    servers.push(server);
    const mixer = new RecordingMixer();
    const states: (string | null)[] = [];
    const controller = new LiveMicController({
      mixer,
      server,
      logger,
      publishState: (s) => states.push(s.session?.state ?? null),
    });
    server.setHandler(controller);
    await server.start();
    const port = server.port!;

    await controller.handleLiveStart({
      commandId: "c1",
      sessionId: "sess-e2e",
      token: TOKEN,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      userId: null,
      userName: "Alice",
      musicVolume: 0.3,
      takeOver: false,
    });

    const a = await connect(port, "/sess-e2e");
    hello(a);
    await a.next("ready");
    for (let seq = 0; seq < 20; seq++) a.ws.send(encodeMicFrame(seq, new Int16Array(960).fill(1000)));
    await sleep(80);
    const stats = (await a.next("stats")) as LiveMicStatsMessage;
    expect(stats.state).toBe("live");
    // Reconnect: the network drops the socket, a new one says hello with the same token.
    a.ws.terminate();
    await sleep(50);
    expect(controller.snapshot().session?.state).toBe("reconnecting");
    const b = await connect(port, "/sess-e2e");
    hello(b);
    await b.next("ready");
    expect(controller.snapshot().session?.state).toBe("live");

    await controller.handleLiveStop({ commandId: "c2", sessionId: "sess-e2e" });
    const { code } = await b.closed;
    expect(code).toBe(LIVE_MIC_CLOSE_CODES.sessionEnded);
    expect(b.messages.find((m) => m.type === "ending")).toEqual({ type: "ending", reason: "stopped" });

    // A reconnect attempt after the end is refused as terminal.
    const c = await connect(port, "/sess-e2e");
    hello(c);
    expect((await c.closed).code).toBe(LIVE_MIC_CLOSE_CODES.sessionEnded);

    expect(states.slice(0, 4)).toEqual(["connecting", "live", "reconnecting", "live"]);
    expect(lines.join("\n")).not.toContain(TOKEN);
    controller.shutdown();
  });
});
