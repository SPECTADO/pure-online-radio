import { EventEmitter } from "node:events";
import type { TrackDirectiveDTO } from "@spectado/shared-types";
import type { Source } from "../core/types.js";
import { FRAME_BYTES } from "../core/types.js";
import { bufferToFloat32Frame, PcmFramer } from "../core/pcmFraming.js";
import { RingBuffer } from "../core/ringBuffer.js";
import { FfmpegProcess } from "../process/ffmpegProcess.js";
import { HTTP_USER_AGENT } from "../util/appVersion.js";
import type { Logger } from "../util/logger.js";

/** ~5s of audio at 20ms/frame -- an upper bound on the buffer, NOT steady-state read-ahead (ffmpeg runs with `-re`, so
 * the ring normally holds ~one pipe chunk). */
const RING_BUFFER_CAPACITY_FRAMES = 250;
/** Backpressure instead of drop-oldest: once the ring holds this many frames (4 s), ffmpeg's stdout is paused until
 * the mixer has drained it to RING_LOW_WATER_FRAMES. Matters after a network stall of a remote podcast stream:
 * ffmpeg 5.1's -re then decodes as fast as it can until its timestamps catch up with wall-clock time, and a
 * drop-oldest ring would throw away everything past 5 s of that burst (an audible jump, content lost). Paced by
 * backpressure, playback simply resumes where it stopped. The headroom above the mark absorbs the one pipe chunk
 * (<= 64 KiB ~ 9 frames) already in flight when the pause takes effect. */
const RING_HIGH_WATER_FRAMES = 200;
const RING_LOW_WATER_FRAMES = 100;
/** 1s -- a non-zero ffmpeg exit before this much audio counts as a failed decode (see "ended"). */
const MIN_HEALTHY_FRAMES = 50;

/** No new decoded frame for this long while ffmpeg is still running (before the first frame = connect
 * timeout, or mid-stream) -> SIGKILL ffmpeg; the normal 'close' -> drain -> "ended" path follows.
 * PODCAST only. Longer than ffmpeg's own rw_timeout (10 s) + reconnect backoff (1+2+4 s); an unreachable
 * host makes ffmpeg give up on its own after ~24 s (4 connect attempts), just inside this. */
export const REMOTE_STALL_TIMEOUT_MS = 25_000;
const STALL_CHECK_INTERVAL_MS = 1000;

/** Demuxers a podcast episode may use (mov covers m4a/mp4; matroska covers webm). */
export const PODCAST_FORMAT_WHITELIST = "mp3,aac,mov,ogg,wav,flac,matroska";

/**
 * Demuxers a library file (song, jingle, ad, voice track) may use: plain audio containers. What matters is what is
 * NOT here: hls, concat, and every other format that makes ffmpeg open further URLs or files named inside the
 * input. The api accepts any upload that parses as audio, and a playlist followed by real MP3 frames does.
 */
export const LIBRARY_FORMAT_WHITELIST =
  "mp3,aac,mov,ogg,wav,flac,matroska,aiff,asf,ac3,eac3,w64,caf,ape,wv,tta,dsf,amr,au,oma,mpc,mpc8";

/**
 * Input options for a library file (`url` is a presigned Garage URL): placed before -i. The file's content comes
 * from whoever may upload, so ffmpeg may read exactly that one http(s) object as a plain audio container: no other
 * protocol, no redirect, no playlist that names more URLs (an internal service, or a live stream put on air as a
 * "song" around the relay permission).
 */
export function libraryInputArgs(): string[] {
  return ["-protocol_whitelist", "http,https,tcp,tls,crypto", "-max_redirects", "0", "-format_whitelist", LIBRARY_FORMAT_WHITELIST];
}

/**
 * Input options for a PODCAST (ADR-0010: the episode streamed from the publisher through the api's guarded
 * stream proxy, whose signed URL is `directive.url`): placed after -re and before -i. The protocol whitelist
 * keeps the input from reaching file:/pipe:/etc.; the reconnect flags ride out hiccups mid-episode (resuming
 * by byte range when the publisher supports it). Never add -reconnect_at_eof: it would loop the episode
 * instead of ending it at its natural EOF.
 */
