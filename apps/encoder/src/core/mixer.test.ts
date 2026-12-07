import { afterEach, describe, expect, it } from "vitest";
import { Mixer, type FrameSink } from "./mixer.js";
import { JingleGainEnvelope } from "./gainEnvelope.js";
import { FRAME_SAMPLES, type Source } from "./types.js";
import { silentLogger } from "../__tests__/helpers.js";

/** A source that returns a constant (DC) frame, or null while `on` is false. */
class ConstSource implements Source {
  on = true;
  private readonly frame: Float32Array;
  constructor(value: number) {
    this.frame = new Float32Array(FRAME_SAMPLES).fill(value);
  }
  getFrame(): Float32Array | null {
    return this.on ? this.frame : null;
  }
}

class CollectSink implements FrameSink {
  frames: Float32Array[] = [];
  writeFrame(buf: Buffer): void {
    // Copy: the mixer reuses its output buffer.
    this.frames.push(new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
  }
}

function lastSample(buf: Buffer): number {
  return buf.readFloatLE(buf.byteLength - 4);
}

/** Renders `n` frames; returns the last sample of each (steady-state level of a DC input). */
function render(mixer: Mixer, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(lastSample(mixer.renderFrame()));
  return out;
}

const mixers: Mixer[] = [];
afterEach(() => {
  for (const m of mixers.splice(0)) m.stop();
});

function makeMixer(primary: Source, musicVolume = 0.3): Mixer {
  const m = new Mixer(primary, "track", new CollectSink(), silentLogger(), musicVolume);
  mixers.push(m);
  return m;
}

describe("Mixer: music duck under the mic", () => {
  it("does not duck the music while a mic source is mounted but delivers nothing (connecting)", () => {
    const music = new ConstSource(0.5);
    const mixer = makeMixer(music);
    const mic = new ConstSource(0.2);
    mic.on = false;
    mixer.addMicSource(mic);
    const levels = render(mixer, 100);
    expect(levels.slice(5).every((v) => v === 0.5)).toBe(true);
    expect(mixer.micDuckEngaged).toBe(false);
  });

  it("ducks to the music volume once the mic delivers, and sums the mic at unity", () => {
    const music = new ConstSource(0.5);
    const mixer = makeMixer(music, 0.3);
    const mic = new ConstSource(0.2);
    mixer.addMicSource(mic);
    const levels = render(mixer, 40);
    expect(levels[39]).toBeCloseTo(0.5 * 0.3 + 0.2, 6);
  });

  it("holds through a 1 s mic underrun, then releases after 2 s without audio", () => {
    const music = new ConstSource(0.5);
    const mixer = makeMixer(music, 0.3);
    const mic = new ConstSource(0.2);
    mixer.addMicSource(mic);
    render(mixer, 40);
    mic.on = false;
    const gap = render(mixer, 50); // 1 s gap
    expect(gap.slice(2).every((v) => Math.abs(v - 0.15) < 1e-6)).toBe(true);
    mic.on = true;
    render(mixer, 5);
    mic.on = false;
    const long = render(mixer, 200); // 4 s: hold 2 s, then 1 s release, then unity
    expect(long[90]).toBeCloseTo(0.15, 6);
    expect(long[199]).toBe(0.5);
  });

  it("combines the mic duck with a jingle duck as min(), not the product", () => {
    const music = new ConstSource(0.5);
    const mixer = makeMixer(music, 0.3);
    const mic = new ConstSource(0);
    mixer.addMicSource(mic);
    // Jingle: silent content, 10 s, no fades, -6 dB duck (0.501).
    mixer.setJingleSource(new ConstSource(0), new JingleGainEnvelope(10_000, 0, 0), -6);
    const levels = render(mixer, 60);
    expect(levels[59]).toBeCloseTo(0.5 * 0.3, 6); // the deeper of the two, not 0.5 * 0.3 * 0.501
  });

  it("releases right away once the mic source is unmounted (drain finished)", () => {
    const music = new ConstSource(0.5);
    const mixer = makeMixer(music, 0.3);
    const mic = new ConstSource(0.1);
    mixer.addMicSource(mic);
    render(mixer, 40);
    mixer.removeMicSource(mic);
    const levels = render(mixer, 60); // 1 s release, no hold
    expect(levels[10]).toBeGreaterThan(0.15);
    expect(levels[59]).toBe(0.5);
  });

  it("reports each change of the duck state once: engaged at the first mic audio, released after the hold or the unmount", () => {
    const mixer = makeMixer(new ConstSource(0.5), 0.3);
    const changes: { frame: number; engaged: boolean }[] = [];
    let frame = 0;
    mixer.onMicDuckChange = (engaged) => changes.push({ frame, engaged });
    const run = (n: number) => {
      for (let i = 0; i < n; i++, frame++) mixer.renderFrame();
    };
    const mic = new ConstSource(0.2);
    mic.on = false;
    mixer.addMicSource(mic);
    run(50); // mounted, silent (connecting): not ducked
    expect(changes).toEqual([]);
    mic.on = true;
    run(50);
    expect(changes).toEqual([{ frame: 50, engaged: true }]);
    mic.on = false;
    run(150); // 3 s without audio while mounted: released when the 2 s hold is over
    expect(changes).toEqual([
      { frame: 50, engaged: true },
      { frame: 199, engaged: false },
    ]);
    mic.on = true;
    run(10);
    mixer.removeMicSource(mic);
    run(10); // unmounted (drain finished): released at once, no hold
    expect(changes.slice(2)).toEqual([
      { frame: 250, engaged: true },
      { frame: 260, engaged: false },
    ]);
  });

  it("a throwing duck listener does not cost the frame", () => {
    const mixer = makeMixer(new ConstSource(0.5), 0.3);
    mixer.onMicDuckChange = () => {
      throw new Error("publish failed");
    };
    mixer.addMicSource(new ConstSource(0.2));
    const levels = render(mixer, 40);
    expect(levels[39]).toBeCloseTo(0.5 * 0.3 + 0.2, 6);
  });
});

describe("Mixer: several presenters", () => {
  it("sums two delivering mics with -3 dB headroom and the limiter keeps a hot sum under the ceiling (no clipping)", () => {
    const music = new ConstSource(0.5);
    const mixer = makeMixer(music, 0.3);
    const a = new ConstSource(0.8);
    const b = new ConstSource(0.8);
    mixer.addMicSource(a);
    mixer.addMicSource(b);
    const levels = render(mixer, 400);
    // 0.8 + 0.8 = 1.6 -> * 0.708 (-3 dB) = 1.13, plus ducked music: over the ceiling, so the limiter holds it there.
    expect(Math.max(...levels)).toBeLessThanOrEqual(0.98);
    expect(levels.at(-1)!).toBeGreaterThan(0.97);
    expect(levels.every((v) => Number.isFinite(v))).toBe(true);
  });

  it("applies the headroom only while two or more deliver; one presenter stays at unity", () => {
    const music = new ConstSource(0);
    const mixer = makeMixer(music, 0);
    const a = new ConstSource(0.2);
    const b = new ConstSource(0.2);
    b.on = false;
    mixer.addMicSource(a);
    mixer.addMicSource(b);
    expect(render(mixer, 10).at(-1)).toBeCloseTo(0.2, 6);
    b.on = true;
    // 0.4 * 10^(-3/20)
    expect(render(mixer, 10).at(-1)).toBeCloseTo(0.4 * Math.pow(10, -3 / 20), 5);
    b.on = false;
    expect(render(mixer, 10).at(-1)).toBeCloseTo(0.2, 6);
  });
});

describe("Mixer: output stage", () => {
  it("is transparent when nothing exceeds the ceiling, with or without overlays", () => {
    const music = new ConstSource(0.9);
    const mixer = makeMixer(music);
    expect(render(mixer, 10).at(-1)).toBe(Math.fround(0.9));
    mixer.setJingleSource(new ConstSource(0.05), new JingleGainEnvelope(10_000, 0, 0), 0);
    expect(render(mixer, 10).at(-1)).toBeCloseTo(0.95, 6);
  });

  it("limits a hot sum to the 0.98 ceiling instead of clipping or saturating", () => {
    const music = new ConstSource(0.9);
    const mixer = makeMixer(music, 1);
    mixer.addMicSource(new ConstSource(0.6));
    let peak = 0;
    for (let i = 0; i < 50; i++) {
      const buf = mixer.renderFrame();
      for (let j = 0; j < buf.byteLength; j += 4) peak = Math.max(peak, Math.abs(buf.readFloatLE(j)));
    }
    expect(peak).toBeLessThanOrEqual(0.98);
    expect(peak).toBeGreaterThan(0.97);
  });

  it("keeps the clock running when a source throws: writes silence and schedules the next tick", async () => {
    let calls = 0;
    const throwing: Source = {
      getFrame() {
        calls += 1;
        throw new Error("boom");
      },
    };
    const sink = new CollectSink();
    const mixer = new Mixer(throwing, "track", sink, silentLogger());
    mixers.push(mixer);
    mixer.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    mixer.stop();
    expect(calls).toBeGreaterThanOrEqual(4);
    expect(sink.frames.length).toBe(calls);
    for (const frame of sink.frames) {
      expect(frame.length).toBe(FRAME_SAMPLES);
      expect(frame.every((v) => v === 0)).toBe(true);
    }
  });

  it("unmounts a mic source that throws and keeps the music playing", () => {
    const music = new ConstSource(0.5);
    const mixer = makeMixer(music, 0.3);
    let calls = 0;
    mixer.addMicSource({
      getFrame() {
        calls += 1;
        throw new Error("mic boom");
      },
    });
    const levels = render(mixer, 20);
    expect(calls).toBe(1);
    expect(mixer.micActive).toBe(false);
    expect(levels.every((v) => v === 0.5)).toBe(true); // never ducked, never silenced
  });

  it("keeps ticking when the sink throws", async () => {
    let writes = 0;
    const sink: FrameSink = {
      writeFrame() {
        writes += 1;
        throw new Error("fifo gone");
      },
    };
    const mixer = new Mixer(new ConstSource(0.1), "track", sink, silentLogger());
    mixers.push(mixer);
    mixer.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    mixer.stop();
    // Each tick tries the real frame, then the silence frame.
    expect(writes).toBeGreaterThanOrEqual(8);
  });
});
