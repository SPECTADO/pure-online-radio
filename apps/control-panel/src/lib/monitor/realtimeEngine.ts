import {
  type MonitorJingle,
  type MonitorMic,
  type MonitorPrimaryRelay,
  type MonitorState,
  type MonitorTrack,
} from "@spectado/shared-types";
import { refreshAccessToken } from "../apiClient";
import { mediaAudioUrl } from "./mediaUrls";
import {
  CURVE_POINTS,
  MIC_DUCK_FLOOR,
  RESYNC,
  RealtimeNotices,
  deckCheckAction,
  expectedPositionMs,
  fadeInCurve,
  fadeOutCurve,
  isPastEnd,
  hasOpenEnd,
  isStale,
  jingleDuckEnvelope,
  msUntilFileStarts,
  jingleEnvelope,
  micDuckRamp,
  micDuckTarget,
  resyncAction,
  trackElapsedMs,
  trackKey,
  type EnvelopePoint,
  type NoticeSource,
  type ResyncTrigger,
} from "./mixModel";

/**
 * Realtime mode of the header Monitor: an approximate, browser-side re-creation of the encoder's mix, driven by
 * `radio.encoder.status.monitor`. It loads the same library files the encoder plays, positions them by the
 * encoder clock, and replays the crossfades, the jingle overlay with its duck, and the mic duck. Orientation
 * monitoring only (about +/-0.3 s); Stream mode is the real output. See docs/adr/0008-control-panel-monitor.md.
 *
 * Graph (every envelope scheduled on AudioContext.currentTime, never with timers):
 *
 *   deck A, deck B (primary): <audio> -> MediaElementSource -> seekGain -> envGain ┐
 *                                                                                  micDuck -> jingleDuck ┐
 *   deck J (jingle):          <audio> -> MediaElementSource -> seekGain -> envGain ───────────────────── master -> output -> destination
 *
 * `seekGain` dips around a corrective seek, `envGain` carries the fade curves, `master` fades out when the state goes
 * stale, `output` is the user's volume (and preview mute). A relay is a plain <audio> outside the graph (upstream
 * streams rarely send CORS headers, and a MediaElementSource would then output silence); its element volume mirrors
 * the ducks approximately.
 */

/** A deck the new state no longer wants: snapped out over this long (the encoder's own fades are covered above). */
const DROP_FADE_MS = 200;
/** A hard cut in the encoder (fadeInMs 0, silence, relay entry): a click-free near-instant fade. */
const HARD_CUT_MS = 30;
const STALE_FADE_MS = 1_000;
const UNSTALE_FADE_MS = 300;
const VOLUME_TIME_CONSTANT_S = 0.02;

export type RealtimeEngineStatus = "waiting" | "playing" | "stale";

export interface RealtimeEngineCallbacks {
  /** Encoder clock now (local clock + the measured offset). */
  encoderNow: () => number;
  onStatus: (status: RealtimeEngineStatus, notice: string | null) => void;
  /** The upstream URL of an external stream (GET /external-streams/:id). */
  resolveRelayUrl: (relayId: string) => Promise<string>;
}

type DeckRole = "incoming" | "outgoing" | "jingle" | "dropping";

interface Deck {
  readonly name: "A" | "B" | "J";
  readonly el: HTMLAudioElement;
  readonly seekGain: GainNode;
  readonly envGain: GainNode;
  /** trackKey of the loaded mount, or null when idle. */
  key: string | null;
  track: MonitorTrack | null;
  url: string | null;
  role: DeckRole | null;
  /** What the current envelope was scheduled for; the same envelope is never rescheduled. */
  envKey: string | null;
  /** Bumped on every load/stop, so a stale timer or promise can tell it lost the deck. */
  generation: number;
  firstPlayingPending: boolean;
  needsRecovery: boolean;
  lastSeekAt: number;
  authRetried: boolean;
  /** Pending delayed start of a deck loaded before the encoder's file has started (msUntilFileStarts). */
  startTimer: ReturnType<typeof setTimeout> | null;
}

