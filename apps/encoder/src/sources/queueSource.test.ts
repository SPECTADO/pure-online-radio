import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { silentLogger } from "../__tests__/helpers.js";
import { FRAME_BYTES } from "../core/types.js";

const holder: { proc: (EventEmitter & { start(): void; kill(): void }) | null } = { proc: null };
vi.mock("../process/ffmpegProcess.js", () => ({
  FfmpegProcess: class extends EventEmitter {
    constructor() {
      super();
      holder.proc = this as never;
    }
    start(): void {}
    kill(): void {}
  },
}));

const { QueueSource } = await import("./queueSource.js");

describe("QueueSource end detection", () => {
  it("does not end on 'exit' while stdout can still deliver; ends after 'close' and drain", () => {
    const src = new QueueSource({ mediaId: "m", url: "http://x" } as never, silentLogger());
    const ended = vi.fn();
    src.on("ended", ended);
    holder.proc!.emit("exit", 0, null);
    expect(src.getFrame()).toBeNull();
    expect(ended).not.toHaveBeenCalled();
    // last chunk arrives after 'exit'
    holder.proc!.emit("stdout", Buffer.alloc(FRAME_BYTES));
    holder.proc!.emit("close", 0, null);
    expect(src.getFrame()).not.toBeNull();
    expect(ended).not.toHaveBeenCalled();
    expect(src.getFrame()).toBeNull();
    expect(ended).toHaveBeenCalledWith(false);
  });
});
