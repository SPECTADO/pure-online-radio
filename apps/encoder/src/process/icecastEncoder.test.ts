import { describe, expect, it } from "vitest";
import type { StreamSettingsDTO } from "@spectado/shared-types";
import { loadConfig } from "../config.js";
import { redactArgs } from "./ffmpegProcess.js";
import { PROGRESS_STALE_MS, ProgressTracker, buildIcecastEncoderArgs } from "./icecastEncoder.js";

const config = loadConfig({ NATS_PASSWORD: "n", API_CALLBACK_TOKEN: "t" });
const target = { host: "icecast", port: 8000, sourcePassword: "s3cret-source" };
const settings = (codec: "MP3" | "AAC"): StreamSettingsDTO => ({
  outputMode: "ICECAST",
  codec,
  lowBitrateKbps: 64,
  highBitrateKbps: 192,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
  updatedAt: "2026-12-08T12:00:00.000Z",
});

/** The argv of one output: from its -map to (and including) its URL. */
function outputArgs(args: string[], quality: "low" | "high"): string[] {
  const start = args.indexOf(`[${quality}_in]`) - 1;
  const end = args.findIndex((a, i) => i > start && a.startsWith("icecast://"));
  return args.slice(start, end + 1);
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

describe("buildIcecastEncoderArgs", () => {
  it("reads the master FIFO once, splits it in two and has no -re", () => {
    const args = buildIcecastEncoderArgs(config, settings("MP3"), target);
    expect(args.filter((a) => a === "-i")).toHaveLength(1);
    expect(option(args, "-i")).toBe(config.pcmFifoPath);
    expect(option(args, "-filter_complex")).toBe("asplit=2[low_in][high_in]");
    expect(args).not.toContain("-re");
    expect(option(args, "-progress")).toBe("pipe:1");
  });

  it("pushes MP3 as audio/mpeg: low mono 44.1 kHz, high stereo 48 kHz", () => {
    const args = buildIcecastEncoderArgs(config, settings("MP3"), target);
    const low = outputArgs(args, "low");
    const high = outputArgs(args, "high");
    expect(low).toEqual([
      "-map", "[low_in]", "-c:a", "libmp3lame", "-b:a", "64k", "-ar", "44100", "-ac", "1",
      "-f", "mp3", "-content_type", "audio/mpeg", "-ice_name", "Live stream (low)", "-ice_public", "0",
      "-password", "s3cret-source", "icecast://source@icecast:8000/low",
    ]);
    expect(option(high, "-c:a")).toBe("libmp3lame");
    expect(option(high, "-b:a")).toBe("192k");
    expect(option(high, "-ar")).toBe("48000");
    expect(option(high, "-ac")).toBe("2");
    expect(high.at(-1)).toBe("icecast://source@icecast:8000/high");
  });

  it("pushes AAC as ADTS audio/aac", () => {
    const args = buildIcecastEncoderArgs(config, settings("AAC"), target);
    for (const quality of ["low", "high"] as const) {
      const out = outputArgs(args, quality);
      expect(option(out, "-c:a")).toBe("aac");
      expect(option(out, "-f")).toBe("adts");
      expect(option(out, "-content_type")).toBe("audio/aac");
    }
  });

  it("keeps the password out of the URLs, and the spawn log masks it", () => {
    const args = buildIcecastEncoderArgs(config, settings("MP3"), target);
    expect(args.filter((a) => a.startsWith("icecast://")).some((a) => a.includes("s3cret"))).toBe(false);
    expect(JSON.stringify(redactArgs(args))).not.toContain("s3cret");
  });
});

describe("ProgressTracker", () => {
  const block = (us: number | string) => `total_size=100\nout_time_us=${us}\nout_time=00:00:01.0\nprogress=continue\n`;

  it("is not advancing before the first progress block", () => {
    expect(new ProgressTracker().isAdvancing(0)).toBe(false);
  });

  it("advances when out_time_us grows, also across chunk boundaries", () => {
    const t = new ProgressTracker();
    expect(t.feed(block(1_000_000), 1000)).toBe(true);
    const next = block(3_000_000);
    expect(t.feed(next.slice(0, 20), 3000)).toBe(false);
    expect(t.feed(next.slice(20), 3000)).toBe(true);
    expect(t.lastAdvanceAt).toBe(3000);
  });

  it("does not count a repeated, smaller or N/A output time as progress", () => {
    const t = new ProgressTracker();
    t.feed(block(2_000_000), 1000);
    expect(t.feed(block(2_000_000), 2000)).toBe(false);
    expect(t.feed(block(1_000_000), 3000)).toBe(false);
    expect(t.feed(block("N/A"), 4000)).toBe(false);
    expect(t.lastAdvanceAt).toBe(1000);
  });

  it("goes stale when progress stops", () => {
    const t = new ProgressTracker();
    t.feed(block(1), 1000);
    expect(t.isAdvancing(1000 + PROGRESS_STALE_MS)).toBe(true);
    expect(t.isAdvancing(1001 + PROGRESS_STALE_MS)).toBe(false);
  });
});
