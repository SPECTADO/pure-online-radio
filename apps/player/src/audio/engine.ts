import type Hls from "hls.js";
import { isStreamFailurePause, liveEdgeUrl, type StreamSource } from "../lib/stream";

type HlsStatic = typeof Hls;

export interface AudioEngineEvents {
  /** null clears a previously reported error once the stream recovers on its own. */
  onError(message: string | null): void;
  /**
   * The <audio> element is the source of truth for play/pause: the OS, lock screen, headset or Media Session can
   * pause it, and play() can be rejected -- reported back so the UI follows.
   */
  onPlayingChange(playing: boolean): void;
  /**
   * true when the current stream fails (hls.js fatal error, a missing playlist, the Icecast mount's
   * error/ended/stall) and the engine starts reconnecting; false once it plays again, the listener pauses or the
   * engine is replaced. The player re-reads GET /public/stream meanwhile: the output may have been switched off
   * while the other one runs.
   */
  onStreamFailingChange(failing: boolean): void;
}

/** Load control for the stream, driven by the playing state so an idle listener downloads nothing
 * and a resume after a pause rejoins the live edge instead of continuing from the old position. */
interface StreamControl {
  resume: () => void;
  suspend: () => void;
  /**
   * The engine recovers from a failed source itself (its `error` handler reconnects), so a play() rejected because
   * the source could not load must not flip the UI to paused. Icecast: a mount is briefly missing while the encoder
   * (re)connects, e.g. right after the operator switched the output. HLS: while hls.js itself is still being
   * fetched nothing is attached yet.
   */
  retriesSourceErrors?: boolean;
}

/** What an engine needs from its owner: the element plus the shared state and retry helpers. */
interface EngineContext {
  audio: HTMLAudioElement;
  isPlaying: () => boolean;
  onError: (message: string | null) => void;
  /** Reports that the stream failed and a reconnect is under way (see onStreamFailingChange). */
  reportFailure: () => void;
  setControl: (control: StreamControl | null) => void;
  /** Call right before the engine itself reloads or detaches a playing element: the `pause` that follows is ours. */
  markOwnReload: () => void;
  /** An extra "ignore this pause" rule of the running engine (Icecast: a dropped stream is reconnected). */
  setPauseGuard: (guard: (() => boolean) | null) => void;
  resumeIfPlaying: () => void;
  scheduleRetry: (fn: () => void) => void;
  resetBackoff: () => void;
  clearRetry: () => void;
}

const INITIAL_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;
/** Icecast: a `waiting`/`stalled` playback that has not moved on after this long is reconnected. */
const ICECAST_STALL_TIMEOUT_MS = 10_000;
const HLS_MIME = "application/vnd.apple.mpegurl";

/** hls.js, fetched once and only when an HLS stream is really played in a browser without native HLS. */
let hlsModule: Promise<HlsStatic> | null = null;
function loadHls(): Promise<HlsStatic> {
  hlsModule ??= import("hls.js/light").then((m) => m.default);
  // A failed download must not be remembered: the next retry asks again.
  hlsModule.catch(() => {
    hlsModule = null;
  });
  return hlsModule;
}

/**
 * Whether to hand the playlist to the browser instead of hls.js: Safari and every iOS browser (WebKit), and any
 * browser that plays HLS but has no Media Source Extensions for hls.js to use. Other browsers that report native
 * HLS (recent Chromium) still get hls.js, which this stack's HLS output is tested with.
 */
export function prefersNativeHls(probe: {
  canPlayNative: boolean;
  appleVendor: boolean;
  hasMediaSource: boolean;
}): boolean {
  return probe.canPlayNative && (probe.appleVendor || !probe.hasMediaSource);
}

function nativeHlsProbe(audio: HTMLAudioElement) {
  const w = window as unknown as { MediaSource?: unknown; ManagedMediaSource?: unknown };
  return {
    canPlayNative: audio.canPlayType(HLS_MIME) !== "",
    appleVendor: /apple/i.test(navigator.vendor ?? ""),
    hasMediaSource: !!(w.MediaSource ?? w.ManagedMediaSource),
  };
}

const playableContentTypes = new Map<string, boolean>();

/** Whether this browser can play a Content-Type at all, probed once per type on a detached element. */
function canPlayContentType(contentType: string): boolean {
  if (!contentType) return true;
  let playable = playableContentTypes.get(contentType);
  if (playable === undefined) {
    playable = document.createElement("audio").canPlayType(contentType) !== "";
    playableContentTypes.set(contentType, playable);
  }
  return playable;
}

