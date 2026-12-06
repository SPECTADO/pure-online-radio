import type Hls from "hls.js";

/**
 * Stream mode of the header Monitor: plays the real public HLS output (what listeners hear, a few segments behind
 * the live mix). A framework-free port of apps/player/src/components/AudioElement.tsx: same stream URL, the same
 * 1 s -> 30 s retry backoff (manifest errors rebuild the hls.js instance, media errors recoverMediaError, anything
 * else rebuilds), and the Safari native-HLS fallback. Unlike the player it has no pause: stop() tears everything
 * down and the next start() joins the live edge fresh.
 *
 * hls.js is loaded with a dynamic import (it is only needed once someone listens); `preloadHls()` can warm it up
 * when the Monitor popover opens so start() does not wait on the download inside the click.
 */

/** Root-absolute and same-origin: Caddy serves it to /manage/ too; the dev server proxies it (vite.config.ts). */
const STREAM_URL = "/master.m3u8";
const INITIAL_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;

export type HlsPlayerStatus = "starting" | "playing" | "reconnecting" | "error";

export interface HlsLivePlayerCallbacks {
  onStatus: (status: HlsPlayerStatus, message: string | null) => void;
}

type HlsModule = typeof import("hls.js");
let hlsModulePromise: Promise<HlsModule> | null = null;
let hlsModule: HlsModule | null = null;

export function preloadHls(): Promise<HlsModule> {
  if (!hlsModulePromise) {
    hlsModulePromise = import("hls.js").then((mod) => {
      hlsModule = mod;
      return mod;
    });
    // A failed chunk load must not poison every later attempt.
    hlsModulePromise.catch(() => {
      hlsModulePromise = null;
    });
  }
  return hlsModulePromise;
}

/** `HTMLMediaElement.setSinkId` (Chromium, Firefox 116+, Safari 18.4+); absent elsewhere. */
type SinkCapableElement = HTMLAudioElement & { setSinkId?: (sinkId: string) => Promise<void> };

export class HlsLivePlayer {
  private readonly audio: SinkCapableElement;
  private hls: Hls | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelayMs = INITIAL_RETRY_DELAY_MS;
  private stopped = false;
  private readonly cleanups: (() => void)[] = [];

  constructor(private readonly callbacks: HlsLivePlayerCallbacks) {
    this.audio = new Audio() as SinkCapableElement;
    this.audio.preload = "none";
    const onPlaying = () => this.callbacks.onStatus("playing", null);
    this.audio.addEventListener("playing", onPlaying);
    this.cleanups.push(() => this.audio.removeEventListener("playing", onPlaying));
  }

  /**
   * Starts playback. Call it from the click handler: the element's play() is issued synchronously when hls.js is
   * already loaded (preloadHls()), which keeps a strict browser's user-gesture requirement satisfied.
   */
  async start(): Promise<void> {
    this.callbacks.onStatus("starting", null);
    // Same preference as the public player: hls.js where supported, native HLS (Safari) as the fallback. When the
    // module is not loaded yet (no preload) the await leaves the click's call stack; Chromium's sticky activation
    // still allows play(), a strict browser may refuse it once and the next click (module now cached) works.
    const mod = hlsModule ?? (await preloadHls().catch(() => null));
    if (this.stopped) return;
    const HlsCtor = mod?.default;
    const nativeHls = this.audio.canPlayType("application/vnd.apple.mpegurl") !== "";
    if (HlsCtor && HlsCtor.isSupported()) {
      this.startHlsJs(HlsCtor);
    } else if (nativeHls) {
      this.startNative();
    } else {
      this.callbacks.onStatus("error", "This browser can't play the live stream.");
      return;
    }
    this.play();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.hls?.destroy();
    this.hls = null;
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    for (const fn of this.cleanups.splice(0)) fn();
  }

  setVolume(volume: number): void {
    this.audio.volume = Math.min(1, Math.max(0, volume));
  }

  setMuted(muted: boolean): void {
    this.audio.muted = muted;
  }

  /** Routes the output to a device ("" = system default). Rejects if the browser can't or the device is gone. */
  async setSinkId(deviceId: string): Promise<void> {
    if (!this.audio.setSinkId) {
      if (deviceId === "") return;
      throw new Error("This browser can't choose an output device.");
    }
    await this.audio.setSinkId(deviceId);
  }

  /** Seconds behind the live edge per hls.js, or null when unknown (native HLS, or not playing yet). */
  latencySec(): number | null {
    const latency = this.hls?.latency;
    return typeof latency === "number" && Number.isFinite(latency) && latency > 0 ? latency : null;
  }

  private play(): void {
    this.audio.play().catch((err: unknown) => {
      if (this.stopped || (err instanceof DOMException && err.name === "AbortError")) return;
      this.callbacks.onStatus("error", err instanceof Error ? err.message : "Playback was blocked by the browser.");
    });
  }

  private scheduleRetry(fn: () => void): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped) fn();
    }, this.retryDelayMs);
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, MAX_RETRY_DELAY_MS);
  }

  private resetBackoff = (): void => {
    this.retryDelayMs = INITIAL_RETRY_DELAY_MS;
  };

  private startHlsJs(HlsCtor: typeof Hls): void {
    // Fatal manifest-level failures (master.m3u8 404s while the encoder restarts): startLoad() never re-requests
    // the manifest, so only a fresh instance recovers (see the player's AudioElement for the full story).
    const manifestErrors: string[] = [
      HlsCtor.ErrorDetails.MANIFEST_LOAD_ERROR,
      HlsCtor.ErrorDetails.MANIFEST_LOAD_TIMEOUT,
      HlsCtor.ErrorDetails.MANIFEST_PARSING_ERROR,
    ];

    const build = () => {
      const instance = new HlsCtor();
      this.hls = instance;
      instance.on(HlsCtor.Events.FRAG_LOADED, this.resetBackoff);
      instance.on(HlsCtor.Events.ERROR, (_event, data) => {
        if (!data.fatal || this.stopped) return;
        this.callbacks.onStatus("reconnecting", `Stream error (${data.details}) -- reconnecting…`);
        if (data.type === HlsCtor.ErrorTypes.NETWORK_ERROR && !manifestErrors.includes(data.details)) {
          this.scheduleRetry(() => {
            instance.startLoad(-1);
            this.play();
          });
        } else if (data.type === HlsCtor.ErrorTypes.MEDIA_ERROR) {
          this.scheduleRetry(() => {
            instance.recoverMediaError();
            this.play();
          });
        } else {
          this.scheduleRetry(() => rebuild(instance));
        }
      });
      instance.loadSource(STREAM_URL);
      instance.attachMedia(this.audio);
    };

    const rebuild = (instance: Hls) => {
      instance.destroy();
      build();
      this.play();
    };

    build();
  }

  private startNative(): void {
    this.audio.src = STREAM_URL;
    const onError = () => {
      if (this.stopped) return;
      this.callbacks.onStatus("reconnecting", "Stream error -- reconnecting…");
      this.scheduleRetry(() => {
        this.audio.src = STREAM_URL;
        this.audio.load();
        this.play();
      });
    };
    this.audio.addEventListener("error", onError);
    // Native HLS has no fragment event: "playing" is the closest proxy for "recovered".
    this.audio.addEventListener("playing", this.resetBackoff);
    this.cleanups.push(() => {
      this.audio.removeEventListener("error", onError);
      this.audio.removeEventListener("playing", this.resetBackoff);
    });
  }
}
