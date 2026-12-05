import { useEffect, useRef } from "react";
import Hls from "hls.js";

interface AudioElementProps {
  playing: boolean;
  muted: boolean;
  volume: number;
  // null clears a previously-reported error once the stream recovers on its own.
  onError?: (message: string | null) => void;
  // The <audio> element is the source of truth for play/pause: the OS, lock screen, headset or
  // Media Session can pause it, and play() can be rejected -- report that back so the UI follows.
  onPlayingChange?: (playing: boolean) => void;
}

/** Load control for the stream, driven by the playing state so an idle listener downloads nothing
 * and a resume after a pause rejoins the live edge instead of continuing from the old position. */
interface StreamControl {
  resume: () => void;
  suspend: () => void;
}

const STREAM_URL = "/master.m3u8";
const INITIAL_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;

/** Wraps a plain <audio> element, feeding it the live HLS stream via hls.js
 * where supported, falling back to the native HLS support Safari ships with.
 * Nothing is fetched until the first Play (hls.js autoStartLoad is off; preload="none" does not
 * affect the MSE path); Pause stops fetching and the next Play jumps back to the live edge.
 * Both paths auto-reconnect on a fatal stream error (encoder restart, a
 * transient network blip, a stale manifest) with exponential backoff instead
 * of leaving playback dead until the listener manually reloads the page. */
export function AudioElement({ playing, muted, volume, onError, onPlayingChange }: AudioElementProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const onErrorRef = useRef(onError);
  const onPlayingChangeRef = useRef(onPlayingChange);
  const playingRef = useRef(playing);
  const controlRef = useRef<StreamControl | null>(null);

  useEffect(() => {
    onPlayingChangeRef.current = onPlayingChange;
  }, [onPlayingChange]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  // Set up the stream source exactly once — re-running this on every render
  // (e.g. because a parent passes a fresh onError closure) would tear down
  // and rebuild the HLS session pointlessly.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    function handlePlay() {
      onPlayingChangeRef.current?.(true);
    }
    function handlePause() {
      onPlayingChangeRef.current?.(false);
    }
    audio.addEventListener("play", handlePlay);
    audio.addEventListener("pause", handlePause);

    let retryDelayMs = INITIAL_RETRY_DELAY_MS;
    let retryTimeout: ReturnType<typeof setTimeout> | null = null;

    function resumeIfPlaying() {
      if (playingRef.current) {
        audio!.play().catch(() => {
          // Autoplay may still be blocked without a prior user gesture -- the
          // next explicit Play click covers that, nothing more to do here.
        });
      }
    }

    // A fatal error always schedules exactly one retry: cancel any retry
    // still pending so back-to-back errors don't pile up overlapping timers.
    function scheduleRetry(fn: () => void) {
      if (retryTimeout) clearTimeout(retryTimeout);
      retryTimeout = setTimeout(() => {
        retryTimeout = null;
        fn();
      }, retryDelayMs);
      retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS);
    }

    function resetBackoff() {
      retryDelayMs = INITIAL_RETRY_DELAY_MS;
      onErrorRef.current?.(null);
    }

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
        hls.loadSource(STREAM_URL);
        hls.attachMedia(audio!);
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
      hls.loadSource(STREAM_URL);
      hls.attachMedia(audio);

      return () => {
        controlRef.current = null;
        audio.removeEventListener("play", handlePlay);
        audio.removeEventListener("pause", handlePause);
        if (retryTimeout) clearTimeout(retryTimeout);
        hls.destroy();
      };
    }

    if (audio.canPlayType("application/vnd.apple.mpegurl")) {
      audio.src = STREAM_URL;

      // Native HLS can't be told to stop fetching: with preload="none" nothing loads until
      // Play, and after a pause the stale position is dropped by reloading the source.
      let started = false;
      let pausedOnce = false;
      controlRef.current = {
        resume() {
          started = true;
          if (!pausedOnce) return;
          pausedOnce = false;
          audio.src = STREAM_URL;
          audio.load();
        },
        suspend() {
          if (started) pausedOnce = true;
        },
      };

      function handleNativeError() {
        onErrorRef.current?.("Stream error -- reconnecting…");
        scheduleRetry(() => {
          audio!.src = STREAM_URL;
          audio!.load();
          resumeIfPlaying();
        });
      }

      audio.addEventListener("error", handleNativeError);
      // Native HLS has no fragment-load event to hook -- "playing" (frames
      // are actually being rendered) is the closest proxy for "recovered".
      audio.addEventListener("playing", resetBackoff);

      return () => {
        controlRef.current = null;
        audio.removeEventListener("play", handlePlay);
        audio.removeEventListener("pause", handlePause);
        if (retryTimeout) clearTimeout(retryTimeout);
        audio.removeEventListener("error", handleNativeError);
        audio.removeEventListener("playing", resetBackoff);
        audio.removeAttribute("src");
        audio.load();
      };
    }

    onErrorRef.current?.("This browser can't play the live stream.");
    return () => {
      audio.removeEventListener("play", handlePlay);
      audio.removeEventListener("pause", handlePause);
    };
  }, []);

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