/**
 * Owns a plain <audio> element and plays the station's ACTIVE output, swapping engines when it changes:
 *  - HLS: the live HLS stream natively where the browser does that well (Safari, iOS), else via hls.js, which is
 *    downloaded on the first Play only. Nothing is fetched until the first Play; Pause stops fetching and the next
 *    Play jumps back to the live edge.
 *  - Icecast: the chosen mount as a plain progressive stream. Play opens a fresh connection at the live edge, Pause
 *    closes it (Icecast counts open connections as listeners).
 * Both auto-reconnect on a stream failure (encoder restart, a transient network blip, a stale manifest, a dropped
 * Icecast source) with exponential backoff instead of leaving playback dead until the listener reloads the page.
 *
 * Moved here from the React player's AudioElement (0.9.0) with its behaviour unchanged, apart from hls.js being
 * loaded on demand.
 */
export class AudioEngine {
  readonly audio: HTMLAudioElement;
  private playing = false;
  private control: StreamControl | null = null;
  private ownReload = false;
  private pauseGuard: (() => boolean) | null = null;
  private engineKey: string | null = null;
  private stopEngine: (() => void) | null = null;

  constructor(private readonly events: AudioEngineEvents) {
    this.audio = document.createElement("audio");
    this.audio.preload = "none";
    // play/pause reporting lives outside the engines: an engine swap must not lose (or double) it.
    this.audio.addEventListener("play", () => {
      this.ownReload = false;
      this.events.onPlayingChange(true);
    });
    this.audio.addEventListener("pause", () => {
      // Fired by the engine's own reload/teardown of a playing element (load() pauses it), not by the listener.
      if (this.ownReload) {
        this.ownReload = false;
        return;
      }
      if (this.pauseGuard?.()) return;
      this.events.onPlayingChange(false);
    });
    // Audio is running again, so the reload is over: a pause from here on is a real one. Without this the flag
    // outlives a reload that fires neither `pause` nor `play` (the usual case -- load() pauses silently), and the
    // listener's next headset/lock-screen pause would be swallowed: UI on "playing", connection left open.
    this.audio.addEventListener("playing", () => {
      this.ownReload = false;
    });
  }

  setVolume(volume: number): void {
    this.audio.volume = volume;
  }

  setMuted(muted: boolean): void {
    this.audio.muted = muted;
  }

  /**
   * What to play (GET /public/stream); null while it is not known or nothing is broadcast -- nothing is attached
   * meanwhile. The engine is rebuilt only when the source really changes (the operator switched the output, the
   * listener switched quality) and, if the listener was playing, playback carries on on the new one.
   */
  setSource(source: StreamSource | null): void {
    // Of the mount's codec the engine only needs to know whether this browser can play it at all -- not the codec
    // itself. GET /public/stream reports the SAVED codec, which runs ahead of the encoder until the operator
    // applies it; keying the engine on it would reconnect every listener on a mere save. The element plays whatever
    // the mount really sends, and an applied codec change drops the mount anyway, which the reconnect picks up.
    const unplayableCodec =
      source?.engine === "icecast" && !canPlayContentType(source.contentType) ? source.codec || "live" : null;
    const key = source ? `${source.engine}\n${source.url}\n${unplayableCodec ?? ""}` : null;
    if (key === this.engineKey) return;
    this.teardownEngine();
    this.engineKey = key;
    if (!source) return;

    let retryDelayMs = INITIAL_RETRY_DELAY_MS;
    let retryTimeout: ReturnType<typeof setTimeout> | null = null;
    const audio = this.audio;
    const events = this.events;
    const ctx: EngineContext = {
      audio,
      isPlaying: () => this.playing,
      onError: (message) => events.onError(message),
      reportFailure: () => events.onStreamFailingChange(true),
      setControl: (control) => {
        this.control = control;
      },
      markOwnReload: () => {
        this.ownReload = true;
      },
      setPauseGuard: (guard) => {
        this.pauseGuard = guard;
      },
      resumeIfPlaying: () => {
        if (this.playing) {
          audio.play().catch(() => {
            // Autoplay may still be blocked without a prior user gesture -- the
            // next explicit Play click covers that, nothing more to do here.
          });
        }
      },
      // A fatal error always schedules exactly one retry: cancel any retry
      // still pending so back-to-back errors don't pile up overlapping timers.
      scheduleRetry(fn) {
        if (retryTimeout) clearTimeout(retryTimeout);
        retryTimeout = setTimeout(() => {
          retryTimeout = null;
          fn();
        }, retryDelayMs);
        retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS);
      },
      resetBackoff() {
        retryDelayMs = INITIAL_RETRY_DELAY_MS;
        events.onError(null);
        events.onStreamFailingChange(false);
      },
      clearRetry() {
        if (retryTimeout) clearTimeout(retryTimeout);
        retryTimeout = null;
      },
    };