export function remoteInputArgs(userAgent: string): string[] {
  return [
    "-protocol_whitelist",
    "http,https,tcp,tls,crypto",
    "-user_agent",
    userAgent,
    "-reconnect",
    "1",
    // No -reconnect_streamed: for a resource without byte-range support ffmpeg would reconnect from byte 0
    // and feed the restarted file to the demuxer as if it continued -- the episode audibly restarts
    // mid-broadcast. Without it such a stream just ends on a drop (and the queue advances).
    "-reconnect_on_network_error",
    "1",
    "-reconnect_delay_max",
    "4",
    "-rw_timeout",
    "10000000", // µs
    // The URL is the api's stream proxy, which follows (and checks) redirects itself -- never follow one here.
    "-max_redirects",
    "0",
    // Plain audio containers only: no HLS/playlist demuxer, which would open every URL listed in the
    // response directly (around the api's private-network guard).
    "-format_whitelist",
    PODCAST_FORMAT_WHITELIST,
  ];
}

/**
 * REAL: decodes `directive.url` (a short-lived presigned S3 GET url, or for
 * PODCAST the api's signed stream-proxy URL -- see remoteInputArgs) via a
 * spawned ffmpeg child into raw f32le/48000/stereo PCM, frames it into exact
 * 20ms chunks (PcmFramer), and buffers into a
 * RingBuffer that decouples the mixer's 20ms tick from ffmpeg's pipe delivery.
 * Because ffmpeg runs with `-re` (real-time pacing) the buffer is shallow at
 * steady state -- it is not a multi-second read-ahead cushion.
 *
 * Emits `"ended"` exactly once, once ffmpeg has exited, its stdout has been fully
 * read ('close', not 'exit' -- the last PCM chunks can arrive after 'exit') AND the
 * ring buffer has fully drained -- the signal queueController uses to advance to the next
 * queue item. Its argument is `failed`: true when the decode evidently never
 * worked (no audio at all, or a non-zero exit within the first second -- a
 * 403/404 presigned URL, Garage unreachable, a corrupt file), so the controller
 * can back off instead of instantly claiming the next item and burning through
 * the whole queue. `"audio"` fires once, on the first decoded frame.
 * `destroy()` hard-kills playback (used for an explicit "skip"; no graceful
 * fade needed there, unlike the jingle overlay).
 *
 * PODCAST only: a stall watchdog SIGKILLs ffmpeg when no frame has been decoded
 * for REMOTE_STALL_TIMEOUT_MS while it is still running (a publisher that
 * accepts the connection and then sends nothing would otherwise be dead air
 * until the controller's long backstop). The kill flows through the normal
 * "ended" path -- `failed` when no audio was produced at all, a normal end
 * after a mid-episode stall -- and `stalled` tells the controller which happened.
 */
export class QueueSource extends EventEmitter implements Source {
  private readonly framer = new PcmFramer(FRAME_BYTES);
  private readonly ring = new RingBuffer<Buffer>(RING_BUFFER_CAPACITY_FRAMES);
  private readonly ffmpeg: FfmpegProcess;
  private ffmpegExited = false;
  private exitCode: number | null = null;
  private producedFrames = 0;
  private endedEmitted = false;
  private destroyed = false;
  private stallTimer: NodeJS.Timeout | null = null;
  private lastFrameAt = Date.now();
  private stalledFlag = false;
  private stdoutPaused = false;
  private droppedFrames = 0;

