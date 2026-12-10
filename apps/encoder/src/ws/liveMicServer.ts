import type { AddressInfo } from "node:net";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import {
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_HELLO_TIMEOUT_MS,
  LIVE_MIC_MAX_MESSAGE_BYTES,
  LIVE_MIC_NO_AUDIO_TIMEOUT_MS,
  LIVE_MIC_PING_INTERVAL_MS,
  LIVE_MIC_STATS_INTERVAL_MS,
  firstChunkMatchesFormat,
  parseLiveMicClientMessage,
  type LiveMicFormat,
  type LiveMicServerMessage,
  type LiveMicStatsMessage,
} from "@spectado/shared-types";
import type { Logger } from "../util/logger.js";

export type LiveMicAuthResult = "ok" | "unauthorized" | "ended";

/** What the server needs from the session owner (LiveMicController). All calls are synchronous. */
export interface LiveMicSessionHandler {
  /**
   * Whether `sessionId` is a session this encoder has (any state) or recently ended. Sockets for any other id are
   * closed with 4001 before they take one of the MAX_CONNECTIONS slots, so only a caller that knows a real
   * session's unguessable id can occupy a slot.
   */
  knows(sessionId: string): boolean;
  /** Validates a hello for `sessionId`. "ended": the session exists/existed but can no longer take audio. */
  authorize(sessionId: string, token: string): LiveMicAuthResult;
  /**
   * A socket for `sessionId` became the session's socket: right after its hello when the session had no socket,
   * or on its first valid chunk when it was waiting as a pending newcomer. Its chunks are in `format`.
   */
  attach(sessionId: string, format: LiveMicFormat): void;
  /** One whole MediaRecorder chunk from the session's socket (the first one already passed the magic check). */
  audio(sessionId: string, chunk: Buffer): void;
  /** The client sent `bye` (graceful stop after its last frame). */
  bye(sessionId: string): void;
  /** The session's socket went away without the server ending it (close, error, missed pong, no audio). */
  dropped(sessionId: string, reason: string): void;
  /** Payload for the periodic `stats` message, or null when the session is gone. */
  stats(sessionId: string): Omit<LiveMicStatsMessage, "type"> | null;
}

export interface LiveMicServerOptions {
  /** 0 picks an ephemeral port (tests). */
  port: number;
  logger: Logger;
  helloTimeoutMs?: number;
  pingIntervalMs?: number;
  noAudioTimeoutMs?: number;
  statsIntervalMs?: number;
  now?: () => number;
}

/** Largest accepted message (ws closes with 1009 above it): a 250 ms Opus chunk at 96 kbit/s is about 3-4 KiB (2 s: ~24 KiB). */
const MAX_PAYLOAD_BYTES = LIVE_MIC_MAX_MESSAGE_BYTES;
/** After sending a close frame, a socket that does not finish the handshake is destroyed after this long. */
const CLOSE_GRACE_MS = 2_000;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
/**
 * Open sockets accepted at once (authenticated or still waiting for their hello) for known sessions. Normally one
 * or two; the cap keeps a flood of idle connections from holding resources until their hello timeout. Excess
 * sockets are closed with 1013 ("try again later"), which clients treat as retryable. Sockets whose path names no
 * known session never count: they are closed with 4001 at once, so an anonymous flood (the endpoint is public
 * behind Caddy, and every connection arrives from Caddy's address) cannot fill the slots and lock the presenter
 * out.
 *
 * Session ids are not secret (every logged-in user sees them in the live status), so sockets that name a real
 * session but never authenticate must not be able to hold slots either. Only sockets that are open count against
 * the cap (one the server is already closing is gone within CLOSE_GRACE_MS whatever its peer does), and a newcomer
 * evicts the oldest socket still waiting for its hello: first of its own client address above
 * MAX_UNAUTHENTICATED_PER_CLIENT, then of its session above MAX_UNAUTHENTICATED_PER_SESSION, then of anyone when
 * all MAX_CONNECTIONS slots are taken. Only when every slot is held by an authenticated socket is a newcomer
 * refused.
 *
 * What this does and does not give: one address can no longer lock a presenter out, because its own waiting
 * sockets are evicted before anyone else's. A flood from several addresses that all name the presenter's session
 * can still push the presenter's socket out in the moment between its connect and its hello; an authenticated
 * socket is never evicted, so that can break a reconnect but not a session that is on air. Closing that gap needs
 * the token checked in the websocket handshake itself (a protocol change).
 */
