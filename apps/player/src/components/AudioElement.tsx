import { useEffect, useRef } from "react";
import Hls from "hls.js";
import { liveEdgeUrl } from "@spectado/shared-types";
import { isStreamFailurePause, type StreamSource } from "../lib/stream";

interface AudioElementProps {
  /** What to play (GET /public/stream); null while it is not known yet -- nothing is attached meanwhile. */
  source: StreamSource | null;
  playing: boolean;
  muted: boolean;
  volume: number;
  // null clears a previously-reported error once the stream recovers on its own.
  onError?: (message: string | null) => void;
  // The <audio> element is the source of truth for play/pause: the OS, lock screen, headset or
  // Media Session can pause it, and play() can be rejected -- report that back so the UI follows.
  onPlayingChange?: (playing: boolean) => void;
  /**
   * true when the current stream fails (hls.js fatal error, a missing playlist, the Icecast mount's error/ended/stall)
   * and the engine starts reconnecting; false once it plays again, the listener pauses or the engine is replaced.
   * The parent re-reads GET /public/stream meanwhile: the output may have been switched off while the other one runs.
   */
  onStreamFailingChange?: (failing: boolean) => void;
}

/** Load control for the stream, driven by the playing state so an idle listener downloads nothing
 * and a resume after a pause rejoins the live edge instead of continuing from the old position. */
interface StreamControl {
  resume: () => void;
  suspend: () => void;
  /**
   * The engine recovers from a failed source itself (its `error` handler reconnects), so a play() rejected because
   * the source could not load must not flip the UI to paused. Icecast only: a mount is briefly missing while the
   * encoder (re)connects, e.g. right after the operator switched the output.
   */
  retriesSourceErrors?: boolean;
}

/** What an engine needs from the component: the element plus the shared refs and retry helpers. */
interface EngineContext {
  audio: HTMLAudioElement;
  playingRef: { current: boolean };
  onErrorRef: { current: ((message: string | null) => void) | undefined };
  /** Reports that the stream failed and a reconnect is under way (see onStreamFailingChange). */
  reportFailure: () => void;
  controlRef: { current: StreamControl | null };
  /** Set right before the engine itself reloads or detaches a playing element: the `pause` that follows is ours. */
  ownReloadRef: { current: boolean };
  /** An extra "ignore this pause" rule of the running engine (Icecast: a dropped stream is reconnected). */
  pauseGuardRef: { current: (() => boolean) | null };
  resumeIfPlaying: () => void;
  scheduleRetry: (fn: () => void) => void;
  resetBackoff: () => void;
  clearRetry: () => void;
}

const INITIAL_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;
/** Icecast: a `waiting`/`stalled` playback that has not moved on after this long is reconnected. */
const ICECAST_STALL_TIMEOUT_MS = 10_000;

/** Wraps a plain <audio> element and plays the station's ACTIVE output, swapping engines when it changes:
 *  - HLS: the live HLS stream via hls.js where supported, falling back to the native HLS support Safari ships
 *    with. Nothing is fetched until the first Play (hls.js autoStartLoad is off; preload="none" does not affect
 *    the MSE path); Pause stops fetching and the next Play jumps back to the live edge.
 *  - Icecast: the chosen mount as a plain progressive stream. Play opens a fresh connection at the live edge, Pause
 *    closes it (Icecast counts open connections as listeners).
 * Both auto-reconnect on a stream failure (encoder restart, a transient network blip, a stale manifest, a dropped
 * Icecast source) with exponential backoff instead of leaving playback dead until the listener reloads the page. */