type SinkCapableContext = AudioContext & { setSinkId?: (sinkId: string) => Promise<void> };
type SinkCapableElement = HTMLAudioElement & { setSinkId?: (sinkId: string) => Promise<void> };

export class RealtimeEngine {
  private readonly ctx: SinkCapableContext;
  private readonly decks: { A: Deck; B: Deck; J: Deck };
  private readonly micDuck: GainNode;
  private readonly jingleDuck: GainNode;
  private readonly master: GainNode;
  private readonly output: GainNode;
  private readonly relayEl: SinkCapableElement;
  private relayKey: string | null = null;

  private state: MonitorState | null = null;
  private lastReceivedLocalMs: number | null = null;
  private stale = false;
  private lastMic: Pick<MonitorMic, "ducked" | "musicVolume"> | null = null;
  private volume = 1;
  private muted = false;
  private readonly notices = new RealtimeNotices();
  private status: RealtimeEngineStatus = "waiting";
  private readonly checkTimer: ReturnType<typeof setInterval>;
  private disposed = false;

  /** `ctx` must have been created (or resumed) inside the user's click (autoplay policy). */
  constructor(
    ctx: AudioContext,
    private readonly callbacks: RealtimeEngineCallbacks,
  ) {
    this.ctx = ctx as SinkCapableContext;
    this.output = ctx.createGain();
    this.master = ctx.createGain();
    this.jingleDuck = ctx.createGain();
    this.micDuck = ctx.createGain();
    this.micDuck.connect(this.jingleDuck).connect(this.master).connect(this.output).connect(ctx.destination);
    this.decks = {
      A: this.createDeck("A", this.micDuck),
      B: this.createDeck("B", this.micDuck),
      J: this.createDeck("J", this.master),
    };
    this.relayEl = new Audio() as SinkCapableElement;
    this.relayEl.addEventListener("error", this.handleRelayError);
    this.checkTimer = setInterval(() => this.check("tick"), RESYNC.checkIntervalMs);
    document.addEventListener("visibilitychange", this.handleVisibility);
    this.emitStatus();
  }

  /** Applies a (newer) encoder state. The caller filters out-of-order states (mixModel.isNewerState). */
  apply(state: MonitorState, receivedLocalMs: number = Date.now()): void {
    if (this.disposed) return;
    this.state = state;
    this.lastReceivedLocalMs = receivedLocalMs;
    if (isStale(receivedLocalMs, Date.now())) {
      // A snapshot that was already old when fetched: nothing reliable to play yet.
      this.check("tick");
      return;
    }
    if (this.stale) {
      this.stale = false;
      this.rampParam(this.master.gain, 1, UNSTALE_FADE_MS);
    }
    const now = this.callbacks.encoderNow();
    this.applyPrimary(state, now);
    this.applyJingle(state.jingle, now);
    this.applyMic(state.mic);
    this.updateRelayVolume();
    this.check("tick");
  }

  setVolume(volume: number): void {
    this.volume = Math.min(1, Math.max(0, volume));
    this.applyOutputLevel();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyOutputLevel();
  }

  /** Routes the output to a device ("" = system default). Rejects if the browser can't or the device is gone. */
  async setSinkId(deviceId: string): Promise<void> {
    if (!this.ctx.setSinkId) {
      if (deviceId === "") return;
      throw new Error("This browser can't choose an output device for Realtime monitoring.");
    }
    await this.ctx.setSinkId(deviceId);
    if (this.relayEl.setSinkId) await this.relayEl.setSinkId(deviceId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.checkTimer);
    document.removeEventListener("visibilitychange", this.handleVisibility);
    for (const deck of Object.values(this.decks)) this.unloadDeck(deck);
    this.relayEl.removeEventListener("error", this.handleRelayError);
    this.stopRelay();
    void this.ctx.close().catch(() => {});
  }

  // --- Primary bus -------------------------------------------------------------------------------------------

