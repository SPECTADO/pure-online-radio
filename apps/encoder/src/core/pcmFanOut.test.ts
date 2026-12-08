import { describe, expect, it } from "vitest";
import { PcmFanOut, type OutputFifo } from "./pcmFanOut.js";

class FakeFifo implements OutputFifo {
  frames: Buffer[] = [];
  drains = 0;
  writeFrame(buf: Buffer): void {
    this.frames.push(buf);
  }
  drain(): number {
    this.drains++;
    return 0;
  }
}

const frame = (n: number) => Buffer.from([n]);

describe("PcmFanOut", () => {
  it("writes nothing while no output is on (the programme runs, nothing is sent out)", () => {
    const fifos = { hls: new FakeFifo(), icecast: new FakeFifo() };
    const fanOut = new PcmFanOut(fifos);
    fanOut.writeFrame(frame(1));
    expect(fifos.hls.frames).toEqual([]);
    expect(fifos.icecast.frames).toEqual([]);
  });

  it("writes every frame to each output that is on, and only to those", () => {
    const fifos = { hls: new FakeFifo(), icecast: new FakeFifo() };
    const fanOut = new PcmFanOut(fifos);
    fanOut.setActive("hls", true);
    fanOut.writeFrame(frame(1));
    fanOut.setActive("icecast", true);
    fanOut.writeFrame(frame(2));
    fanOut.setActive("hls", false);
    fanOut.writeFrame(frame(3));
    expect(fifos.hls.frames).toEqual([frame(1), frame(2)]);
    expect(fifos.icecast.frames).toEqual([frame(2), frame(3)]);
    expect(fanOut.isActive("hls")).toBe(false);
    expect(fanOut.isActive("icecast")).toBe(true);
  });

  it("drains an output's pipe when it is turned on, not again while it stays on", () => {
    const fifos = { hls: new FakeFifo(), icecast: new FakeFifo() };
    const fanOut = new PcmFanOut(fifos);
    fanOut.setActive("hls", true);
    fanOut.setActive("hls", true);
    expect(fifos.hls.drains).toBe(1);
    fanOut.setActive("hls", false);
    fanOut.setActive("hls", true);
    expect(fifos.hls.drains).toBe(2);
    expect(fifos.icecast.drains).toBe(0);
  });
});