export function AudioElement({
  source,
  playing,
  muted,
  volume,
  onError,
  onPlayingChange,
  onStreamFailingChange,
}: AudioElementProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const onErrorRef = useRef(onError);
  const onPlayingChangeRef = useRef(onPlayingChange);
  const onStreamFailingChangeRef = useRef(onStreamFailingChange);
  const playingRef = useRef(playing);
  const controlRef = useRef<StreamControl | null>(null);
  const ownReloadRef = useRef(false);
  const pauseGuardRef = useRef<(() => boolean) | null>(null);

  useEffect(() => {
    onPlayingChangeRef.current = onPlayingChange;
  }, [onPlayingChange]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    onStreamFailingChangeRef.current = onStreamFailingChange;
  }, [onStreamFailingChange]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  // play/pause reporting lives outside the engines: an engine swap must not lose (or double) it.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    function handlePlay() {
      ownReloadRef.current = false;
      onPlayingChangeRef.current?.(true);
    }
    function handlePause() {
      // Fired by the engine's own reload/teardown of a playing element (load() pauses it), not by the listener.
      if (ownReloadRef.current) {
        ownReloadRef.current = false;
        return;
      }
      if (pauseGuardRef.current?.()) return;
      onPlayingChangeRef.current?.(false);
    }
    // Audio is running again, so the reload is over: a pause from here on is a real one. Without this the flag
    // outlives a reload that fires neither `pause` nor `play` (the usual case -- load() pauses silently), and the
    // listener's next headset/lock-screen pause would be swallowed: UI on "playing", connection left open.
    function handlePlaybackStarted() {
      ownReloadRef.current = false;
    }
    audio.addEventListener("play", handlePlay);
    audio.addEventListener("pause", handlePause);
    audio.addEventListener("playing", handlePlaybackStarted);
    return () => {
      audio.removeEventListener("play", handlePlay);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("playing", handlePlaybackStarted);
    };
  }, []);

  // Set up the engine for the current source, and only when the source really changes -- re-running this on every
  // render (e.g. because a parent passes a fresh onError closure) would tear down and rebuild the session
  // pointlessly. A change (the operator switched the output, the listener switched quality) swaps the engine and,
  // if the listener was playing, keeps playing on the new one.
  const engine = source?.engine ?? null;
  const url = source?.url ?? null;
  // Of the mount's codec the engine only needs to know whether this browser can play it at all -- not the codec
  // itself. GET /public/stream reports the SAVED codec, which runs ahead of the encoder until the operator applies
  // it; keying the engine on it would reconnect every listener on a mere save. The element plays whatever the mount
  // really sends, and an applied codec change drops the mount anyway, which the engine's reconnect picks up.
  const unplayableCodec =
    source?.engine === "icecast" && !canPlayContentType(source.contentType) ? source.codec || "live" : null;
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !engine || !url) return;

    let retryDelayMs = INITIAL_RETRY_DELAY_MS;
    let retryTimeout: ReturnType<typeof setTimeout> | null = null;

    const ctx: EngineContext = {
      audio,
      playingRef,
      onErrorRef,
      reportFailure() {
        onStreamFailingChangeRef.current?.(true);
      },
      controlRef,
      ownReloadRef,
      pauseGuardRef,
      resumeIfPlaying() {
        if (playingRef.current) {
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
        onErrorRef.current?.(null);
        onStreamFailingChangeRef.current?.(false);
      },
      clearRetry() {
        if (retryTimeout) clearTimeout(retryTimeout);
        retryTimeout = null;
      },
    };

    const teardown =
      engine === "hls" ? startHlsEngine(ctx, url) : startIcecastEngine(ctx, url, unplayableCodec);

    // Swapped in while the listener is playing (output switch, quality toggle): carry on on the new engine.
    if (playingRef.current && controlRef.current) {
      controlRef.current.resume();
      ctx.resumeIfPlaying();
    }

    return () => {
      ctx.clearRetry();
      // Whatever the engine does to detach a playing element pauses it; that pause is not the listener's.
      if (!audio.paused) ownReloadRef.current = true;
      teardown();
      controlRef.current = null;
      pauseGuardRef.current = null;
      onErrorRef.current?.(null);
      onStreamFailingChangeRef.current?.(false);
    };
  }, [engine, url, unplayableCodec]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.muted = muted;
  }, [muted]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.volume = volume;
  }, [volume]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      controlRef.current?.resume();
      audio.play().catch((err) => {
        // A pause() (or a newer load) interrupting play() is not a failure.
        if (err instanceof DOMException && err.name === "AbortError") return;
        // The source failed to load and the engine's error handler is already reconnecting.
        if (err instanceof DOMException && err.name === "NotSupportedError" && controlRef.current?.retriesSourceErrors) {
          return;
        }
        onErrorRef.current?.(
          err instanceof Error ? err.message : "Playback was blocked by the browser.",
        );
        // Rejected (autoplay policy, no source): the UI must not keep showing Pause.
        onPlayingChangeRef.current?.(false);
      });
    } else {
      audio.pause();
      controlRef.current?.suspend();
    }
  }, [playing]);

  // eslint-disable-next-line jsx-a11y/media-has-caption
  return <audio ref={audioRef} preload="none" />;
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

