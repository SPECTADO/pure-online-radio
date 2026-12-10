import { EventEmitter } from "node:events";
import type { Source } from "../core/types.js";
import { FRAME_BYTES } from "../core/types.js";
import { bufferToFloat32Frame, PcmFramer } from "../core/pcmFraming.js";
import { RingBuffer } from "../core/ringBuffer.js";
import { FfmpegProcess } from "../process/ffmpegProcess.js";
import { ProcessSupervisor } from "../process/processSupervisor.js";
import type { Logger } from "../util/logger.js";

/** ~5s of audio at 20ms/frame -- an upper bound, shallow at steady state because ffmpeg runs with `-re`. */
const RING_BUFFER_CAPACITY_FRAMES = 250;
/** How long to wait for the first audio frame before treating the relay as failed-to-connect. */
const CONNECT_TIMEOUT_MS = 10_000;
/** The image's FFmpeg with a mandatory connect-time address guard. Never fall back to the unguarded binary. */
const RELAY_FFMPEG = "/usr/local/bin/ffmpeg-relay";

/** The only protocols a relay's ffmpeg may open: no file:, concat:, pipe:, ftp: ... (crypto is HLS's AES layer). */
export const RELAY_PROTOCOL_WHITELIST = "http,https,tcp,tls,crypto";

export function isHttpUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * ffmpeg arguments for decoding the relay `url` (http(s) only, see RelaySource) to the mixer's PCM format.
 * -protocol_whitelist also binds whatever the input leads to: a playlist's segment URLs, a redirect target.
 */
export function relayFfmpegArgs(url: string): string[] {
  return [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "warning",
    "-re",
    "-protocol_whitelist",
    RELAY_PROTOCOL_WHITELIST,
    // Deliberately no -reconnect_at_eof: that would make ffmpeg retry instead of cleanly exiting on a
    // genuinely-finished on-demand file, which would break the natural-end ("ended") path below.
    "-reconnect",
    "1",
    "-reconnect_streamed",
    "1",
    "-reconnect_delay_max",
    "5",
    "-i",
    url,
    "-f",
    "f32le",
    "-ar",
    "48000",
    "-ac",
    "2",
    "pipe:1",
  ];
}

export interface RelayDirective {
  relayId: string;
  url: string;
  onFailure: "retry" | "fallbackToQueue";
}

/**
 * REAL: decodes an external relay `url` via a supervised ffmpeg process,
 * mirroring QueueSource's decode pipeline (PcmFramer -> RingBuffer) but
 * wrapping ffmpeg in a ProcessSupervisor instead of a one-shot process --
 * unlike a queue track's presigned S3 url, a relay upstream can be a live
 * feed that drops mid-play and needs reconnecting, not just decoded once.
 *
 * Emits:
 *  - "ended": ffmpeg exited cleanly (code 0) -- the relay legitimately
 *    finished (on-demand EOF). Stops the supervisor so it doesn't respawn a
 *    source that's done, then emits only once the process's stdout has been
 *    fully read ('close') and the ring buffer has drained, so the tail isn't cut.
 *  - "failed": `onFailure` is "fallbackToQueue" and no audio was ever
 *    received within CONNECT_TIMEOUT_MS of starting. Never applies once
 *    connected -- a later drop is just a reconnect (see ProcessSupervisor's
 *    own backoff), not a failure. Never emitted when `onFailure` is "retry",
 *    which relies solely on the supervisor's infinite backoff instead.
 */