const MAX_CONNECTIONS = 32;
/** Sockets of one session that may wait for their hello at once (a reconnecting client has one, briefly two). */
const MAX_UNAUTHENTICATED_PER_SESSION = 3;
/** Sockets of one client address that may wait for their hello at once, over all sessions. */
const MAX_UNAUTHENTICATED_PER_CLIENT = 2;
const CLOSE_TRY_AGAIN_LATER = 1013;

interface Connection {
  socket: WebSocket;
  sessionId: string;
  remoteAddress: string | undefined;
  /** Who is connecting, for the per-client cap: the address Caddy saw (X-Forwarded-For), else the peer address. */
  clientKey: string;
  authed: boolean;
  /** Container format announced in the hello. */
  format: LiveMicFormat | null;
  /** Whether the first binary message arrived (and passed the magic check). */
  gotFirstChunk: boolean;
  /**
   * Authenticated while the session already had a socket: the incumbent keeps feeding the session until this
   * newcomer's first valid chunk promotes it (LiveSport's rule: an unverified newcomer never evicts a working line).
   */
  pending: boolean;
  /** Set once the server decided to close this socket; its close event is then not a "drop". */
  closing: boolean;
  alive: boolean;
  lastAudioAtMs: number;
  helloTimer: NodeJS.Timeout | null;
}

/**
 * Live mic ingest websocket (browser -> encoder), protocol in packages/shared-types/src/live-mic/protocol.ts.
 *
 * Path: `/<sessionId>` (Caddy and the Vite dev proxy strip the `/live-mic` prefix; a full `/live-mic/<id>` path
 * is accepted too). A path naming no session the handler knows is closed with 4001 immediately, without taking a
 * connection slot. No credentials in the URL: the first message must be a text `hello` with the token and the
 * container format, within LIVE_MIC_HELLO_TIMEOUT_MS, else the socket is closed with 4001. A valid hello is
 * answered with `ready` (the client starts its MediaRecorder only then), and:
 *  - when the session has no socket, this one becomes the session's socket at once (`attach`);
 *  - when it has one, the newcomer is *pending*: the incumbent keeps feeding the session until the newcomer's
 *    first valid chunk, which promotes it (`attach`) and closes the incumbent with 4009. A newer pending socket
 *    replaces an older pending one (4009). A pending socket that dies is not a drop.
 * Then binary messages flow in, one whole MediaRecorder chunk each (`audio`); the first chunk of every socket must
 * pass the container magic check for its format, else the socket is closed with 4400. `stats` flows out to the
 * session's socket every LIVE_MIC_STATS_INTERVAL_MS.
 *
 * Liveness: a ws ping every LIVE_MIC_PING_INTERVAL_MS (a socket that missed the previous pong is terminated),
 * and a socket that delivers no audio chunk for LIVE_MIC_NO_AUDIO_TIMEOUT_MS is terminated too. Either way the
 * handler is told the session's socket `dropped`; the controller decides between reconnect grace and ending.
 *
 * The session token is never logged.
 */
export class LiveMicServer {
  private wss: WebSocketServer | null = null;
  private handler: LiveMicSessionHandler | null = null;
  private readonly connections = new Set<Connection>();
  /** The authenticated socket of each session. */
  private readonly sessionSockets = new Map<string, Connection>();
  /** A newcomer per session waiting for its first valid chunk to replace the session's socket. */
  private readonly pendingSockets = new Map<string, Connection>();
  private pingTimer: NodeJS.Timeout | null = null;
  private statsTimer: NodeJS.Timeout | null = null;
  private readonly logger: Logger;
  private readonly helloTimeoutMs: number;
  private readonly pingIntervalMs: number;
  private readonly noAudioTimeoutMs: number;
  private readonly statsIntervalMs: number;
  private readonly now: () => number;