    const teardown =
      source.engine === "hls" ? startHlsEngine(ctx, source.url) : startIcecastEngine(ctx, source.url, unplayableCodec);
    this.stopEngine = () => {
      ctx.clearRetry();
      // Whatever the engine does to detach a playing element pauses it; that pause is not the listener's.
      if (!audio.paused) this.ownReload = true;
      teardown();
      this.control = null;
      this.pauseGuard = null;
      events.onError(null);
      events.onStreamFailingChange(false);
    };

    // Swapped in while the listener is playing (output switch, quality toggle): carry on on the new engine.
    if (this.playing && this.control) {
      (this.control as StreamControl).resume();
      ctx.resumeIfPlaying();
    }
  }

  /** The listener's wish (and the element's reports): start or stop the stream. */
  setPlaying(playing: boolean): void {
    if (playing === this.playing) return;
    this.playing = playing;
    const audio = this.audio;
    if (playing) {
      this.control?.resume();
      audio.play().catch((err: unknown) => {
        // A pause() (or a newer load) interrupting play() is not a failure.
        if (err instanceof DOMException && err.name === "AbortError") return;
        // The source failed to load (or is not attached yet) and the engine is already (re)connecting.
        if (err instanceof DOMException && err.name === "NotSupportedError" && this.control?.retriesSourceErrors) {
          return;
        }
        this.events.onError(err instanceof Error ? err.message : "Playback was blocked by the browser.");
        // Rejected (autoplay policy, no source): the UI must not keep showing Stop. The owner answers with
        // setPlaying(false), which also suspends the stream.
        this.events.onPlayingChange(false);
      });
    } else {
      audio.pause();
      this.control?.suspend();
    }
  }

  destroy(): void {
    this.playing = false;
    this.teardownEngine();
    this.engineKey = null;
  }

  private teardownEngine(): void {
    this.stopEngine?.();
    this.stopEngine = null;
  }
}

/**
 * The HLS engine. Native playback is set up at once (it costs nothing until Play). The hls.js path waits for the
 * first Play: only then is hls.js downloaded and attached, so a visitor who never presses Play downloads neither
 * the library nor the playlist.
 */
function startHlsEngine(ctx: EngineContext, streamUrl: string): () => void {
  const { audio, isPlaying, onError, reportFailure, setControl, resumeIfPlaying, scheduleRetry } = ctx;

  if (prefersNativeHls(nativeHlsProbe(audio))) return startNativeHls(ctx, streamUrl);

  let cancelled = false;
  let requested = false;
  let teardown = () => {};

  function request() {
    if (requested || cancelled) return;
    requested = true;
    loadHls().then(
      (HlsLib) => {
        if (cancelled) return;
        if (HlsLib.isSupported()) {
          teardown = startHlsJs(ctx, streamUrl, HlsLib);
        } else if (audio.canPlayType(HLS_MIME)) {
          teardown = startNativeHls(ctx, streamUrl);
        } else {
          onError("This browser can't play the live stream.");
          return;
        }
        // Play was pressed while the library was on its way (the usual case): start now.
        if (isPlaying()) resumeIfPlaying();
      },
      () => {
        if (cancelled) return;
        requested = false;
        onError("Stream error -- reconnecting…");
        reportFailure();
        scheduleRetry(() => {
          if (isPlaying()) request();
        });
      },
    );
  }

  setControl({
    resume: request,
    suspend() {},
    retriesSourceErrors: true,
  });

  return () => {
    cancelled = true;
    teardown();
  };
}

