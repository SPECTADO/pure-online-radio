import { createHash, timingSafeEqual } from "node:crypto";
import {
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_CONNECT_TIMEOUT_MS,
  LIVE_MIC_DEFAULT_MUSIC_VOLUME,
  LIVE_MIC_ENDING_REASONS,
  LIVE_MIC_RECONNECT_GRACE_MS,
  LIVE_MIC_START_ALREADY_ACTIVE_ERROR,
  LIVE_MIC_TIMESLICE_MS,
  type LiveMicFormat,
  type LiveMicStatsMessage,
  type LiveMusicVolumeCommand,
  type LiveSessionInfo,
  type LiveSessionState,
  type LiveStartCommand,
  type LiveStateSnapshot,
  type LiveStopCommand,
} from "@spectado/shared-types";
import type { Source } from "../core/types.js";
import { MicSource, type MicSourceOptions } from "../sources/micSource.js";
import type { LiveMicAuthResult, LiveMicSessionHandler } from "../ws/liveMicServer.js";
import type { Logger } from "../util/logger.js";

/** The mixer surface this controller drives. */
export interface MicMixer {
  addMicSource(source: Source): void;
  removeMicSource(source: Source): void;
  setMusicVolume(linear: number): void;
}

/** The websocket surface this controller drives. */
export interface MicSocketServer {
  endSession(sessionId: string, reason: string, code?: number): void;
  /** Closes the session's current socket with `code` without ending the session (no `dropped` callback). */
  closeSessionSocket(sessionId: string, code: number, reason: string): void;
}

export interface LiveMicControllerOptions {
  mixer: MicMixer;
  server: MicSocketServer;
  /** Called with the new snapshot on every change of session state or music volume. */
  publishState: (snapshot: LiveStateSnapshot) => void;
  logger: Logger;
  initialMusicVolume?: number;
  connectTimeoutMs?: number;
  reconnectGraceMs?: number;
  /**
   * Extra time allowed beyond the buffered audio (plus one chunk still being decoded) for a drain to finish before
   * it is forced.
   */
  drainMarginMs?: number;
  /**
   * A new session waits for a previous session's tail to play out when that tail is at most this long;
   * a longer backlog is faded out within one frame instead.
   */
  maxTailWaitMs?: number;
  now?: () => number;
  /** Test hook to tune the mic source. */
  micSourceOptions?: Partial<Omit<MicSourceOptions, "sessionId" | "logger">>;
}

interface Session {
  sessionId: string;
  tokenDigest: Buffer;
  userId: string | null;
  userName: string;
  startedAt: string;
  expiresAt: string;
  expiresAtMs: number;
  state: LiveSessionState;
  source: MicSource;
  connectTimer: NodeJS.Timeout | null;
  graceTimer: NodeJS.Timeout | null;
  expiryTimer: NodeJS.Timeout | null;
  drainTimer: NodeJS.Timeout | null;
}

/** Longest delay setTimeout accepts (~24.8 days). */
const MAX_TIMER_MS = 2_147_483_647;
const RECENTLY_ENDED_LIMIT = 32;
/**
 * See LiveMicControllerOptions.maxTailWaitMs: above the playout buffer's normal depth (one 250 ms chunk on top of
 * the 0.6 s hold, so a normal tail is up to about 0.85 s, plus jitter), below a stall backlog. Was 3.5 s with 2 s
 * chunks.
 */
const DEFAULT_MAX_TAIL_WAIT_MS = 2_000;