  constructor(
    private readonly directive: TrackDirectiveDTO,
    private readonly logger: Logger,
    /** Skips ahead into the file before decoding starts -- used to start a
     * crossfade's incoming song at its resolved mixInPointMs instead of 0. */
    startOffsetMs = 0,
  ) {
    super();
    this.ffmpeg = new FfmpegProcess(
      "ffmpeg",
      [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "warning",
        // Read/decode at native (real-time) rate -- without this ffmpeg
        // decodes a local/fast-network file as fast as the CPU allows (often
        // 10-100x real-time), which floods the ring buffer and drops nearly
        // the whole track before the mixer's 20ms tick can consume it.
        "-re",
        ...(directive.mediaKind === "PODCAST" ? remoteInputArgs(HTTP_USER_AGENT) : libraryInputArgs()),
        // -ss BEFORE -i is an input seek (fast, keyframe-ish demuxer skip
        // rather than decode-and-discard) -- must precede -i to take effect
        // that way. Omitted entirely when there's nothing to skip, since a
        // literal "-ss 0" is harmless but pointless noise in the ffmpeg args.
        ...(startOffsetMs > 0 ? ["-ss", (startOffsetMs / 1000).toFixed(3)] : []),
        "-i",
        directive.url,
        "-f",
        "f32le",
        "-ar",
        "48000",
        "-ac",
        "2",
        "pipe:1",
      ],
      logger,
    );

    this.ffmpeg.on("stdout", (chunk: Buffer) => {
      if (this.destroyed) return;
      for (const frame of this.framer.push(chunk)) {
        this.lastFrameAt = Date.now();
        if (this.producedFrames++ === 0) this.emit("audio");
        if (!this.ring.push(frame) && this.droppedFrames++ % RING_BUFFER_CAPACITY_FRAMES === 0) {
          // Shouldn't happen with the backpressure below; rate-limited so a burst can't flood the log.
          this.logger.warn(
            { mediaId: directive.mediaId, droppedFrames: this.droppedFrames },
            "queue source ring buffer full; dropped oldest frame",
          );
        }
      }
      if (!this.stdoutPaused && this.ring.size >= RING_HIGH_WATER_FRAMES) {
        this.stdoutPaused = true;
        this.ffmpeg.pauseStdout();
      }
    });
    // A remote stream's warnings (404, "Will reconnect", timeouts) are the only trace of why a podcast
    // failed or stalled -- low volume at -loglevel warning, so log them at info for PODCAST.
    const remote = directive.mediaKind === "PODCAST";
    this.ffmpeg.on("stderr", (line: string) => {
      if (remote) this.logger.info({ line, mediaId: directive.mediaId }, "ffmpeg[queue]");
      else this.logger.debug({ line, mediaId: directive.mediaId }, "ffmpeg[queue]");
    });
    // 'close' (not 'exit'): 'exit' can fire before the last stdout chunks have
    // been emitted, which would end the track with audio still in flight.
    this.ffmpeg.on("close", (code, signal) => {
      this.clearStallTimer();
      this.ffmpegExited = true;
      this.exitCode = code;
      if (!this.destroyed) {
        this.logger.info({ mediaId: directive.mediaId, code, signal }, "queue source ffmpeg process exited");
      }
    });
    this.ffmpeg.on("error", (err) => {
      this.logger.error({ err, mediaId: directive.mediaId }, "queue source ffmpeg failed to spawn");
      this.clearStallTimer();
      this.ffmpegExited = true;
    });
    this.ffmpeg.start();
    if (remote) {
      this.stallTimer = setInterval(() => this.checkStall(), STALL_CHECK_INTERVAL_MS);
    }
  }

  /** True once the stall watchdog killed ffmpeg (PODCAST only) -- the "ended" that follows was a cut, not EOF. */
  get stalled(): boolean {
    return this.stalledFlag;
  }

  private checkStall(): void {
    if (this.ffmpegExited || this.destroyed) {
      this.clearStallTimer();
      return;
    }
    if (this.stdoutPaused) {
      // Not a stall: we stopped reading (the mixer hasn't drained the ring yet).
      this.lastFrameAt = Date.now();
      return;
    }
    if (Date.now() - this.lastFrameAt < REMOTE_STALL_TIMEOUT_MS) return;
    this.logger.warn(
      { mediaId: this.directive.mediaId, producedFrames: this.producedFrames },
      "podcast stream stalled -- killing decoder",
    );
    this.stalledFlag = true;
    this.clearStallTimer();
    this.ffmpeg.kill("SIGKILL");
  }

  private clearStallTimer(): void {
    if (this.stallTimer) {
      clearInterval(this.stallTimer);
      this.stallTimer = null;
    }
  }

  getFrame(): Float32Array | null {
    const frame = this.ring.shift();
    if (this.stdoutPaused && this.ring.size <= RING_LOW_WATER_FRAMES) {
      this.stdoutPaused = false;
      this.lastFrameAt = Date.now();
      this.ffmpeg.resumeStdout();
    }
    if (frame) {
      return bufferToFloat32Frame(frame);
    }
    if (this.ffmpegExited && !this.endedEmitted) {
      this.endedEmitted = true;
      const failed =
        this.producedFrames === 0 ||
        (this.exitCode !== null && this.exitCode !== 0 && this.producedFrames < MIN_HEALTHY_FRAMES);
      this.emit("ended", failed);
    }
    return null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.endedEmitted = true; // suppress a spurious "ended" from the async kill below
    this.clearStallTimer();
    this.ffmpeg.kill();
    this.ring.clear();
  }
}