  private applyPrimary(state: MonitorState, now: number): void {
    const primary = state.primary;
    const primaryDecks = [this.decks.A, this.decks.B];

    if (primary.kind !== "relay") this.stopRelay();
    if (primary.kind !== "track") {
      for (const deck of primaryDecks) this.dropDeck(deck, HARD_CUT_MS);
      if (primary.kind === "relay") this.startRelay(primary);
      return;
    }

    type Wanted = { track: MonitorTrack; role: "incoming" | "outgoing"; fadeStartedAt?: string; fadeOutMs?: number };
    const wanted: Wanted[] = [{ track: primary.track, role: "incoming" }];
    const out = primary.outgoing;
    if (out && trackElapsedMs({ startedAt: out.fadeStartedAt }, now) < out.fadeOutMs && !isPastEnd(out.track, now)) {
      wanted.push({ track: out.track, role: "outgoing", fadeStartedAt: out.fadeStartedAt, fadeOutMs: out.fadeOutMs });
    }

    const wantedKeys = new Set(wanted.map((w) => trackKey(w.track)));
    const assigned = new Map<Deck, Wanted>();
    for (const w of wanted) {
      const deck = primaryDecks.find((d) => d.key === trackKey(w.track) && !assigned.has(d));
      if (deck) assigned.set(deck, w);
    }
    for (const w of wanted) {
      if ([...assigned.values()].includes(w)) continue;
      const free = primaryDecks.find((d) => !assigned.has(d) && (d.key === null || !wantedKeys.has(d.key)));
      if (free) assigned.set(free, w);
    }
    const dropMs = primary.track.fadeInMs > 0 ? DROP_FADE_MS : HARD_CUT_MS;
    for (const deck of primaryDecks) {
      if (!assigned.has(deck)) this.dropDeck(deck, dropMs);
    }

    for (const [deck, w] of assigned) {
      const key = trackKey(w.track);
      if (deck.key !== key) {
        if (isPastEnd(w.track, now)) {
          this.dropDeck(deck, HARD_CUT_MS);
          continue;
        }
        this.loadDeck(deck, w.track, mediaAudioUrl(w.track.mediaKind, w.track.mediaId));
      }
      if (w.role === "incoming") this.scheduleFadeIn(deck, w.track, now);
      else this.scheduleFadeOut(deck, key, w.fadeStartedAt!, w.fadeOutMs!, now);
    }
  }

  private scheduleFadeIn(deck: Deck, track: MonitorTrack, now: number): void {
    const envKey = `in:${trackKey(track)}`;
    if (deck.envKey === envKey) return;
    deck.envKey = envKey;
    deck.role = "incoming";
    const elapsed = trackElapsedMs(track, now);
    const param = deck.envGain.gain;
    const t = this.ctx.currentTime;
    param.cancelScheduledValues(t);
    const curve = fadeInCurve(elapsed, track.fadeInMs, CURVE_POINTS);
    if (curve) param.setValueCurveAtTime(curve, t, Math.max(0.005, (track.fadeInMs - elapsed) / 1000));
    else param.setValueAtTime(1, t);
  }

  private scheduleFadeOut(deck: Deck, key: string, fadeStartedAt: string, fadeOutMs: number, now: number): void {
    const envKey = `out:${key}@${fadeStartedAt}`;
    if (deck.envKey === envKey) return;
    // A deck that was audible fades from where it is (its fade-in may have been cut short by a skip); a deck loaded
    // just now for an in-progress crossfade (e.g. after a reload) starts from full level.
    const startGain = deck.envKey ? deck.envGain.gain.value : 1;
    deck.envKey = envKey;
    deck.role = "outgoing";
    const elapsed = now - Date.parse(fadeStartedAt);
    const curve = fadeOutCurve(elapsed, fadeOutMs, CURVE_POINTS, startGain);
    if (!curve) {
      this.dropDeck(deck, HARD_CUT_MS);
      return;
    }
    const remainingMs = Math.max(5, fadeOutMs - elapsed);
    const param = deck.envGain.gain;
    const t = this.ctx.currentTime;
    param.cancelScheduledValues(t);
    param.setValueCurveAtTime(curve, t, remainingMs / 1000);
    const generation = deck.generation;
    setTimeout(() => {
      if (deck.generation === generation && deck.role === "outgoing") this.unloadDeck(deck);
    }, remainingMs + 50);
  }

