import { liveEdgeUrl } from "@spectado/shared-types";
import type { HlsLivePlayerCallbacks } from "./hlsLivePlayer";

/**
 * Stream mode of the header Monitor while the station's output is Icecast (v0.6.0): a plain <audio> on one mount,
 * what listeners hear. Same contract as HlsLivePlayer (start/stop, volume, mute, output device, the 1 s -> 30 s
 * retry backoff) so monitorStore.ts can hold either. No latency figure: a progressive stream has no live-edge
 * position to measure, so the pill says "delayed" without a number.
 *
 * Like the HLS one it has no pause: stop() removes the source, which closes the connection (Icecast counts open
 * connections as listeners), and the next start() joins the live edge fresh.
 */

const INITIAL_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;
/** A `waiting`/`stalled` playback that has not moved on after this long is reconnected. */
const STALL_TIMEOUT_MS = 10_000;

/** `HTMLMediaElement.setSinkId` (Chromium, Firefox 116+, Safari 18.4+); absent elsewhere. */
type SinkCapableElement = HTMLAudioElement & { setSinkId?: (sinkId: string) => Promise<void> };

export class IcecastLivePlayer {
  private readonly audio: SinkCapableElement;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelayMs = INITIAL_RETRY_DELAY_MS;
  private stopped = false;
  private readonly cleanups: (() => void)[] = [];

  constructor(
    private readonly mountUrl: string,
    private readonly callbacks: HlsLivePlayerCallbacks,
  ) {
    this.audio = new Audio() as SinkCapableElement;
    this.audio.preload = "none";
    const listen = (event: string, fn: () => void) => {
      this.audio.addEventListener(event, fn);
      this.cleanups.push(() => this.audio.removeEventListener(event, fn));
    };
    listen("playing", () => {
      this.clearStall();
      this.retryDelayMs = INITIAL_RETRY_DELAY_MS;
      this.callbacks.onStatus("playing", null);
    });
    listen("error", () => this.reconnect("Stream error -- reconnecting…"));
    // A live stream never ends on its own: the source dropped (encoder restart, output switch).
    listen("ended", () => this.reconnect("Stream ended -- reconnecting…"));
    listen("waiting", this.watchStall);
    listen("stalled", this.watchStall);
  }

  /** Starts playback. Call it from the click handler: play() is issued synchronously, inside the user gesture. */
  start(): void {
    this.callbacks.onStatus("starting", null);
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.clearStall();
    for (const fn of this.cleanups.splice(0)) fn();
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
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

  /** Always unknown for a progressive stream. */
  latencySec(): number | null {
    return null;
  }

  private connect(): void {
    this.clearStall();
    this.audio.src = liveEdgeUrl(this.mountUrl);
    this.audio.play().catch((err: unknown) => {
      if (this.stopped || (err instanceof DOMException && err.name === "AbortError")) return;
      // The mount could not be opened (it is missing for a moment while the encoder reconnects): the `error`
      // event that comes with it drives the reconnect.
      if (err instanceof DOMException && err.name === "NotSupportedError") return;
      this.callbacks.onStatus("error", err instanceof Error ? err.message : "Playback was blocked by the browser.");
    });
  }

  private reconnect(message: string): void {
    if (this.stopped) return;
    this.clearStall();
    this.callbacks.onStatus("reconnecting", message);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped) this.connect();
    }, this.retryDelayMs);
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, MAX_RETRY_DELAY_MS);
  }

  private watchStall = (): void => {
    if (this.stopped || this.stallTimer) return;
    const startedAt = this.audio.currentTime;
    this.stallTimer = setTimeout(() => {
      this.stallTimer = null;
      if (this.audio.currentTime - startedAt > 1) return;
      this.reconnect("Stream stalled -- reconnecting…");
    }, STALL_TIMEOUT_MS);
  };

  private clearStall(): void {
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = null;
  }
}
