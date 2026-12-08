import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { capturingLogger, silentLogger } from "../__tests__/helpers.js";
import { FifoWriter } from "./fifoWriter.js";
import { FRAME_BYTES } from "./types.js";

describe("FifoWriter", () => {
  let dir: string;
  let writer: FifoWriter | null;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fifo-writer-"));
    writer = null;
  });

  afterEach(() => {
    writer?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("creates a missing FIFO (and its directory) on open", () => {
    const fifo = path.join(dir, "pcm", "hls.fifo");
    writer = new FifoWriter(fifo, silentLogger());
    writer.open();
    expect(fs.statSync(fifo).isFIFO()).toBe(true);
  });

  it("refuses a path that exists and is not a FIFO", () => {
    const file = path.join(dir, "plain");
    fs.writeFileSync(file, "x");
    writer = new FifoWriter(file, silentLogger());
    expect(() => writer!.open()).toThrow(/not a FIFO/);
  });

  it("drain() empties what no reader took, so the next reader starts with fresh frames", () => {
    const fifo = path.join(dir, "icecast.fifo");
    writer = new FifoWriter(fifo, silentLogger());
    writer.open();
    // Fill the pipe until a frame only partly fits (the pipe's size differs between Linux and macOS).
    const stale = Buffer.alloc(FRAME_BYTES, 1);
    for (let i = 0; i < 20; i++) writer.writeFrame(stale);
    expect(writer.drain()).toBeGreaterThan(0);
    expect(writer.drain()).toBe(0);

    // The partly written stale frame is forgotten too: the reader starts on a fresh frame's first byte.
    const fresh = Buffer.alloc(FRAME_BYTES, 2);
    writer.writeFrame(fresh);
    const fd = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      const got = Buffer.alloc(FRAME_BYTES * 2);
      const read = fs.readSync(fd, got, 0, got.length, null);
      expect(read).toBeGreaterThan(0);
      expect(got.subarray(0, read).every((byte) => byte === 2)).toBe(true);
    } finally {
      fs.closeSync(fd);
    }
  });

  it("does not warn about frames dropped right after drain() (a new reader is starting)", () => {
    const { logger, lines } = capturingLogger();
    writer = new FifoWriter(path.join(dir, "hls.fifo"), logger);
    writer.open();
    writer.drain();
    for (let i = 0; i < 2_000; i++) writer.writeFrame(Buffer.alloc(FRAME_BYTES));
    expect(lines.some((line) => line.includes("PCM FIFO full"))).toBe(false);
  });

  it("drops frames without blocking once nobody reads, and warns about it", () => {
    const { logger, lines } = capturingLogger();
    writer = new FifoWriter(path.join(dir, "hls.fifo"), logger);
    writer.open();
    // Far more than any pipe buffer: must return, not block.
    for (let i = 0; i < 2_000; i++) writer.writeFrame(Buffer.alloc(FRAME_BYTES));
    expect(lines.some((line) => line.includes("PCM FIFO full"))).toBe(true);
  });
});