  // --- Jingle overlay ----------------------------------------------------------------------------------------

  private applyJingle(jingle: MonitorJingle | null, now: number): void {
    const deck = this.decks.J;
    if (!jingle) {
      if (deck.key) {
        this.dropDeck(deck, DROP_FADE_MS);
        this.rampParam(this.jingleDuck.gain, 1, DROP_FADE_MS);
      }
      return;
    }
    // The jingle plays its whole file from 0 with no fade-in curve of its own beyond the envelope below.
    const track: MonitorTrack = {
      mediaKind: "JINGLE",
      mediaId: jingle.jingleId,
      title: jingle.title,
      startedAt: jingle.startedAt,
      startOffsetMs: 0,
      fileDurationMs: jingle.durationMs,
      fadeInMs: 0,
    };
    const key = trackKey(track);
    const elapsed = trackElapsedMs(track, now);
    if (elapsed >= jingle.durationMs) {
      if (deck.key) this.dropDeck(deck, HARD_CUT_MS);
      this.rampParam(this.jingleDuck.gain, 1, HARD_CUT_MS);
      return;
    }
    if (deck.key !== key) this.loadDeck(deck, track, mediaAudioUrl("JINGLE", jingle.jingleId));
    const envKey = `jingle:${key}`;
    if (deck.envKey === envKey) return;
    deck.envKey = envKey;
    deck.role = "jingle";
    const points = jingleEnvelope(elapsed, jingle.durationMs, jingle.fadeInMs, jingle.fadeOutMs);
    this.scheduleEnvelope(deck.envGain.gain, points);
    this.scheduleEnvelope(this.jingleDuck.gain, jingleDuckEnvelope(points, jingle.duckDb));
    const generation = deck.generation;
    setTimeout(
      () => {
        if (deck.generation === generation) this.unloadDeck(deck);
      },
      jingle.durationMs - elapsed + 50,
    );
  }

  private scheduleEnvelope(param: AudioParam, points: readonly EnvelopePoint[]): void {
    const t = this.ctx.currentTime;
    param.cancelScheduledValues(t);
    points.forEach((p, i) => {
      if (i === 0) param.setValueAtTime(p.gain, t);
      else param.linearRampToValueAtTime(p.gain, t + p.atMs / 1000);
    });
  }

  // --- Mic duck ----------------------------------------------------------------------------------------------

  /**
   * Follows the encoder mixer's own duck flag (`mic.ducked`, republished when it flips): attack when it engages,
   * release when it lets go -- the encoder's hold is already inside that flag, so nothing is held here (see
   * mixModel.micDuckRamp). exponentialRamp is linear in dB, like the encoder's MicDuck.
   */
  private applyMic(mic: MonitorMic): void {
    const ramp = micDuckRamp(this.lastMic, mic);
    this.lastMic = { ducked: mic.ducked, musicVolume: mic.musicVolume };
    if (!ramp) return;
    const param = this.micDuck.gain;
    const t = this.ctx.currentTime;
    if (ramp.rampMs <= 0) {
      param.cancelScheduledValues(t);
      param.setValueAtTime(ramp.target, t);
      return;
    }
    const current = Math.max(MIC_DUCK_FLOOR, param.value);
    param.cancelScheduledValues(t);
    param.setValueAtTime(current, t);
    param.exponentialRampToValueAtTime(ramp.target, t + ramp.rampMs / 1000);
  }

  // --- Relay -------------------------------------------------------------------------------------------------

