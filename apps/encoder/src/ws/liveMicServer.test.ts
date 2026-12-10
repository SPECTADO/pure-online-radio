import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_MAX_MESSAGE_BYTES,
  LIVE_MIC_PROTOCOL_VERSION,
  isTerminalLiveMicCloseCode,
  type LiveMicFormat,
  parseLiveMicServerMessage,
  type LiveMicServerMessage,
  type LiveMicStatsMessage,
} from "@spectado/shared-types";
import { LiveMicServer, type LiveMicAuthResult, type LiveMicSessionHandler } from "./liveMicServer.js";
import { LiveMicController, type MicMixer } from "../controllers/liveMicController.js";
import type { Source } from "../core/types.js";
import { fakeDecoderFactory } from "../sources/mic/__tests__/fakeMicDecoder.js";
import { capturingLogger, silentLogger } from "../__tests__/helpers.js";

/** The session a test cares about: the first one not `ending`, else the first, else null. */
function primary(snapshot: { sessions: import("@spectado/shared-types").LiveSessionInfo[] }): import("@spectado/shared-types").LiveSessionInfo | null {
  return snapshot.sessions.find((x) => x.state !== "ending") ?? snapshot.sessions[0] ?? null;
}


const TOKEN = "tok-abcdefghijklmnopqrstuvwxyz";
/** A first chunk as MediaRecorder sends it: EBML magic, then (here) filler. */
const WEBM_HEAD = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const OGG_HEAD = Buffer.from("OggS\x00\x02", "latin1");
/** A later chunk: no container header. */
const BODY = Buffer.from([9, 8, 7, 6]);

/** Records every handler call; authorizes `TOKEN` for any session id unless told otherwise. */
class SpyHandler implements LiveMicSessionHandler {
  calls: string[] = [];
  chunks: { sessionId: string; bytes: number[] }[] = [];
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
  attach(sessionId: string, format: LiveMicFormat): void {
    this.calls.push(`attach ${sessionId} ${format}`);
  }
  audio(sessionId: string, chunk: Buffer): void {
    this.chunks.push({ sessionId, bytes: Array.from(chunk) });
  }
  bye(sessionId: string): void {
    this.calls.push(`bye ${sessionId}`);
  }
  dropped(sessionId: string, reason: string): void {
    this.calls.push(`dropped ${sessionId} ${reason}`);
  }
  stats(): Omit<LiveMicStatsMessage, "type"> | null {
    return { state: "live", bufferMs: 1200, targetMs: 600, levelDb: -20, underruns: 0 };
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

function hello(client: Client, token = TOKEN, format: LiveMicFormat = "opus-webm"): void {
  client.ws.send(JSON.stringify({ type: "hello", v: LIVE_MIC_PROTOCOL_VERSION, token, format }));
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
  it("answers a valid hello with ready, then delivers whole binary chunks to the handler", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const client = await connect(port, "/sess-1");
    hello(client, TOKEN, "opus-ogg");
    await client.next("ready");
    expect(handler.calls).toEqual(["authorize sess-1", "attach sess-1 opus-ogg"]);
    client.ws.send(OGG_HEAD);
    client.ws.send(BODY);
    await sleep(50);
    expect(handler.chunks).toEqual([
      { sessionId: "sess-1", bytes: Array.from(OGG_HEAD) },
      { sessionId: "sess-1", bytes: Array.from(BODY) },
    ]);
    client.ws.close();
  });

  it("accepts the unstripped /live-mic/<id> path too", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const client = await connect(port, "/live-mic/sess-9");
    hello(client);
    await client.next("ready");
    expect(handler.calls[1]).toBe("attach sess-9 opus-webm");
    client.ws.close();
  });