  constructor(private readonly options: LiveMicServerOptions) {
    this.logger = options.logger;
    this.helloTimeoutMs = options.helloTimeoutMs ?? LIVE_MIC_HELLO_TIMEOUT_MS;
    this.pingIntervalMs = options.pingIntervalMs ?? LIVE_MIC_PING_INTERVAL_MS;
    this.noAudioTimeoutMs = options.noAudioTimeoutMs ?? LIVE_MIC_NO_AUDIO_TIMEOUT_MS;
    this.statsIntervalMs = options.statsIntervalMs ?? LIVE_MIC_STATS_INTERVAL_MS;
    this.now = options.now ?? Date.now;
  }

  setHandler(handler: LiveMicSessionHandler): void {
    this.handler = handler;
  }

  /** The bound port (useful with `port: 0`); null before `start()` resolves. */
  get port(): number | null {
    const address = this.wss?.address();
    return address && typeof address === "object" ? (address as AddressInfo).port : null;
  }

  hasSocket(sessionId: string): boolean {
    return this.sessionSockets.has(sessionId);
  }

  start(): Promise<void> {
    if (this.wss) return Promise.resolve();
    const wss = new WebSocketServer({ port: this.options.port, maxPayload: MAX_PAYLOAD_BYTES });
    this.wss = wss;
    wss.on("connection", (socket, request) =>
      this.onConnection(socket, request.url, request.socket.remoteAddress, request.headers["x-forwarded-for"]),
    );
    wss.on("error", (err) => this.logger.error({ err }, "live-mic websocket server error"));

    this.pingTimer = setInterval(() => this.pingAll(), this.pingIntervalMs);
    this.statsTimer = setInterval(() => this.sendStatsAndCheckAudio(), this.statsIntervalMs);

    return new Promise((resolve, reject) => {
      let listening = false;
      wss.once("listening", () => {
        listening = true;
        this.logger.info({ port: this.port }, "live-mic websocket server listening");
        resolve();
      });
      wss.once("error", (err) => {
        if (listening) return; // later errors are only logged (handler above)
        // Failed to bind (e.g. port in use): undo start() so nothing keeps ticking for a dead server.
        if (this.wss === wss) void this.stop();
        reject(err);
      });
    });
  }

  async stop(): Promise<void> {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.pingTimer = null;
    this.statsTimer = null;
    for (const conn of this.connections) {
      conn.closing = true;
      this.clearHelloTimer(conn);
      conn.socket.terminate();
    }
    this.connections.clear();
    this.sessionSockets.clear();
    this.pendingSockets.clear();
    const wss = this.wss;
    this.wss = null;
    if (wss) await new Promise<void>((resolve) => wss.close(() => resolve()));
  }

  /**
   * Ends the session's socket from the server side: sends `ending` with `reason`, then closes with `code`
   * (4008 by default; 1000 after a client `bye`). No `dropped` callback follows.
   */
  endSession(sessionId: string, reason: string, code: number = LIVE_MIC_CLOSE_CODES.sessionEnded): void {
    const conn = this.sessionSockets.get(sessionId);
    if (!conn) return;
    this.sessionSockets.delete(sessionId);
    this.send(conn, { type: "ending", reason });
    this.closeConnection(conn, code, reason);
    this.logger.info({ sessionId, reason, code }, "live-mic websocket ended by server");
    const pending = this.pendingSockets.get(sessionId);
    if (pending) {
      this.pendingSockets.delete(sessionId);
      this.send(pending, { type: "ending", reason });
      this.closeConnection(pending, code, reason);
    }
  }

  /**
   * Closes the session's socket with `code` (e.g. 4500 after its decoder died) without ending the session and
   * without a `dropped` callback: the caller handles the drop itself. A pending newcomer is left alone.
   */
  closeSessionSocket(sessionId: string, code: number, reason: string): void {
    const conn = this.sessionSockets.get(sessionId);
    if (!conn) return;
    this.sessionSockets.delete(sessionId);
    this.closeConnection(conn, code, reason);
    this.logger.warn({ sessionId, reason, code }, "live-mic websocket closed by server");
  }