  private startRelay(relay: MonitorPrimaryRelay): void {
    const key = `${relay.relayId}@${relay.startedAt}`;
    if (this.relayKey === key) return;
    this.stopRelay();
    this.relayKey = key;
    this.updateRelayVolume();
    this.callbacks
      .resolveRelayUrl(relay.relayId)
      .then((url) => {
        if (this.relayKey !== key || this.disposed) return;
        this.relayEl.src = url;
        return this.relayEl.play();
      })
      .catch((err: unknown) => {
        if (this.relayKey !== key || (err instanceof DOMException && err.name === "AbortError")) return;
        this.failRelay();
      });
  }

  private stopRelay(): void {
    if (!this.relayKey) return;
    this.relayKey = null;
    this.relayEl.pause();
    this.relayEl.removeAttribute("src");
    this.relayEl.load();
    this.clearNotice("relay");
  }

  private handleRelayError = (): void => {
    if (this.relayKey && this.relayEl.getAttribute("src")) this.failRelay();
  };

  private failRelay(): void {
    this.setNotice("relay", "Relay not available in Realtime -- use Stream to hear it.");
  }

  private updateRelayVolume(): void {
    const mic = this.state?.mic;
    const micFactor = mic?.ducked ? micDuckTarget(mic.musicVolume) : 1;
    const level = this.muted || this.stale ? 0 : this.volume * micFactor * this.jingleDuck.gain.value;
    this.relayEl.volume = Math.min(1, Math.max(0, level));
  }

  // --- Decks -------------------------------------------------------------------------------------------------

  private createDeck(name: Deck["name"], destination: AudioNode): Deck {
    const el = new Audio();
    // Same-origin in production (Caddy) and in vite dev (proxy); `use-credentials` also keeps the cookie and an
    // untainted MediaElementSource if apiBaseUrl ever points at another origin (the api sends credentialed CORS).
    el.crossOrigin = "use-credentials";
    el.preload = "auto";
    const source = this.ctx.createMediaElementSource(el);
    const seekGain = this.ctx.createGain();
    const envGain = this.ctx.createGain();
    envGain.gain.value = 0;
    source.connect(seekGain).connect(envGain).connect(destination);
    const deck: Deck = {
      name,
      el,
      seekGain,
      envGain,
      key: null,
      track: null,
      url: null,
      role: null,
      envKey: null,
      generation: 0,
      firstPlayingPending: false,
      needsRecovery: false,
      lastSeekAt: -Infinity,
      authRetried: false,
      startTimer: null,
    };

    el.addEventListener("loadedmetadata", () => {
      if (!deck.track) return;
      this.seekDeck(deck);
    });
    el.addEventListener("playing", () => {
      if (!deck.track) return;
      // Something plays, so the browser no longer blocks playback.
      this.clearNotice("blocked");
      if (deck.firstPlayingPending) {
        deck.firstPlayingPending = false;
        this.resyncDeck(deck, "firstPlaying");
      } else if (deck.needsRecovery) {
        deck.needsRecovery = false;
        this.resyncDeck(deck, "recovered");
      }
      this.emitStatus();
    });
    const markRecovery = () => {
      if (deck.track && !deck.firstPlayingPending) deck.needsRecovery = true;
    };
    el.addEventListener("waiting", markRecovery);
    el.addEventListener("stalled", markRecovery);
    el.addEventListener("error", () => {
      // Clearing src also fires "error"; only a failure of the current source matters.
      if (!deck.track || !el.getAttribute("src")) return;
      const generation = deck.generation;
      if (!deck.authRetried) {
        // Most likely the access cookie lapsed mid-track (a 401 on a Range request): refresh once and reload.
        deck.authRetried = true;
        void refreshAccessToken().then(() => {
          if (deck.generation !== generation || !deck.url) return;
          deck.firstPlayingPending = true;
          el.src = deck.url;
          this.playDeck(deck);
        });
        return;
      }
      // Scoped to this deck: gone as soon as the deck is reloaded or unloaded (the next track took over).
      this.setNotice(`deck:${deck.name}`, `Couldn't load "${deck.track.title}" for Realtime monitoring.`);
    });
    return deck;
  }

