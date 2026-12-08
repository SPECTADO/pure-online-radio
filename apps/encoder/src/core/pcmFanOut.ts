import type { StreamOutputKey } from "@spectado/shared-types";
import type { FrameSink } from "./mixer.js";

/** What PcmFanOut needs of each output's FIFO (FifoWriter in production, a collector in tests). */
export interface OutputFifo {
  writeFrame(buf: Buffer): void;
  /** Empties the pipe before a new reader starts (see FifoWriter.drain). */
  drain(): number;
}

/**
 * The mixer's sink since v0.7.0: every frame goes to the FIFO of each output that is on, one FIFO per output, so each
 * output's ffmpeg is the only reader of its own pipe. A stalled or restarting output only fills its own pipe (its
 * frames are dropped there, see FifoWriter), and the other output keeps getting every frame.
 *
 * An output that is off gets no frames at all, so its FIFO is not filled and no "FIFO full" warning is logged for an
 * output that is meant to be off. With no output on, the mixer keeps running and the frames go nowhere.
 */
export class PcmFanOut implements FrameSink {
  private readonly active = new Set<StreamOutputKey>();

  constructor(private readonly fifos: Record<StreamOutputKey, OutputFifo>) {}

  /**
   * Turns writing to one output's FIFO on or off. Turning it on drains the pipe first, so the output's new ffmpeg
   * starts with current audio on a frame boundary. Call with `true` before that ffmpeg starts and with `false`
   * after it has exited.
   */
  setActive(output: StreamOutputKey, active: boolean): void {
    if (active) {
      if (this.active.has(output)) return;
      this.fifos[output].drain();
      this.active.add(output);
    } else {
      this.active.delete(output);
    }
  }

  isActive(output: StreamOutputKey): boolean {
    return this.active.has(output);
  }

  writeFrame(buf: Buffer): void {
    for (const output of this.active) this.fifos[output].writeFrame(buf);
  }
}