export class RelaySource extends EventEmitter implements Source {
  private readonly framer = new PcmFramer(FRAME_BYTES);
  private readonly ring = new RingBuffer<Buffer>(RING_BUFFER_CAPACITY_FRAMES);
  private readonly supervisor: ProcessSupervisor;
  private connected = false;
  /** ffmpeg exited cleanly (code 0); 'ended' is emitted from getFrame() once stdout is fully read and the ring is empty. */
  private finishing = false;
  private stdoutClosed = false;
  private endedEmitted = false;
  private destroyed = false;
  private connectTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly directive: RelayDirective,
    private readonly logger: Logger,
  ) {
    super();
    this.supervisor = new ProcessSupervisor(
      () => this.buildProcess(),
      this.logger.child({ component: "relaySource", relayId: directive.relayId }),
    );
    // The api only sends http(s) URLs (RelayUrlSchema, relayUrl.ts); this is the encoder's own line of defence,
    // because ffmpeg would open any protocol it knows from inside this container. Never started, reported as failed
    // whatever `onFailure` says: retrying cannot make such a URL acceptable.
    if (!isHttpUrl(directive.url)) {
      this.logger.error({ relayId: directive.relayId }, "relay refused: its URL is not http(s)");
      setImmediate(() => {
        if (!this.destroyed) this.emit("failed");
      });
      return;
    }
    this.supervisor.start();

    if (directive.onFailure === "fallbackToQueue") {
      this.connectTimer = setTimeout(() => {
        this.connectTimer = null;
        if (this.connected || this.destroyed) return;
        this.logger.warn(
          { relayId: directive.relayId, url: directive.url },
          "relay never connected within timeout; falling back to queue",
        );
        void this.supervisor.stop(); // never rejects; awaiting would delay the queue fallback
        this.emit("failed");
      }, CONNECT_TIMEOUT_MS);
    }
  }

  private buildProcess(): FfmpegProcess {
    this.framer.reset();

    // A forward proxy would open the upstream connection outside the address guard.
    const proc = new FfmpegProcess(RELAY_FFMPEG, relayFfmpegArgs(this.directive.url), this.logger, {
      ...process.env,
      http_proxy: "",
      https_proxy: "",
      all_proxy: "",
      HTTP_PROXY: "",
      HTTPS_PROXY: "",
      ALL_PROXY: "",
    });

    proc.on("stdout", (chunk: Buffer) => {
      if (this.destroyed) return;
      if (!this.connected) {
        this.connected = true;
        if (this.connectTimer) {
          clearTimeout(this.connectTimer);
          this.connectTimer = null;
        }
      }
      for (const frame of this.framer.push(chunk)) {
        if (!this.ring.push(frame)) {
          this.logger.warn({ relayId: this.directive.relayId }, "relay source ring buffer full; dropped oldest frame");
        }
      }
    });
    proc.on("stderr", (line: string) => this.logger.debug({ line, relayId: this.directive.relayId }, "ffmpeg[relay]"));
    proc.on("exit", (code, signal) => {
      if (this.destroyed) return;
      if (code === 0) {
        // Clean EOF -- the relay legitimately finished. Stop the supervisor
        // before its own "exit" listener runs (ours was attached first, here
        // inside the factory it was given) so it doesn't respawn. Don't emit
        // "ended" yet: stdout chunks can still arrive after 'exit'.
        this.finishing = true;
        void this.supervisor.stop(); // never rejects; stays synchronous so `stopped` is set before the supervisor sees the exit
        return;
      }
      this.logger.warn({ relayId: this.directive.relayId, code, signal }, "relay source ffmpeg exited unexpectedly; supervisor will retry");
    });
    proc.on("close", () => {
      if (this.finishing) this.stdoutClosed = true;
    });
    proc.on("error", (err) => {
      this.logger.error({ err, relayId: this.directive.relayId }, "relay source ffmpeg failed to spawn");
    });

    return proc;
  }

  getFrame(): Float32Array | null {
    const frame = this.ring.shift();
    if (frame) return bufferToFloat32Frame(frame);
    if (this.stdoutClosed && !this.endedEmitted) {
      this.endedEmitted = true;
      this.emit("ended");
    }
    return null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.endedEmitted = true; // suppress a spurious "ended" from the async kill below
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    void this.supervisor.stop(); // destroy() stays synchronous: the mixer must not wait for the kill
    this.ring.clear();
  }
}