  private loadDeck(deck: Deck, track: MonitorTrack, url: string): void {
    deck.generation++;
    deck.key = trackKey(track);
    deck.track = track;
    deck.url = url;
    deck.role = null;
    deck.envKey = null;
    deck.firstPlayingPending = true;
    deck.needsRecovery = false;
    deck.authRetried = false;
    deck.lastSeekAt = -Infinity;
    this.clearNotice(`deck:${deck.name}`);
    const t = this.ctx.currentTime;
    deck.envGain.gain.cancelScheduledValues(t);
    deck.envGain.gain.setValueAtTime(0, t);
    deck.seekGain.gain.cancelScheduledValues(t);
    deck.seekGain.gain.setValueAtTime(1, t);
    deck.el.playbackRate = 1;
    deck.el.src = url;
    this.clearStartTimer(deck);
    // A mount seen within the encoder's start lag (a fresh crossfade, jingle or hard cut -- the usual case) must
    // not play yet: hold the element at the mount offset and start it when the encoder's file starts.
    const waitMs = msUntilFileStarts(track, this.callbacks.encoderNow());
    if (waitMs <= 0) {
      this.playDeck(deck);
      return;
    }
    const generation = deck.generation;
    deck.startTimer = setTimeout(() => {
      deck.startTimer = null;
      if (deck.generation !== generation) return;
      if (deck.el.readyState >= HTMLMediaElement.HAVE_METADATA) deck.el.currentTime = track.startOffsetMs / 1000;
      this.playDeck(deck);
    }, waitMs);
  }

  private clearStartTimer(deck: Deck): void {
    if (deck.startTimer) clearTimeout(deck.startTimer);
    deck.startTimer = null;
  }