/** The HLS engine: hls.js, or Safari's native HLS. Returns its teardown. Unchanged behaviour from before v0.6. */
function startHlsEngine(ctx: EngineContext, streamUrl: string): () => void {
  const { audio, playingRef, onErrorRef, reportFailure, controlRef, resumeIfPlaying, scheduleRetry, resetBackoff } = ctx;

  if (Hls.isSupported()) {
    // idle: manifest only, no fragments yet; loading: fetching; suspended: paused by the listener.
    let loadState: "idle" | "loading" | "suspended" = "idle";

    function createHls(): Hls {
      return new Hls({ autoStartLoad: false });
    }

    let hls = createHls();

    function rebuild(instance: Hls) {
      instance.destroy();
      hls = createHls();
      bind(hls);
      hls.loadSource(streamUrl);
      hls.attachMedia(audio);
      if (playingRef.current) {
        hls.startLoad(-1);
        loadState = "loading";
      } else {
        loadState = "idle";
      }
      resumeIfPlaying();
    }

    controlRef.current = {
      resume() {
        const wasSuspended = loadState === "suspended";
        loadState = "loading";
        hls.startLoad(-1);
        if (wasSuspended) {
          // The buffer and position are from before the pause: jump to the live edge once the
          // refreshed playlist is in (hls.js doesn't do it on its own, latency is unbounded).
          const instance = hls;
          instance.once(Hls.Events.LEVEL_UPDATED, () => {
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
    };

    // Fatal manifest-level failures (e.g. master.m3u8 404s while the encoder
    // restarts): startLoad() never re-requests the manifest (hls.js only
    // fetches it via loadSource), so it would retry nothing, no further error
    // would fire, and the page would say "reconnecting…" forever.
    const MANIFEST_ERRORS: string[] = [
      Hls.ErrorDetails.MANIFEST_LOAD_ERROR,
      Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT,
      Hls.ErrorDetails.MANIFEST_PARSING_ERROR,
    ];

    function bind(instance: Hls) {
      // Proof the stream is healthy again -- a fragment only loads once
      // the manifest/segments are actually reachable.
      instance.on(Hls.Events.FRAG_LOADED, resetBackoff);

      instance.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        onErrorRef.current?.(`Stream error (${data.type}): ${data.details} -- reconnecting…`);
        reportFailure();

        switch (data.type) {
          case Hls.ErrorTypes.NETWORK_ERROR:
            if (MANIFEST_ERRORS.includes(data.details)) {
              scheduleRetry(() => rebuild(instance));
              break;
            }
            scheduleRetry(() => {
              // Paused in the meantime: the next Play restarts loading itself.
              if (playingRef.current) instance.startLoad(-1);
              resumeIfPlaying();
            });
            break;
          case Hls.ErrorTypes.MEDIA_ERROR:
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

    bind(hls);
    hls.loadSource(streamUrl);
    hls.attachMedia(audio);

    return () => {
      hls.destroy();
    };
  }

  if (audio.canPlayType("application/vnd.apple.mpegurl")) {
    audio.src = streamUrl;

    // Native HLS can't be told to stop fetching: with preload="none" nothing loads until
    // Play, and after a pause the stale position is dropped by reloading the source.
    let started = false;
    let pausedOnce = false;
    controlRef.current = {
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
    };

    function handleNativeError() {
      onErrorRef.current?.("Stream error -- reconnecting…");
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

  onErrorRef.current?.("This browser can't play the live stream.");
  return () => {};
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
    playingRef,
    onErrorRef,
    reportFailure,
    controlRef,
    ownReloadRef,
    pauseGuardRef,
    resumeIfPlaying,
    scheduleRetry,
    resetBackoff,
    clearRetry,
  } = ctx;

  if (unplayableCodec) {
    onErrorRef.current?.(`This browser can't play the ${unplayableCodec} stream.`);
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
    if (!audio.paused && audio.networkState !== audio.NETWORK_EMPTY) ownReloadRef.current = true;
    audio.src = liveEdgeUrl(mountUrl);
    connected = true;
  }

  /** Closes the connection, so Icecast stops counting this listener. */
  function disconnect() {
    clearStall();
    clearRetry();
    if (!connected) return;
    connected = false;
    if (!audio.paused) ownReloadRef.current = true;
    audio.removeAttribute("src");
    audio.load();
  }

  function reconnect(message: string) {
    if (!connected || !playingRef.current) return;
    clearStall();
    onErrorRef.current?.(message);
    reportFailure();
    scheduleRetry(() => {
      // Paused in the meantime: the next Play connects itself.
      if (!playingRef.current) return;
      connect();
      resumeIfPlaying();
    });
  }

  controlRef.current = {
    resume() {
      connect();
    },
    suspend() {
      disconnect();
      // The retry (if one was pending) is cancelled with the connection: "reconnecting…" would no longer be true.
      onErrorRef.current?.(null);
    },
    retriesSourceErrors: true,
  };

  // A live stream never stops on its own: when the source drops (encoder restart, output reload) the browser pauses
  // the element by itself -- Chrome fires `error` then `pause` (the proxied response is cut mid-chunk), a clean end
  // of the response gives `pause` then `ended`. Neither pause is the listener's: it must not flip the UI to paused
  // (which would also cancel the reconnect below).
  pauseGuardRef.current = () =>
    isStreamFailurePause({
      connected,
      playing: playingRef.current,
      ended: audio.ended,
      failed: audio.error !== null,
    });

  function handleError() {
    reconnect("Stream error -- reconnecting…");
  }
  function handleEnded() {
    reconnect("Stream ended -- reconnecting…");
  }
  // waiting/stalled: give the network a moment, then reconnect if playback has not moved on meanwhile.
  function handleStall() {
    if (!connected || !playingRef.current || stallTimer) return;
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