  it.each([
    ["a wrong token", (c: Client) => hello(c, "nope")],
    ["a binary first message", (c: Client) => c.ws.send(WEBM_HEAD)],
    ["a v2 (PCM) hello", (c: Client) => c.ws.send(JSON.stringify({ type: "hello", v: 2, token: TOKEN, sampleRate: 48_000 }))],
    ["a hello without a format", (c: Client) => c.ws.send(JSON.stringify({ type: "hello", v: LIVE_MIC_PROTOCOL_VERSION, token: TOKEN }))],
    ["an unknown format", (c: Client) => c.ws.send(JSON.stringify({ type: "hello", v: LIVE_MIC_PROTOCOL_VERSION, token: TOKEN, format: "pcm" }))],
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
    // Every slot held by an AUTHENTICATED socket: only then is a newcomer refused.
    const held: Client[] = [];
    for (let i = 0; i < 32; i++) {
      const c = await connect(port, `/held-${i}`);
      hello(c);
      await c.next("ready");
      held.push(c);
    }
    const extra = await connect(port, "/sess-1");
    const { code } = await extra.closed;
    expect(code).toBe(1013);
    expect(isTerminalLiveMicCloseCode(code)).toBe(false);
    for (const c of held) c.ws.terminate();

    await sleep(50);
    const big = await connect(port, "/sess-2");
    hello(big);
    await big.next("ready");
    big.ws.send(WEBM_HEAD);
    big.ws.send(new Uint8Array(LIVE_MIC_MAX_MESSAGE_BYTES)); // the largest accepted message
    await sleep(50);
    big.ws.send(new Uint8Array(LIVE_MIC_MAX_MESSAGE_BYTES + 1));
    expect((await big.closed).code).toBe(1009); // ws maxPayload: "message too big"
  });

  it("lets the presenter in through a flood of sockets that name the real session but never say hello", async () => {
    const handler = new SpyHandler();
    handler.known = new Set(["sess-1", "sess-2"]);
    const { port } = await startServer(handler);
    // Session ids are visible to every logged-in user: 40 sockets on the presenter's own session, all silent.
    const flood: Client[] = [];
    for (let i = 0; i < 40; i++) flood.push(await connect(port, "/sess-1"));
    await sleep(50);
    // Only the newest few still hold a slot; the older ones were evicted to make room.
    expect(flood.filter((c) => c.ws.readyState === WebSocket.OPEN).length).toBeLessThanOrEqual(3);

    const presenter = await connect(port, "/sess-1");
    hello(presenter);
    await presenter.next("ready");
    // Authenticated: further silent sockets no longer touch it.
    for (let i = 0; i < 10; i++) flood.push(await connect(port, "/sess-1"));
    await sleep(50);
    expect(presenter.ws.readyState).toBe(WebSocket.OPEN);

    // Nor can silent sockets spread over the known sessions fill all 32 slots against another presenter.
    for (let i = 0; i < 40; i++) flood.push(await connect(port, i % 2 ? "/sess-1" : "/sess-2"));
    const second = await connect(port, "/sess-2");
    hello(second);
    await second.next("ready");
    for (const c of flood) c.ws.terminate();
  });