  private playDeck(deck: Deck): void {
    const generation = deck.generation;
    deck.el.play().catch((err: unknown) => {
      if (deck.generation !== generation || (err instanceof DOMException && err.name === "AbortError")) return;
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        this.setNotice("blocked", "The browser blocked playback -- switch Realtime off and on again.");
      }
    });
  }

  /** Fades a deck out and unloads it (it becomes free for the next mount immediately). */
  private dropDeck(deck: Deck, fadeMs: number): void {
    if (!deck.key || deck.role === "dropping") return;
    deck.role = "dropping";
    deck.envKey = null;
    deck.key = null;
    this.rampParam(deck.envGain.gain, 0, fadeMs);
    const generation = deck.generation;
    setTimeout(() => {
      if (deck.generation === generation) this.unloadDeck(deck);
    }, fadeMs + 20);
  }

  private unloadDeck(deck: Deck): void {
    deck.generation++;
    this.clearStartTimer(deck);
    deck.key = null;
    deck.track = null;
    deck.url = null;
    deck.role = null;
    deck.envKey = null;
    deck.firstPlayingPending = false;
    deck.needsRecovery = false;
    const t = this.ctx.currentTime;
    deck.envGain.gain.cancelScheduledValues(t);
    deck.envGain.gain.setValueAtTime(0, t);
    deck.el.pause();
    if (deck.el.getAttribute("src")) {
      deck.el.removeAttribute("src");
      deck.el.load();
    }
    this.clearNotice(`deck:${deck.name}`);
    this.emitStatus();
  }

  // --- Drift correction --------------------------------------------------------------------------------------

  private check(trigger: ResyncTrigger): void {
    if (this.disposed) return;
    if (!this.stale && this.state && isStale(this.lastReceivedLocalMs, Date.now())) {
      this.stale = true;
      this.rampParam(this.master.gain, 0, STALE_FADE_MS);
    }
    const now = this.callbacks.encoderNow();
    for (const deck of Object.values(this.decks)) {
      if (!deck.track || deck.role === "dropping") continue;
      const action = deckCheckAction({
        pastEnd: isPastEnd(deck.track, now),
        ended: deck.el.ended,
        paused: deck.el.paused,
        firstPlayingPending: deck.firstPlayingPending,
      });
      if (action === "drop") {
        this.dropDeck(deck, HARD_CUT_MS);
        continue;
      }
      // The file is over a moment before the encoder's clock says so: play() would restart it from 0:00.
      if (action === "finished") continue;
      if (action === "play") this.playDeck(deck);
      this.resyncDeck(deck, trigger);
    }
    this.updateRelayVolume();
    this.emitStatus();
  }

  private resyncDeck(deck: Deck, trigger: ResyncTrigger): void {
    const track = deck.track;
    if (!track || deck.el.readyState < HTMLMediaElement.HAVE_METADATA || deck.el.seeking || deck.el.ended) return;
    if (deck.firstPlayingPending && trigger !== "firstPlaying") return;
    const now = this.callbacks.encoderNow();
    const driftMs = deck.el.currentTime * 1000 - expectedPositionMs(track, now);
    const action = resyncAction({
      driftMs,
      currentRate: deck.el.playbackRate,
      msSinceLastSeek: performance.now() - deck.lastSeekAt,
      trigger,
    });
    if (action.kind === "rate") deck.el.playbackRate = action.rate;
    else if (action.kind === "seek") this.seekDeck(deck, true);
  }

  /** Seeks to the expected position (plus a lead for the seek itself), optionally inside a short gain dip. */
  private seekDeck(deck: Deck, dip = false): void {
    const track = deck.track;
    if (!track) return;
    deck.lastSeekAt = performance.now();
    deck.el.playbackRate = 1;
    // The lead covers the element's resume after a seek; a deck still waiting for its delayed start has nothing
    // to resume, so it is parked exactly at the expected position (the mount offset).
    const lead = deck.startTimer ? 0 : RESYNC.seekLeadMs;
    // A podcast's duration (claimed or estimated) is no bound on the real file length.
    const target = () => {
      const position = expectedPositionMs(track, this.callbacks.encoderNow()) + lead;
      return (hasOpenEnd(track) ? position : Math.min(track.fileDurationMs, position)) / 1000;
    };
    if (!dip) {
      deck.el.currentTime = target();
      return;
    }
    const half = RESYNC.seekDipMs / 2;
    const generation = deck.generation;
    this.rampParam(deck.seekGain.gain, 0, half);
    setTimeout(() => {
      if (deck.generation !== generation) return;
      deck.el.currentTime = target();
      this.rampParam(deck.seekGain.gain, 1, half);
    }, half);
  }

  private handleVisibility = (): void => {
    if (document.visibilityState !== "visible") return;
    // Background tabs throttle timers and may starve the elements: re-check everything once.
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
    this.check("recovered");
  };

  // --- Helpers -----------------------------------------------------------------------------------------------

  private rampParam(param: AudioParam, value: number, durationMs: number): void {
    const t = this.ctx.currentTime;
    const current = param.value;
    param.cancelScheduledValues(t);
    param.setValueAtTime(current, t);
    param.linearRampToValueAtTime(value, t + Math.max(1, durationMs) / 1000);
  }

  private applyOutputLevel(): void {
    const level = this.muted ? 0 : this.volume;
    this.output.gain.setTargetAtTime(level, this.ctx.currentTime, VOLUME_TIME_CONSTANT_S);
    this.updateRelayVolume();
  }

  private setNotice(source: NoticeSource, text: string): void {
    if (this.notices.set(source, text)) this.emitStatus(true);
  }

  private clearNotice(source: NoticeSource): void {
    if (this.notices.clear(source)) this.emitStatus(true);
  }

  private emitStatus(force = false): void {
    const anyPlaying =
      this.relayKey !== null || Object.values(this.decks).some((d) => d.track !== null && d.role !== "dropping");
    const status: RealtimeEngineStatus = this.stale ? "stale" : anyPlaying || this.state ? "playing" : "waiting";
    if (!force && status === this.status) return;
    this.status = status;
    this.callbacks.onStatus(status, this.notices.current);
  }
}