function digest(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

/**
 * Owns the live mic session -- the encoder is the source of truth for it -- as a state machine:
 *
 *   connecting   live.start accepted, no socket yet. The source is mounted but silent, so the music is not
 *                ducked. Ends ("connect timeout") after LIVE_MIC_CONNECT_TIMEOUT_MS without a socket.
 *   live         a socket is attached (see LiveMicServer: at its hello, or at its first chunk when it replaced an
 *                incumbent). Its MediaRecorder chunks flow into the MicSource, which runs one decoder per socket.
 *   reconnecting the socket dropped (close, missed pong, no audio, or its decoder died: the socket is then closed
 *                with 4500 and the client reconnects at once). Ends ("reconnect timeout") unless audio
 *                flows again within LIVE_MIC_RECONNECT_GRACE_MS of the drop. A new socket's hello makes the
 *                session `live` again but does not cancel that deadline -- only audio decoded from the new
 *                socket's chunks does -- so a client that reconnects without ever sending audio, or whose
 *                audio the decoder cannot decode, cannot hold the slot. The duck holds briefly, then releases.
 *   ending       stopped / taken over / expired / timed out: the client gets `ending`, input stops, buffered
 *                audio drains, then the source is unmounted and the session disappears.
 *
 * Only one session can be active (connecting/live/reconnecting). live.start for another session is rejected
 * (the router acks ok:false) unless `takeOver` is set, which ends the active one with "taken over". A session
 * still draining when a new one starts plays its tail out first and the new one starts right after it (no cut,
 * no overlap); only a backlog longer than `maxTailWaitMs` is faded out within one frame instead.
 *
 * Every change is published as a `live.state` snapshot. The token is kept only as a SHA-256 digest (compared in
 * constant time) and never logged.
 */
export class LiveMicController implements LiveMicSessionHandler {
  private current: Session | null = null;
  /** Ended sessions still playing out (normally none or one). */
  private readonly draining = new Set<Session>();
  private readonly recentlyEnded: string[] = [];
  private musicVolume: number;
  private readonly mixer: MicMixer;
  private readonly server: MicSocketServer;
  private readonly publishState: (snapshot: LiveStateSnapshot) => void;
  private readonly logger: Logger;
  private readonly connectTimeoutMs: number;
  private readonly reconnectGraceMs: number;
  private readonly drainMarginMs: number;
  private readonly maxTailWaitMs: number;
  private readonly now: () => number;
  private readonly micSourceOptions: Partial<Omit<MicSourceOptions, "sessionId" | "logger">>;

  constructor(options: LiveMicControllerOptions) {
    this.mixer = options.mixer;
    this.server = options.server;
    this.publishState = options.publishState;
    this.logger = options.logger;
    this.musicVolume = options.initialMusicVolume ?? LIVE_MIC_DEFAULT_MUSIC_VOLUME;
    this.connectTimeoutMs = options.connectTimeoutMs ?? LIVE_MIC_CONNECT_TIMEOUT_MS;
    this.reconnectGraceMs = options.reconnectGraceMs ?? LIVE_MIC_RECONNECT_GRACE_MS;
    this.drainMarginMs = options.drainMarginMs ?? 1_000;
    this.maxTailWaitMs = options.maxTailWaitMs ?? DEFAULT_MAX_TAIL_WAIT_MS;
    this.now = options.now ?? Date.now;
    this.micSourceOptions = options.micSourceOptions ?? {};
    this.mixer.setMusicVolume(this.musicVolume);
  }

  /** The current state, as published in `live.state` and embedded in the heartbeat. */
  snapshot(): LiveStateSnapshot {
    const s = this.current;
    const session: LiveSessionInfo | null = s
      ? {
          sessionId: s.sessionId,
          userId: s.userId,
          userName: s.userName,
          startedAt: s.startedAt,
          expiresAt: s.expiresAt,
          state: s.state,
        }
      : null;
    return { session, musicVolume: this.musicVolume };
  }

  /**
   * How long until the mic audio captured up to now has been played into the mix: the largest
   * `MicSource.playoutLagMs()` of the active session and of every session still draining (0 when no mic is on air or
   * the active session has not delivered audio yet). QueueController waits this long before a presenter-initiated
   * song change, so the next song never starts over the presenter's last words.
   */
  micPlayoutLagMs(): number {
    let lag = 0;
    if (this.current) lag = Math.max(lag, this.current.source.playoutLagMs());
    for (const s of this.draining) lag = Math.max(lag, s.source.playoutLagMs());
    return lag;
  }

  /** Publishes the current snapshot (also called once at startup so subscribers learn the encoder's state). */
  publish(): void {
    try {
      this.publishState(this.snapshot());
    } catch (err) {
      this.logger.error({ err }, "failed to publish live mic state");
    }
  }

  // --- NATS commands ---

  async handleLiveStart(command: LiveStartCommand): Promise<void> {
    const active = this.current && this.current.state !== "ending" ? this.current : null;
    if (active?.sessionId === command.sessionId) return; // duplicate delivery of the same start
    if (this.recentlyEnded.includes(command.sessionId)) {
      // A late or redelivered start must not resurrect a session that was already stopped.
      throw new Error("live mic session already ended");
    }
    if (active && !command.takeOver) {
      // Publish the state first (the ack follows the throw) so the api learns who is on air and can answer 409.
      this.publish();
      throw new Error(`${LIVE_MIC_START_ALREADY_ACTIVE_ERROR} (${active.sessionId}, ${active.userName})`);
    }
    const expiresAtMs = Date.parse(command.expiresAt);
    if (!(expiresAtMs > this.now())) {
      throw new Error("live mic session already expired");
    }

    if (active) {
      this.logger.info({ sessionId: active.sessionId, by: command.sessionId }, "live mic session taken over");
      this.endSession(active, LIVE_MIC_ENDING_REASONS.takenOver);
    }

    // A session still draining (stopped or taken over a moment ago) plays its tail out -- normally up to the
    // playout buffer's ~0.85 s -- and the new session starts playing only after it, so the last words are never cut and
    // the two never overlap. Only an unusually long backlog (after an uplink stall) is faded out within one
    // frame instead, so the new presenter is not held back by it.
    if (this.current) this.retireCurrent();
    const tails: MicSource[] = [];
    for (const old of this.draining) {
      if (old.source.bufferedMs > this.maxTailWaitMs) old.source.fadeOutNow();
      else tails.push(old.source);
    }

    this.musicVolume = command.musicVolume;
    this.mixer.setMusicVolume(command.musicVolume);

    const source = new MicSource({ now: this.now, ...this.micSourceOptions, sessionId: command.sessionId, logger: this.logger });
    source.playAfter(tails);
    const session: Session = {
      sessionId: command.sessionId,
      tokenDigest: digest(command.token),
      userId: command.userId,
      userName: command.userName,
      startedAt: new Date(this.now()).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
      state: "connecting",
      source,
      connectTimer: null,
      graceTimer: null,
      expiryTimer: null,
      drainTimer: null,
    };
    session.connectTimer = setTimeout(() => {
      session.connectTimer = null;
      if (this.current === session && session.state === "connecting") {
        this.logger.warn({ sessionId: session.sessionId }, "live mic session never connected; ending it");
        this.endSession(session, LIVE_MIC_ENDING_REASONS.connectTimeout);
      }
    }, this.connectTimeoutMs);
    this.armExpiryTimer(session);

    source.onDecoderFailed = () => this.decoderFailed(session);
    source.onLineAudio = () => this.lineAudio(session);
    this.current = session;
    this.mixer.addMicSource(source);
    this.logger.info(
      { sessionId: session.sessionId, userId: session.userId, userName: session.userName, expiresAt: session.expiresAt },
      "live mic session authorized; waiting for the browser",
    );
    this.publish();
  }

  async handleLiveStop(command: LiveStopCommand): Promise<void> {
    const s = this.current;
    if (!s || s.sessionId !== command.sessionId) {
      this.logger.info({ sessionId: command.sessionId }, "live.stop for a session that is not active; ignoring");
      return;
    }
    if (s.state !== "ending") this.endSession(s, LIVE_MIC_ENDING_REASONS.stopped);
  }

  handleSetMusicVolume(command: LiveMusicVolumeCommand): void {
    this.musicVolume = command.volume;
    this.mixer.setMusicVolume(command.volume);
    this.publish();
  }

  // --- websocket handler (LiveMicServer) ---

  knows(sessionId: string): boolean {
    return this.current?.sessionId === sessionId || this.recentlyEnded.includes(sessionId);
  }

  authorize(sessionId: string, token: string): LiveMicAuthResult {
    const s = this.current;
    if (!s || s.sessionId !== sessionId) {
      return this.recentlyEnded.includes(sessionId) ? "ended" : "unauthorized";
    }
    if (!timingSafeEqual(digest(token), s.tokenDigest)) return "unauthorized";
    if (s.state === "ending") return "ended";
    if (s.expiresAtMs <= this.now()) return "ended";
    return "ok";
  }

  attach(sessionId: string, format: LiveMicFormat): void {
    const s = this.activeSession(sessionId);
    if (!s) return;
    this.clearTimer(s, "connectTimer");
    // The reconnect grace is deliberately NOT cleared here: only decoded audio proves the connection works again
    // (lineAudio). A socket that keeps saying hello but never sends a chunk (e.g. a suspended AudioContext) is
    // dropped for "no audio" every few seconds, and one whose chunks ffmpeg cannot decode is closed with 4500 each
    // time; clearing the grace on hello -- or on a received chunk -- would let either loop keep the session on air
    // forever.
    s.source.beginStream(format);
    if (s.state !== "live") {
      this.logger.info({ sessionId, format, from: s.state }, "live mic session live");
      s.state = "live";
      this.publish();
    }
  }

  audio(sessionId: string, chunk: Buffer): void {
    const s = this.current;
    if (!s || s.sessionId !== sessionId || s.state !== "live") return;
    // A received chunk does not cancel the reconnect grace: only audio decoded from it does (see lineAudio).
    s.source.pushChunk(chunk);
  }

  bye(sessionId: string): void {
    const s = this.activeSession(sessionId);
    if (!s) return;
    this.logger.info({ sessionId }, "live mic client said bye");
    this.endSession(s, LIVE_MIC_ENDING_REASONS.stopped, LIVE_MIC_CLOSE_CODES.normal);
  }

  dropped(sessionId: string, reason: string): void {
    const s = this.activeSession(sessionId);
    if (!s || s.state !== "live") return;
    // What the dropped socket already delivered still decodes and plays out.
    s.source.endStream();
    s.state = "reconnecting";
    this.logger.warn({ sessionId, reason, graceMs: this.reconnectGraceMs }, "live mic connection dropped; waiting for reconnect");
    // The grace runs from the first drop since audio last flowed; a drop of a reconnected socket that never
    // delivered audio keeps the original deadline instead of starting a new one.
    if (!s.graceTimer) s.graceTimer = setTimeout(() => {
      s.graceTimer = null;
      if (this.current === s && s.state !== "ending") {
        this.logger.warn({ sessionId }, "live mic did not reconnect in time; ending the session");
        this.endSession(s, LIVE_MIC_ENDING_REASONS.reconnectTimeout);
      }
    }, this.reconnectGraceMs);
    this.publish();
  }

  stats(sessionId: string): Omit<LiveMicStatsMessage, "type"> | null {
    const s = this.current;
    if (!s || s.sessionId !== sessionId) return null;
    return { state: s.state, ...s.source.stats(), levelDb: s.source.takeLevelDb() };
  }

  /** Ends everything immediately (process shutdown). */
  shutdown(): void {
    const all = [...this.draining];
    if (this.current) all.push(this.current);
    for (const s of all) {
      this.clearAllTimers(s);
      this.mixer.removeMicSource(s.source);
      s.source.destroy();
    }
    this.draining.clear();
    this.current = null;
  }

  // --- internals ---

  /** The current socket's decoder died: close that socket with 4500 (the client reconnects at once) and treat it as a drop. */
  private decoderFailed(s: Session): void {
    if (this.current !== s || s.state !== "live") return;
    this.server.closeSessionSocket(s.sessionId, LIVE_MIC_CLOSE_CODES.encoderError, "encoder error");
    this.dropped(s.sessionId, "decoder failed");
  }

  /**
   * The attached socket's decoder delivered its first samples: audio is flowing again, which is what cancels the
   * reconnect grace. Counting received chunks instead would let a stream ffmpeg cannot decode (it passes the
   * container magic, the decoder dies, 4500, the client reconnects, repeat) hold the session until its expiry.
   */
  private lineAudio(s: Session): void {
    if (this.current !== s || s.state !== "live" || !s.graceTimer) return;
    this.clearTimer(s, "graceTimer");
    this.logger.info({ sessionId: s.sessionId }, "live mic audio resumed after reconnect");
  }

  private activeSession(sessionId: string): Session | null {
    const s = this.current;
    return s && s.sessionId === sessionId && s.state !== "ending" ? s : null;
  }

  /**
   * Moves `s` to `ending`: tells the client, stops input, and drains the buffered audio. The session stays
   * `current` (published as `ending`) until the drain finishes, unless a new session replaces it first.
   */
  private endSession(s: Session, reason: string, closeCode: number = LIVE_MIC_CLOSE_CODES.sessionEnded): void {
    if (s.state === "ending") return;
    this.clearTimer(s, "connectTimer");
    this.clearTimer(s, "graceTimer");
    this.clearTimer(s, "expiryTimer");
    s.state = "ending";
    this.rememberEnded(s.sessionId);
    this.server.endSession(s.sessionId, reason, closeCode);
    this.logger.info({ sessionId: s.sessionId, reason, bufferedMs: Math.round(s.source.bufferedMs) }, "live mic session ending; draining");

    s.drainTimer = setTimeout(() => {
      s.drainTimer = null;
      this.logger.warn({ sessionId: s.sessionId }, "live mic drain did not finish in time; forcing it");
      this.finishDrain(s);
    }, Math.ceil(s.source.bufferedMs) + (s.source.decoding ? LIVE_MIC_TIMESLICE_MS : 0) + this.drainMarginMs);
    s.source.drain(() => this.finishDrain(s));
    this.publish();
  }

  /** The current (ending) session stops being `current` and finishes in the background. */
  private retireCurrent(): void {
    const s = this.current;
    if (!s) return;
    this.current = null;
    this.draining.add(s);
  }

  private finishDrain(s: Session): void {
    this.clearAllTimers(s);
    this.mixer.removeMicSource(s.source);
    s.source.destroy();
    this.draining.delete(s);
    if (this.current === s) {
      this.current = null;
      this.logger.info({ sessionId: s.sessionId }, "live mic session ended");
      this.publish();
    }
  }

  /** Ends `s` at its expiresAt; re-arms itself when the delay exceeds what one setTimeout can wait. */
  private armExpiryTimer(s: Session): void {
    const remainingMs = s.expiresAtMs - this.now();
    s.expiryTimer = setTimeout(() => {
      s.expiryTimer = null;
      if (this.current !== s || s.state === "ending") return;
      if (s.expiresAtMs > this.now()) {
        this.armExpiryTimer(s);
        return;
      }
      this.logger.info({ sessionId: s.sessionId }, "live mic session reached its expiry");
      this.endSession(s, LIVE_MIC_ENDING_REASONS.expired);
    }, Math.max(0, Math.min(MAX_TIMER_MS, remainingMs)));
  }

  private rememberEnded(sessionId: string): void {
    if (this.recentlyEnded.includes(sessionId)) return;
    this.recentlyEnded.push(sessionId);
    if (this.recentlyEnded.length > RECENTLY_ENDED_LIMIT) this.recentlyEnded.shift();
  }

  private clearTimer(s: Session, key: "connectTimer" | "graceTimer" | "expiryTimer" | "drainTimer"): void {
    const timer = s[key];
    if (timer) clearTimeout(timer);
    s[key] = null;
  }

  private clearAllTimers(s: Session): void {
    this.clearTimer(s, "connectTimer");
    this.clearTimer(s, "graceTimer");
    this.clearTimer(s, "expiryTimer");
    this.clearTimer(s, "drainTimer");
  }
}
