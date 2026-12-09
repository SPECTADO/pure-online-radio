import { createHash, timingSafeEqual } from "node:crypto";
import {
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_CONNECT_TIMEOUT_MS,
  LIVE_MIC_DEFAULT_MUSIC_VOLUME,
  LIVE_MIC_ENDING_REASONS,
  LIVE_MIC_LEVELS_INTERVAL_MS,
  LIVE_MIC_MAX_SESSIONS,
  LIVE_MIC_RECONNECT_GRACE_MS,
  LIVE_MIC_START_CAP_REACHED_ERROR,
  LIVE_MIC_TALKING_HOLD_MS,
  LIVE_MIC_TALKING_THRESHOLD_DB,
  LIVE_MIC_TIMESLICE_MS,
  type LiveLevelsStatus,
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
  /** Called with the talking flags whenever one of them or the session list changes (`live.levels`). */
  publishLevels?: (levels: Omit<LiveLevelsStatus, "ts">) => void;
  /** At most this many sessions not `ending` at once (LIVE_MIC_MAX_SESSIONS; tests lower it). */
  maxSessions?: number;
  /** Talking-flag evaluation period (LIVE_MIC_LEVELS_INTERVAL_MS). */
  levelsIntervalMs?: number;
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
   * A new session waits for the tail of the SAME user's previous session (or of the session it replaced) to play
   * out when that tail is at most this long;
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
  /** The issuing user's sessionVersion, reported back so the api can stop a session revoked since. */
  sessionVersion: number | null;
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
  /** When the on-air level last reached the talking threshold (see tickLevels). */
  lastLoudAtMs: number | null;
  talking: boolean;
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
 * Several sessions can be on air at once (v0.4.0), each with its own MicSource that the mixer sums:
 *  - at most `maxSessions` (LIVE_MIC_MAX_SESSIONS) sessions that are not `ending`;
 *  - one per user: a live.start whose userId already has a session on air ends that session first ("replaced by
 *    your new session") -- a new tab or device replaces your own;
 *  - with the cap reached by other users, live.start is refused (ack ok:false, LIVE_MIC_START_CAP_REACHED_ERROR)
 *    unless it names one of them in `replaceSessionId`, which is ended "taken over". The api checks who may do
 *    that (ownership or live.manageOthers); the encoder trusts the command.
 * A replaced session still draining plays its tail out first and the new session of the same user starts right
 * after it (no cut, no overlap of one person's two tabs); only a backlog longer than `maxTailWaitMs` is faded out
 * within one frame instead. Other presenters' tails never hold a new session back -- presenters overlap freely.
 *
 * Every ~LIVE_MIC_LEVELS_INTERVAL_MS each session's on-air peak decides its `talking` flag, published on
 * `live.levels` only when a flag or the session list changes.
 *
 * Every change is published as a `live.state` snapshot. The token is kept only as a SHA-256 digest (compared in
 * constant time) and never logged.
 */
export class LiveMicController implements LiveMicSessionHandler {
  /** Every published session, oldest first, including `ending` ones until their tail has drained. */
  private readonly sessions = new Map<string, Session>();
  /** Ended sessions replaced by a newer session of the same user (or kicked), still playing out but no longer published. */
  private readonly draining = new Set<Session>();
  private readonly recentlyEnded: string[] = [];
  private musicVolume: number;
  private readonly mixer: MicMixer;
  private readonly server: MicSocketServer;
  private readonly publishState: (snapshot: LiveStateSnapshot) => void;
  private readonly publishLevels: ((levels: Omit<LiveLevelsStatus, "ts">) => void) | null;
  private readonly maxSessions: number;
  private readonly levelsIntervalMs: number;
  private levelsTimer: NodeJS.Timeout | null = null;
  /** Signature of the last published `live.levels` ("" = nothing published or the empty list). */
  private lastLevelsSignature = "";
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
    this.publishLevels = options.publishLevels ?? null;
    this.maxSessions = options.maxSessions ?? LIVE_MIC_MAX_SESSIONS;
    this.levelsIntervalMs = options.levelsIntervalMs ?? LIVE_MIC_LEVELS_INTERVAL_MS;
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
    const sessions: LiveSessionInfo[] = [...this.sessions.values()].map((s) => ({
      sessionId: s.sessionId,
      userId: s.userId,
      sessionVersion: s.sessionVersion,
      userName: s.userName,
      startedAt: s.startedAt,
      expiresAt: s.expiresAt,
      state: s.state,
    }));
    return { sessions, musicVolume: this.musicVolume };
  }

  /** How many sessions are on air (not `ending`): the heartbeat's `activeSlots.micSessions`. */
  get onAirCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) if (s.state !== "ending") n += 1;
    return n;
  }

  /**
   * How long until the mic audio captured up to now has been played into the mix: the largest
   * `MicSource.playoutLagMs()` of every session, on air or still draining (0 when no mic is on air or none has
   * delivered audio yet). QueueController waits this long before a presenter-initiated song change, so the next song
   * never starts over any presenter's last words.
   */
  micPlayoutLagMs(): number {
    let lag = 0;
    for (const s of this.sessions.values()) lag = Math.max(lag, s.source.playoutLagMs());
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
    const existing = this.sessions.get(command.sessionId);
    if (existing && existing.state !== "ending") return; // duplicate delivery of the same start
    if (this.recentlyEnded.includes(command.sessionId)) {
      // A late or redelivered start must not resurrect a session that was already stopped.
      throw new Error("live mic session already ended");
    }
    const onAir = [...this.sessions.values()].filter((s) => s.state !== "ending");
    // One session per user: the user's session on air (another tab/device) is replaced, no flag needed.
    const own = command.userId !== null ? onAir.filter((s) => s.userId === command.userId) : [];
    const kicked = command.replaceSessionId
      ? onAir.find((s) => s.sessionId === command.replaceSessionId && !own.includes(s)) ?? null
      : null;
    const others = onAir.length - own.length - (kicked ? 1 : 0);
    if (others >= this.maxSessions) {
      // Publish the state first (the ack follows the throw) so the api learns who is on air and can answer 409.
      this.publish();
      throw new Error(`${LIVE_MIC_START_CAP_REACHED_ERROR} (${this.maxSessions})`);
    }
    const expiresAtMs = Date.parse(command.expiresAt);
    if (!(expiresAtMs > this.now())) {
      throw new Error("live mic session already expired");
    }

    for (const old of own) {
      this.logger.info({ sessionId: old.sessionId, by: command.sessionId, userId: command.userId }, "live mic session replaced by the same user's new session");
      this.endSession(old, LIVE_MIC_ENDING_REASONS.replaced, LIVE_MIC_CLOSE_CODES.sessionEnded, false);
    }
    if (kicked) {
      this.logger.info({ sessionId: kicked.sessionId, by: command.sessionId }, "live mic session taken over");
      this.endSession(kicked, LIVE_MIC_ENDING_REASONS.takenOver, LIVE_MIC_CLOSE_CODES.sessionEnded, false);
    }

    // The same user's earlier session (stopped or replaced a moment ago) -- or the session this one kicked -- plays
    // its tail out, normally up to the playout buffer's ~0.85 s, and the new session starts playing only after it,
    // so the last words are never cut and one person's two tabs never overlap. Those sessions stop being published.
    // Other presenters' tails are not waited for: several presenters overlap freely. Only an unusually long backlog
    // (after an uplink stall) is faded out within one frame instead, so the new session is not held back by it.
    const isPredecessor = (s: Session) =>
      s === kicked || (command.userId !== null && s.userId === command.userId);
    for (const s of [...this.sessions.values()]) {
      if (s.state === "ending" && isPredecessor(s)) this.retire(s);
    }
    const tails: MicSource[] = [];
    for (const old of this.draining) {
      if (!isPredecessor(old) || old.source.done) continue;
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
      sessionVersion: command.sessionVersion ?? null,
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
      lastLoudAtMs: null,
      talking: false,
    };
    session.connectTimer = setTimeout(() => {
      session.connectTimer = null;
      if (this.isPublished(session) && session.state === "connecting") {
        this.logger.warn({ sessionId: session.sessionId }, "live mic session never connected; ending it");
        this.endSession(session, LIVE_MIC_ENDING_REASONS.connectTimeout);
      }
    }, this.connectTimeoutMs);
    this.armExpiryTimer(session);

    source.onDecoderFailed = () => this.decoderFailed(session);
    source.onLineAudio = () => this.lineAudio(session);
    this.sessions.set(session.sessionId, session);
    this.mixer.addMicSource(source);
    this.ensureLevelsTimer();
    this.logger.info(
      {
        sessionId: session.sessionId,
        userId: session.userId,
        userName: session.userName,
        expiresAt: session.expiresAt,
        onAir: this.onAirCount,
      },
      "live mic session authorized; waiting for the browser",
    );
    this.publish();
  }

  async handleLiveStop(command: LiveStopCommand): Promise<void> {
    const s = this.sessions.get(command.sessionId);
    if (!s) {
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
    return this.sessions.has(sessionId) || this.recentlyEnded.includes(sessionId);
  }

  authorize(sessionId: string, token: string): LiveMicAuthResult {
    const s = this.sessions.get(sessionId);
    if (!s) {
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
    const s = this.sessions.get(sessionId);
    if (!s || s.state !== "live") return;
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
      if (this.isPublished(s) && s.state !== "ending") {
        this.logger.warn({ sessionId }, "live mic did not reconnect in time; ending the session");
        this.endSession(s, LIVE_MIC_ENDING_REASONS.reconnectTimeout);
      }
    }, this.reconnectGraceMs);
    this.publish();
  }

  stats(sessionId: string): Omit<LiveMicStatsMessage, "type"> | null {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    return { state: s.state, ...s.source.stats(), levelDb: s.source.takeLevelDb() };
  }

  /** Ends everything immediately (process shutdown). */
  shutdown(): void {
    const all = [...this.draining, ...this.sessions.values()];
    for (const s of all) {
      this.clearAllTimers(s);
      this.mixer.removeMicSource(s.source);
      s.source.destroy();
    }
    this.draining.clear();
    this.sessions.clear();
    this.stopLevelsTimer();
  }

  // --- internals ---

  /** The current socket's decoder died: close that socket with 4500 (the client reconnects at once) and treat it as a drop. */
  private decoderFailed(s: Session): void {
    if (!this.isPublished(s) || s.state !== "live") return;
    this.server.closeSessionSocket(s.sessionId, LIVE_MIC_CLOSE_CODES.encoderError, "encoder error");
    this.dropped(s.sessionId, "decoder failed");
  }

  /**
   * The attached socket's decoder delivered its first samples: audio is flowing again, which is what cancels the
   * reconnect grace. Counting received chunks instead would let a stream ffmpeg cannot decode (it passes the
   * container magic, the decoder dies, 4500, the client reconnects, repeat) hold the session until its expiry.
   */
  private lineAudio(s: Session): void {
    if (!this.isPublished(s) || s.state !== "live" || !s.graceTimer) return;
    this.clearTimer(s, "graceTimer");
    this.logger.info({ sessionId: s.sessionId }, "live mic audio resumed after reconnect");
  }

  private activeSession(sessionId: string): Session | null {
    const s = this.sessions.get(sessionId);
    return s && s.state !== "ending" ? s : null;
  }

  /** Whether `s` is still the published session under its id (not drained, not retired). */
  private isPublished(s: Session): boolean {
    return this.sessions.get(s.sessionId) === s;
  }

  /**
   * Moves `s` to `ending`: tells the client, stops input, and drains the buffered audio. The session stays published
   * (as `ending`) until the drain finishes, unless a newer session of the same user retires it first. `publish` is
   * false when the caller publishes once itself after several changes.
   */
  private endSession(
    s: Session,
    reason: string,
    closeCode: number = LIVE_MIC_CLOSE_CODES.sessionEnded,
    publish = true,
  ): void {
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
    if (publish) this.publish();
  }

  /** An ending session stops being published and finishes in the background. */
  private retire(s: Session): void {
    if (!this.isPublished(s)) return;
    this.sessions.delete(s.sessionId);
    this.draining.add(s);
  }

  private finishDrain(s: Session): void {
    this.clearAllTimers(s);
    this.mixer.removeMicSource(s.source);
    s.source.destroy();
    this.draining.delete(s);
    if (this.isPublished(s)) {
      this.sessions.delete(s.sessionId);
      this.logger.info({ sessionId: s.sessionId }, "live mic session ended");
      this.publish();
    }
  }

  // --- talking flags (live.levels) ---

  private ensureLevelsTimer(): void {
    if (this.levelsTimer || !this.publishLevels) return;
    this.levelsTimer = setInterval(() => this.tickLevels(), this.levelsIntervalMs);
    this.levelsTimer.unref?.();
  }

  private stopLevelsTimer(): void {
    if (this.levelsTimer) clearInterval(this.levelsTimer);
    this.levelsTimer = null;
  }

  /**
   * Re-evaluates every published session's talking flag from its on-air peak and publishes `live.levels` when a flag
   * or the session list changed. Stops itself (after publishing the empty list) once no session is left.
   */
  tickLevels(): void {
    const now = this.now();
    const levels: LiveLevelsStatus["sessions"] = [];
    for (const s of this.sessions.values()) {
      const levelDb = s.source.takeAirLevelDb();
      if (s.state !== "ending" && levelDb >= LIVE_MIC_TALKING_THRESHOLD_DB) s.lastLoudAtMs = now;
      s.talking = s.state !== "ending" && s.lastLoudAtMs !== null && now - s.lastLoudAtMs <= LIVE_MIC_TALKING_HOLD_MS;
      levels.push({ sessionId: s.sessionId, userId: s.userId, talking: s.talking });
    }
    const signature = levels.map((l) => `${l.sessionId}:${l.talking ? 1 : 0}`).join(",");
    if (signature !== this.lastLevelsSignature) {
      this.lastLevelsSignature = signature;
      try {
        this.publishLevels?.({ sessions: levels });
      } catch (err) {
        this.logger.error({ err }, "failed to publish live mic levels");
      }
    }
    if (this.sessions.size === 0 && this.draining.size === 0) this.stopLevelsTimer();
  }

  /** Ends `s` at its expiresAt; re-arms itself when the delay exceeds what one setTimeout can wait. */
  private armExpiryTimer(s: Session): void {
    const remainingMs = s.expiresAtMs - this.now();
    s.expiryTimer = setTimeout(() => {
      s.expiryTimer = null;
      if (!this.isPublished(s) || s.state === "ending") return;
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