/** hls.js on Media Source Extensions. Returns its teardown. Behaviour unchanged from before 0.9.0. */
function startHlsJs(ctx: EngineContext, streamUrl: string, HlsLib: HlsStatic): () => void {
  const { audio, isPlaying, onError, reportFailure, setControl, resumeIfPlaying, scheduleRetry, resetBackoff } = ctx;
  // idle: manifest only, no fragments yet; loading: fetching; suspended: paused by the listener.
  let loadState: "idle" | "loading" | "suspended" = "idle";

  function createHls(): Hls {
    return new HlsLib({ autoStartLoad: false });
  }

  let hls = createHls();

  function start(instance: Hls) {
    bind(instance);
    instance.loadSource(streamUrl);
    instance.attachMedia(audio);
    if (isPlaying()) {
      instance.startLoad(-1);
      loadState = "loading";
    } else {
      loadState = "idle";
    }
  }

  function rebuild(instance: Hls) {
    instance.destroy();
    hls = createHls();
    start(hls);
    resumeIfPlaying();
  }

  setControl({
    resume() {
      const wasSuspended = loadState === "suspended";
      loadState = "loading";
      hls.startLoad(-1);
      if (wasSuspended) {
        // The buffer and position are from before the pause: jump to the live edge once the
        // refreshed playlist is in (hls.js doesn't do it on its own, latency is unbounded).
        const instance = hls;
        instance.once(HlsLib.Events.LEVEL_UPDATED, () => {
          if (instance === hls && instance.liveSyncPosition != null) {
            audio.currentTime = instance.liveSyncPosition;
          }
        });
      }
    },
    suspend() {
      if (loadState !== "loading") return;
      loadState = "suspended";
      hls.stopLoad();
    },
  });

  // Fatal manifest-level failures (e.g. master.m3u8 404s while the encoder
  // restarts): startLoad() never re-requests the manifest (hls.js only
  // fetches it via loadSource), so it would retry nothing, no further error
  // would fire, and the page would say "reconnecting…" forever.
  const MANIFEST_ERRORS: string[] = [
    HlsLib.ErrorDetails.MANIFEST_LOAD_ERROR,
    HlsLib.ErrorDetails.MANIFEST_LOAD_TIMEOUT,
    HlsLib.ErrorDetails.MANIFEST_PARSING_ERROR,
  ];

  function bind(instance: Hls) {
    // Proof the stream is healthy again -- a fragment only loads once
    // the manifest/segments are actually reachable.
    instance.on(HlsLib.Events.FRAG_LOADED, resetBackoff);

    instance.on(HlsLib.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      onError(`Stream error (${data.type}): ${data.details} -- reconnecting…`);
      reportFailure();

      switch (data.type) {
        case HlsLib.ErrorTypes.NETWORK_ERROR:
          if (MANIFEST_ERRORS.includes(data.details)) {
            scheduleRetry(() => rebuild(instance));
            break;
          }
          scheduleRetry(() => {
            // Paused in the meantime: the next Play restarts loading itself.
            if (isPlaying()) instance.startLoad(-1);
            resumeIfPlaying();
          });
          break;
        case HlsLib.ErrorTypes.MEDIA_ERROR:
          scheduleRetry(() => {
            instance.recoverMediaError();
            resumeIfPlaying();
          });
          break;
        default:
          // Not individually recoverable -- tear down and build a fresh
          // instance rather than leaving playback dead forever.
          scheduleRetry(() => rebuild(instance));
          break;
      }
    });
  }

  start(hls);

  return () => {
    hls.destroy();
  };
}

/** The browser's own HLS (Safari, iOS). Returns its teardown. Behaviour unchanged from before 0.9.0. */
function startNativeHls(ctx: EngineContext, streamUrl: string): () => void {
  const { audio, onError, reportFailure, setControl, resumeIfPlaying, scheduleRetry, resetBackoff } = ctx;
  audio.src = streamUrl;

  // Native HLS can't be told to stop fetching: with preload="none" nothing loads until
  // Play, and after a pause the stale position is dropped by reloading the source.
  let started = false;
  let pausedOnce = false;
  setControl({
    resume() {
      started = true;
      if (!pausedOnce) return;
      pausedOnce = false;
      audio.src = streamUrl;
      audio.load();
    },
    suspend() {
      if (started) pausedOnce = true;
    },
  });

  function handleNativeError() {
    onError("Stream error -- reconnecting…");
    reportFailure();
    scheduleRetry(() => {
      audio.src = streamUrl;
      audio.load();
      resumeIfPlaying();
    });
  }

  audio.addEventListener("error", handleNativeError);
  // Native HLS has no fragment-load event to hook -- "playing" (frames
  // are actually being rendered) is the closest proxy for "recovered".
  audio.addEventListener("playing", resetBackoff);

  return () => {
    audio.removeEventListener("error", handleNativeError);
    audio.removeEventListener("playing", resetBackoff);
    audio.removeAttribute("src");
    audio.load();
  };
}