  private onConnection(
    socket: WebSocket,
    url: string | undefined,
    remoteAddress: string | undefined,
    forwardedFor?: string | string[],
  ): void {
    const sessionId = parseSessionId(url);
    // The last X-Forwarded-For entry is the one the proxy in front (Caddy, a Vite dev proxy) appended itself; the
    // encoder's port is not published except on loopback in development, so nobody else can set it.
    const forwarded = (Array.isArray(forwardedFor) ? forwardedFor.join(",") : (forwardedFor ?? "")).split(",").pop()?.trim();
    const clientKey = forwarded || remoteAddress || "unknown";
    const conn: Connection = {
      socket,
      sessionId: sessionId ?? "",
      remoteAddress,
      clientKey,
      authed: false,
      format: null,
      gotFirstChunk: false,
      pending: false,
      closing: false,
      alive: true,
      lastAudioAtMs: this.now(),
      helloTimer: null,
    };
    const handler = this.handler;
    if (!sessionId || (handler && !handler.knows(sessionId))) {
      this.logger.warn({ remoteAddress, sessionId }, sessionId ? "live-mic websocket rejected: unknown session" : "live-mic websocket rejected: no valid session id in path");
      this.rejectUntracked(socket, LIVE_MIC_CLOSE_CODES.unauthorized, "unauthorized");
      return;
    }
    const waitingForClient = this.waiting().filter((c) => c.clientKey === clientKey);
    if (waitingForClient.length >= MAX_UNAUTHENTICATED_PER_CLIENT) this.evictWaiting(waitingForClient[0]!);
    const waitingForSession = this.waiting().filter((c) => c.sessionId === sessionId);
    if (waitingForSession.length >= MAX_UNAUTHENTICATED_PER_SESSION) this.evictWaiting(waitingForSession[0]!);
    if (this.openCount() >= MAX_CONNECTIONS) {
      const oldestWaiting = this.waiting()[0];
      if (oldestWaiting) this.evictWaiting(oldestWaiting);
    }
    if (this.openCount() >= MAX_CONNECTIONS) {
      this.logger.warn({ remoteAddress, open: this.openCount() }, "live-mic websocket rejected: too many connections");
      this.rejectUntracked(socket, CLOSE_TRY_AGAIN_LATER, "too many connections");
      return;
    }
    this.connections.add(conn);
    socket.on("close", (code, reasonBuf) => this.onClose(conn, code, reasonBuf.toString()));
    socket.on("error", (err) => this.logger.warn({ err, sessionId: conn.sessionId }, "live-mic websocket error"));
    socket.on("pong", () => {
      conn.alive = true;
    });

    conn.helloTimer = setTimeout(() => {
      conn.helloTimer = null;
      if (conn.authed || conn.closing) return;
      this.logger.warn({ sessionId, remoteAddress }, "live-mic websocket rejected: no hello in time");
      this.closeConnection(conn, LIVE_MIC_CLOSE_CODES.unauthorized, "hello timeout");
    }, this.helloTimeoutMs);

    socket.on("message", (data: RawData, isBinary: boolean) => {
      try {
        this.onMessage(conn, data, isBinary);
      } catch (err) {
        this.logger.error({ err, sessionId }, "live-mic websocket message handling failed");
      }
    });
  }