  it("does not count sockets it is already closing: a wave of bad first messages cannot fill the slots", async () => {
    const handler = new SpyHandler();
    handler.known = new Set(["sess-1"]);
    const { port } = await startServer(handler);
    // Each sends a non-hello (the server answers with a close frame) and never completes the close handshake.
    const wave: import("node:net").Socket[] = [];
    const net = await import("node:net");
    for (let i = 0; i < 40; i++) {
      const socket = net.connect(port, "127.0.0.1");
      wave.push(socket);
      socket.on("error", () => undefined);
      socket.write(
        `GET /sess-1 HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n` +
          `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nX-Forwarded-For: 203.0.113.${i}\r\n\r\n`,
      );
      // A masked text frame "x": not a hello.
      socket.write(Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x78]));
    }
    await sleep(150);
    const presenter = await connect(port, "/sess-1");
    hello(presenter);
    await presenter.next("ready");
    // None of the 40 reached the handler; the presenter did, and holds its slot.
    expect(handler.calls).toEqual(["authorize sess-1", "attach sess-1 opus-webm"]);
    expect(presenter.ws.readyState).toBe(WebSocket.OPEN);
    for (const socket of wave) socket.destroy();
  });

  it("evicts a client's own waiting sockets first, so one address cannot push the presenter out before its hello", async () => {
    const handler = new SpyHandler();
    handler.known = new Set(["sess-1"]);
    const { port } = await startServer(handler);
    const presenter = await connect(port, "/sess-1", { headers: { "X-Forwarded-For": "198.51.100.7" } });
    // The presenter is connected but has not said hello yet; one other address floods the same session.
    const flood: Client[] = [];
    for (let i = 0; i < 30; i++) flood.push(await connect(port, "/sess-1", { headers: { "X-Forwarded-For": "203.0.113.9" } }));
    await sleep(50);
    expect(presenter.ws.readyState).toBe(WebSocket.OPEN);
    hello(presenter);
    await presenter.next("ready");
    expect(flood.filter((c) => c.ws.readyState === WebSocket.OPEN).length).toBeLessThanOrEqual(2);
    for (const c of flood) c.ws.terminate();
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
    expect(handler.calls).toEqual(["authorize sess-1", "attach sess-1 opus-webm"]);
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

  it("closes with 4400 (terminal) when the first chunk is not the announced container; the session socket counts as dropped", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const client = await connect(port, "/sess-1");
    hello(client, TOKEN, "opus-webm");
    await client.next("ready");
    client.ws.send(OGG_HEAD);
    const { code } = await client.closed;
    expect(code).toBe(LIVE_MIC_CLOSE_CODES.badStream);
    expect(isTerminalLiveMicCloseCode(code)).toBe(true);
    expect(handler.chunks).toEqual([]);
    expect(handler.calls.at(-1)).toBe("dropped sess-1 bad stream");
  });

  it("keeps a newcomer pending (the incumbent keeps feeding) until its first valid chunk, then promotes it", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const first = await connect(port, "/sess-1");
    hello(first);
    await first.next("ready");
    first.ws.send(WEBM_HEAD);
    const second = await connect(port, "/sess-1");
    hello(second, TOKEN, "opus-ogg");
    await second.next("ready");
    // Still the incumbent's session: its chunks flow, the newcomer is not attached yet.
    first.ws.send(Buffer.from([1]));
    await sleep(50);
    expect(handler.calls).toEqual(["authorize sess-1", "attach sess-1 opus-webm", "authorize sess-1"]);
    expect(handler.chunks.map((c) => c.bytes[0])).toEqual([0x1a, 1]);

    second.ws.send(OGG_HEAD);
    expect((await first.closed).code).toBe(LIVE_MIC_CLOSE_CODES.replaced);
    second.ws.send(Buffer.from([2]));
    await sleep(50);
    expect(handler.calls.slice(3)).toEqual(["attach sess-1 opus-ogg"]);
    expect(handler.chunks.map((c) => c.bytes[0])).toEqual([0x1a, 1, 0x4f, 2]);
    expect(handler.calls.filter((c) => c.startsWith("dropped"))).toEqual([]);
    second.ws.close();
  });

  it("a pending newcomer that dies or sends a bad first chunk never evicts the incumbent and is not a drop", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const first = await connect(port, "/sess-1");
    hello(first);
    await first.next("ready");
    first.ws.send(WEBM_HEAD);

    const quitter = await connect(port, "/sess-1");
    hello(quitter);
    await quitter.next("ready");
    quitter.ws.terminate();

    const bogus = await connect(port, "/sess-1");
    hello(bogus);
    await bogus.next("ready");
    bogus.ws.send(Buffer.from("not webm"));
    expect((await bogus.closed).code).toBe(LIVE_MIC_CLOSE_CODES.badStream);

    first.ws.send(Buffer.from([5]));
    await sleep(50);
    expect(handler.chunks.map((c) => c.bytes[0])).toEqual([0x1a, 5]);
    expect(handler.calls.filter((c) => c.startsWith("attach") || c.startsWith("dropped"))).toEqual(["attach sess-1 opus-webm"]);
    first.ws.close();
  });

  it("a newer pending socket replaces an older pending one with 4009", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler);
    const first = await connect(port, "/sess-1");
    hello(first);
    await first.next("ready");
    const a = await connect(port, "/sess-1");
    hello(a);
    await a.next("ready");
    const b = await connect(port, "/sess-1");
    hello(b);
    await b.next("ready");
    expect((await a.closed).code).toBe(LIVE_MIC_CLOSE_CODES.replaced);
    b.ws.send(WEBM_HEAD);
    expect((await first.closed).code).toBe(LIVE_MIC_CLOSE_CODES.replaced);
    expect(handler.calls.filter((c) => c.startsWith("dropped"))).toEqual([]);
    b.ws.close();
  });

  it("discards a pending socket that sends no audio within the no-audio timeout, without a drop", async () => {
    const handler = new SpyHandler();
    const { port } = await startServer(handler, { noAudioTimeoutMs: 150, statsIntervalMs: 25 });
    const first = await connect(port, "/sess-1");
    hello(first);
    await first.next("ready");
    first.ws.send(WEBM_HEAD);
    const keepAlive = setInterval(() => first.ws.send(BODY), 20);
    const silent = await connect(port, "/sess-1");
    hello(silent);
    await silent.next("ready");
    expect((await silent.closed).code).toBe(1006);
    clearInterval(keepAlive);
    expect(handler.calls.filter((c) => c.startsWith("dropped"))).toEqual([]);
    first.ws.close();
  });

  it("closeSessionSocket closes with the given code (4500, retryable) without a drop callback", async () => {
    const handler = new SpyHandler();
    const { server, port } = await startServer(handler);
    const client = await connect(port, "/sess-1");
    hello(client);
    await client.next("ready");
    server.closeSessionSocket("sess-1", LIVE_MIC_CLOSE_CODES.encoderError, "encoder error");
    const { code } = await client.closed;
    expect(code).toBe(LIVE_MIC_CLOSE_CODES.encoderError);
    expect(isTerminalLiveMicCloseCode(code)).toBe(false);
    expect(server.hasSocket("sess-1")).toBe(false);
    expect(handler.calls.some((c) => c.startsWith("dropped"))).toBe(false);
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
    client.ws.send(WEBM_HEAD);
    const keepAlive = setInterval(() => client.ws.send(BODY), 20);
    const stats = await client.next("stats");
    clearInterval(keepAlive);
    expect(stats).toEqual({ type: "stats", state: "live", bufferMs: 1200, targetMs: 600, levelDb: -20, underruns: 0 });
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
    client.ws.send(WEBM_HEAD);
    const keepAlive = setInterval(() => client.ws.send(BODY), 20);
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
    const { factory, created: decoders } = fakeDecoderFactory();
    const controller = new LiveMicController({
      mixer,
      server,
      logger,
      publishState: (s) => states.push(primary(s)?.state ?? null),
      micSourceOptions: { createDecoder: factory },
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
      replaceSessionId: null,
    });

    const a = await connect(port, "/sess-e2e");
    hello(a);
    await a.next("ready");
    // The fake decoder treats chunk bytes as f32 samples: a webm magic plus 1 s of samples.
    a.ws.send(Buffer.concat([WEBM_HEAD, Buffer.alloc(48_000 * 4)]));
    await sleep(80);
    const stats = (await a.next("stats")) as LiveMicStatsMessage;
    expect(stats.state).toBe("live");
    expect(stats.targetMs).toBe(600);
    expect(decoders[0]!.stats.chunksIn).toBe(1);
    // Reconnect: the network drops the socket, a new one says hello with the same token.
    a.ws.terminate();
    await sleep(50);
    expect(primary(controller.snapshot())?.state).toBe("reconnecting");
    expect(decoders[0]!.ended).toBe(true);
    const b = await connect(port, "/sess-e2e");
    hello(b);
    await b.next("ready");
    expect(primary(controller.snapshot())?.state).toBe("live");
    expect(decoders.length).toBe(2); // a fresh decoder for the new connection

    // Its decoder dies: the socket is closed with 4500 and the session waits for the client's reconnect.
    decoders[1]!.crash();
    expect((await b.closed).code).toBe(LIVE_MIC_CLOSE_CODES.encoderError);
    expect(primary(controller.snapshot())?.state).toBe("reconnecting");
    const b2 = await connect(port, "/sess-e2e");
    hello(b2);
    await b2.next("ready");
    b2.ws.send(WEBM_HEAD);
    await sleep(30);
    expect(primary(controller.snapshot())?.state).toBe("live");

    await controller.handleLiveStop({ commandId: "c2", sessionId: "sess-e2e" });
    const { code } = await b2.closed;
    expect(code).toBe(LIVE_MIC_CLOSE_CODES.sessionEnded);
    expect(b2.messages.find((m) => m.type === "ending")).toEqual({ type: "ending", reason: "stopped" });

    // A reconnect attempt after the end is refused as terminal.
    const c = await connect(port, "/sess-e2e");
    hello(c);
    expect((await c.closed).code).toBe(LIVE_MIC_CLOSE_CODES.sessionEnded);

    expect(states.slice(0, 6)).toEqual(["connecting", "live", "reconnecting", "live", "reconnecting", "live"]);
    expect(lines.join("\n")).not.toContain(TOKEN);
    controller.shutdown();
  });
});