/**
 * The Icecast engine: a plain progressive stream on the <audio> element, no hls.js. Returns its teardown.
 *  - Play sets the mount URL (with a cache-buster) so every Play joins the live edge -- a paused infinite stream
 *    would otherwise resume from its stale buffer.
 *  - Pause removes the source and calls load(): pause() alone keeps the connection (and the Icecast listener) open.
 *  - error / ended / a playback stuck in waiting or stalled reconnect with the shared backoff while playing.
 */
function startIcecastEngine(ctx: EngineContext, mountUrl: string, unplayableCodec: string | null): () => void {
  const {
    audio,
    isPlaying,
    onError,
    reportFailure,
    setControl,
    markOwnReload,
    setPauseGuard,
    resumeIfPlaying,
    scheduleRetry,
    resetBackoff,
    clearRetry,
  } = ctx;

  if (unplayableCodec) {
    onError(`This browser can't play the ${unplayableCodec} stream.`);
    return () => {};
  }

  /** True while a source is attached (a connection is open or being opened). */
  let connected = false;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;

  function clearStall() {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = null;
  }

  /** Opens a fresh connection at the live edge. */
  function connect() {
    clearStall();
    // Replacing the source of a playing element pauses it; the next `play`/`playing` (or the guard) clears this.
    // Not when nothing is loaded yet (Play pressed before the output was known): there is nothing to pause.
    if (!audio.paused && audio.networkState !== audio.NETWORK_EMPTY) markOwnReload();
    audio.src = liveEdgeUrl(mountUrl);
    connected = true;
  }

  /** Closes the connection, so Icecast stops counting this listener. */
  function disconnect() {
    clearStall();
    clearRetry();
    if (!connected) return;
    connected = false;
    if (!audio.paused) markOwnReload();
    audio.removeAttribute("src");
    audio.load();
  }

  function reconnect(message: string) {
    if (!connected || !isPlaying()) return;
    clearStall();
    onError(message);
    reportFailure();
    scheduleRetry(() => {
      // Paused in the meantime: the next Play connects itself.
      if (!isPlaying()) return;
      connect();
      resumeIfPlaying();
    });
  }

  setControl({
    resume() {
      connect();
    },
    suspend() {
      disconnect();
      // The retry (if one was pending) is cancelled with the connection: "reconnecting…" would no longer be true.
      onError(null);
    },
    retriesSourceErrors: true,
  });

  // A live stream never stops on its own: when the source drops (encoder restart, output reload) the browser pauses
  // the element by itself -- Chrome fires `error` then `pause` (the proxied response is cut mid-chunk), a clean end
  // of the response gives `pause` then `ended`. Neither pause is the listener's: it must not flip the UI to paused
  // (which would also cancel the reconnect below).
  setPauseGuard(() =>
    isStreamFailurePause({
      connected,
      playing: isPlaying(),
      ended: audio.ended,
      failed: audio.error !== null,
    }),
  );

  function handleError() {
    reconnect("Stream error -- reconnecting…");
  }
  function handleEnded() {
    reconnect("Stream ended -- reconnecting…");
  }
  // waiting/stalled: give the network a moment, then reconnect if playback has not moved on meanwhile.
  function handleStall() {
    if (!connected || !isPlaying() || stallTimer) return;
    const startedAt = audio.currentTime;
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (audio.currentTime - startedAt > 1) return;
      reconnect("Stream stalled -- reconnecting…");
    }, ICECAST_STALL_TIMEOUT_MS);
  }
  function handlePlaying() {
    clearStall();
    resetBackoff();
  }

  audio.addEventListener("error", handleError);
  audio.addEventListener("ended", handleEnded);
  audio.addEventListener("waiting", handleStall);
  audio.addEventListener("stalled", handleStall);
  audio.addEventListener("playing", handlePlaying);

  return () => {
    audio.removeEventListener("error", handleError);
    audio.removeEventListener("ended", handleEnded);
    audio.removeEventListener("waiting", handleStall);
    audio.removeEventListener("stalled", handleStall);
    audio.removeEventListener("playing", handlePlaying);
    disconnect();
  };
}
