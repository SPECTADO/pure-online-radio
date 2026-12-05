import { EventEmitter } from "node:events";
import type { TrackDirectiveDTO } from "@spectado/shared-types";
import type { Source } from "../core/types.js";
import { FRAME_BYTES } from "../core/types.js";
import { bufferToFloat32Frame, PcmFramer } from "../core/pcmFraming.js";
import { RingBuffer } from "../core/ringBuffer.js";
import { FfmpegProcess } from "../process/ffmpegProcess.js";
import type { Logger } from "../util/logger.js";

/** ~5s of audio at 20ms/frame -- an upper bound on the buffer, NOT steady-state read-ahead (ffmpeg runs with `-re`, so
 * the ring normally holds ~one pipe chunk; the capacity only absorbs bursts, e.g. -re catching up after a stall). */
const RING_BUFFER_CAPACITY_FRAMES = 250;
/** 1s -- a non-zero ffmpeg exit before this much audio counts as a failed decode (see "ended"). */
const MIN_HEALTHY_FRAMES = 50;

/**
 * REAL: decodes `directive.url` (a short-lived presigned S3 GET url) via a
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
        if (this.producedFrames++ === 0) this.emit("audio");
        if (!this.ring.push(frame)) {
          this.logger.warn({ mediaId: directive.mediaId }, "queue source ring buffer full; dropped oldest frame");
        }
      }
    });
    this.ffmpeg.on("stderr", (line: string) => this.logger.debug({ line, mediaId: directive.mediaId }, "ffmpeg[queue]"));
    // 'close' (not 'exit'): 'exit' can fire before the last stdout chunks have
    // been emitted, which would end the track with audio still in flight.
    this.ffmpeg.on("close", (code, signal) => {
      this.ffmpegExited = true;
      this.exitCode = code;
      if (!this.destroyed) {
        this.logger.info({ mediaId: directive.mediaId, code, signal }, "queue source ffmpeg process exited");
      }
    });
    this.ffmpeg.on("error", (err) => {
      this.logger.error({ err, mediaId: directive.mediaId }, "queue source ffmpeg failed to spawn");
      this.ffmpegExited = true;
    });
    this.ffmpeg.start();
  }

  getFrame(): Float32Array | null {
    const frame = this.ring.shift();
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
    this.ffmpeg.kill();
    this.ring.clear();
  }
}