  private onMessage(conn: Connection, data: RawData, isBinary: boolean): void {
    if (conn.closing) return;
    const handler = this.handler;
    if (!handler) {
      this.closeConnection(conn, LIVE_MIC_CLOSE_CODES.sessionEnded, "server not ready");
      return;
    }

    if (!conn.authed) {
      const message = isBinary ? null : parseLiveMicClientMessage(rawToString(data));
      if (!message || message.type !== "hello") {
        this.logger.warn({ sessionId: conn.sessionId, remoteAddress: conn.remoteAddress }, "live-mic websocket rejected: first message was not a valid hello");
        this.closeConnection(conn, LIVE_MIC_CLOSE_CODES.unauthorized, "hello required");
        return;
      }
      const auth = handler.authorize(conn.sessionId, message.token);
      if (auth !== "ok") {
        this.logger.warn({ sessionId: conn.sessionId, remoteAddress: conn.remoteAddress, auth }, "live-mic websocket rejected");
        const code = auth === "ended" ? LIVE_MIC_CLOSE_CODES.sessionEnded : LIVE_MIC_CLOSE_CODES.unauthorized;
        if (auth === "ended") this.send(conn, { type: "ending", reason: "session ended" });
        this.closeConnection(conn, code, auth);
        return;
      }

      this.clearHelloTimer(conn);
      conn.authed = true;
      conn.format = message.format;
      conn.lastAudioAtMs = this.now();
      const incumbent = this.sessionSockets.get(conn.sessionId);
      if (incumbent && !incumbent.closing) {
        conn.pending = true;
        const olderPending = this.pendingSockets.get(conn.sessionId);
        this.pendingSockets.set(conn.sessionId, conn);
        if (olderPending && olderPending !== conn) this.closeConnection(olderPending, LIVE_MIC_CLOSE_CODES.replaced, "replaced");
        this.logger.info(
          { sessionId: conn.sessionId, remoteAddress: conn.remoteAddress, format: message.format },
          "live-mic websocket authenticated; pending until its first chunk",
        );
        this.send(conn, { type: "ready" });
        return;
      }
      this.sessionSockets.set(conn.sessionId, conn);
      this.logger.info(
        { sessionId: conn.sessionId, remoteAddress: conn.remoteAddress, format: message.format },
        "live-mic websocket authenticated",
      );
      handler.attach(conn.sessionId, message.format);
      this.send(conn, { type: "ready" });
      return;
    }

    const isSessionSocket = this.sessionSockets.get(conn.sessionId) === conn;
    const isPending = conn.pending && this.pendingSockets.get(conn.sessionId) === conn;
    if (!isSessionSocket && !isPending) return; // superseded; its close is in flight

    if (isBinary) {
      const chunk = rawToBuffer(data);
      if (!conn.gotFirstChunk) {
        if (!firstChunkMatchesFormat(conn.format!, chunk)) {
          this.rejectBadStream(conn, isSessionSocket);
          return;
        }
        conn.gotFirstChunk = true;
        if (isPending) this.promote(conn);
      }
      conn.lastAudioAtMs = this.now();
      handler.audio(conn.sessionId, chunk);
      return;
    }

    if (isPending) return; // only the session's socket can say bye
    const message = parseLiveMicClientMessage(rawToString(data));
    if (message?.type === "bye") handler.bye(conn.sessionId);
  }

  /** A pending newcomer delivered its first valid chunk: it becomes the session's socket, the incumbent gets 4009. */
  private promote(conn: Connection): void {
    this.pendingSockets.delete(conn.sessionId);
    conn.pending = false;
    const previous = this.sessionSockets.get(conn.sessionId);
    this.sessionSockets.set(conn.sessionId, conn);
    if (previous && previous !== conn) {
      this.logger.info({ sessionId: conn.sessionId }, "live-mic websocket replaced by a newer connection");
      this.closeConnection(previous, LIVE_MIC_CLOSE_CODES.replaced, "replaced");
    }
    this.handler?.attach(conn.sessionId, conn.format!);
  }

  /** The first chunk is not of the announced container: 4400 (terminal). The session's socket counts as dropped. */
  private rejectBadStream(conn: Connection, isSessionSocket: boolean): void {
    this.logger.warn(
      { sessionId: conn.sessionId, remoteAddress: conn.remoteAddress, format: conn.format },
      "live-mic websocket rejected: first chunk is not the announced format",
    );
    if (isSessionSocket) this.sessionSockets.delete(conn.sessionId);
    else this.pendingSockets.delete(conn.sessionId);
    this.closeConnection(conn, LIVE_MIC_CLOSE_CODES.badStream, `stream is not ${conn.format}`);
    if (isSessionSocket) this.handler?.dropped(conn.sessionId, "bad stream");
  }

  private onClose(conn: Connection, code: number, reason: string): void {
    this.connections.delete(conn);
    this.clearHelloTimer(conn);
    if (this.pendingSockets.get(conn.sessionId) === conn) {
      this.pendingSockets.delete(conn.sessionId); // a newcomer that never took over: not a drop
      return;
    }
    if (!conn.authed || this.sessionSockets.get(conn.sessionId) !== conn) return;
    this.sessionSockets.delete(conn.sessionId);
    if (conn.closing) return;
    this.logger.info({ sessionId: conn.sessionId, code, reason }, "live-mic websocket closed by peer");
    this.handler?.dropped(conn.sessionId, `closed (${code})`);
  }

  /** Terminates a session socket the server considers dead, reporting it as dropped. */
  private dropConnection(conn: Connection, reason: string): void {
    if (conn.closing) return;
    conn.closing = true;
    const isSessionSocket = conn.authed && this.sessionSockets.get(conn.sessionId) === conn;
    if (isSessionSocket) this.sessionSockets.delete(conn.sessionId);
    if (this.pendingSockets.get(conn.sessionId) === conn) this.pendingSockets.delete(conn.sessionId);
    this.logger.warn({ sessionId: conn.sessionId, reason }, "live-mic websocket dropped");
    conn.socket.terminate();
    if (isSessionSocket) this.handler?.dropped(conn.sessionId, reason);
  }

  /** Sockets holding a slot: the ones the server has not already decided to close. */
  private openCount(): number {
    let open = 0;
    for (const conn of this.connections) if (!conn.closing) open++;
    return open;
  }

  /** Open sockets that have not authenticated yet, oldest first (a Set iterates in insertion order). */
  private waiting(): Connection[] {
    return [...this.connections].filter((c) => !c.authed && !c.closing);
  }

  /** Frees the slot of a socket that is still waiting for its hello, at once (no close handshake to wait for). */
  private evictWaiting(conn: Connection): void {
    conn.closing = true;
    this.clearHelloTimer(conn);
    this.connections.delete(conn);
    this.logger.warn({ sessionId: conn.sessionId, remoteAddress: conn.remoteAddress }, "live-mic websocket evicted: it never sent a hello and its slot was needed");
    conn.socket.terminate();
  }

  /** Closes a socket that never became a tracked connection (it holds no slot). */
  private rejectUntracked(socket: WebSocket, code: number, reason: string): void {
    socket.on("error", () => {});
    socket.close(code, reason);
    setTimeout(() => socket.terminate(), CLOSE_GRACE_MS).unref();
  }

  private closeConnection(conn: Connection, code: number, reason: string): void {
    if (conn.closing) return;
    conn.closing = true;
    this.clearHelloTimer(conn);
    try {
      conn.socket.close(code, reason);
    } catch {
      conn.socket.terminate();
      return;
    }
    const timer = setTimeout(() => conn.socket.terminate(), CLOSE_GRACE_MS);
    timer.unref();
  }

  private pingAll(): void {
    for (const conn of this.connections) {
      if (conn.closing) continue;
      if (!conn.alive) {
        if (conn.authed) this.dropConnection(conn, "missed pong");
        else {
          conn.closing = true;
          conn.socket.terminate();
        }
        continue;
      }
      conn.alive = false;
      try {
        conn.socket.ping();
      } catch {
        // close/error events follow
      }
    }
  }

  private sendStatsAndCheckAudio(): void {
    const now = this.now();
    for (const conn of this.sessionSockets.values()) {
      if (conn.closing) continue;
      if (now - conn.lastAudioAtMs >= this.noAudioTimeoutMs) {
        this.dropConnection(conn, "no audio");
        continue;
      }
      const stats = this.handler?.stats(conn.sessionId);
      if (stats) this.send(conn, { type: "stats", ...stats });
    }
    // A pending newcomer that sends nothing within the same timeout is discarded (never reported as a drop).
    for (const conn of [...this.pendingSockets.values()]) {
      if (conn.closing || now - conn.lastAudioAtMs < this.noAudioTimeoutMs) continue;
      this.pendingSockets.delete(conn.sessionId);
      this.dropConnection(conn, "pending socket sent no audio");
    }
  }

  private send(conn: Connection, message: LiveMicServerMessage): void {
    if (conn.socket.readyState !== conn.socket.OPEN) return;
    conn.socket.send(JSON.stringify(message), (err) => {
      if (err) this.logger.debug({ err, sessionId: conn.sessionId }, "live-mic websocket send failed");
    });
  }

  private clearHelloTimer(conn: Connection): void {
    if (conn.helloTimer) clearTimeout(conn.helloTimer);
    conn.helloTimer = null;
  }
}

function parseSessionId(url: string | undefined): string | null {
  let pathname: string;
  try {
    pathname = new URL(url ?? "/", "https://internal").pathname;
  } catch {
    return null;
  }
  const segments = pathname.split("/").filter(Boolean);
  const last = segments[segments.length - 1];
  if (!last) return null;
  let id: string;
  try {
    id = decodeURIComponent(last);
  } catch {
    return null;
  }
  return SESSION_ID_PATTERN.test(id) ? id : null;
}

function rawToBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return data;
}

function rawToString(data: RawData): string {
  return rawToBuffer(data).toString("utf8");
}
