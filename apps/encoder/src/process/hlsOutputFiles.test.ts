import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { silentLogger } from "../__tests__/helpers.js";
import { hlsPlaylistMtimeMs, removeHlsOutput } from "./hlsOutputFiles.js";

describe("HLS output files", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hls-output-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("removeHlsOutput removes the playlists and segments and leaves other files alone", () => {
    fs.mkdirSync(path.join(dir, "low"));
    fs.mkdirSync(path.join(dir, "high"));
    fs.writeFileSync(path.join(dir, "master.m3u8"), "#EXTM3U\n");
    fs.writeFileSync(path.join(dir, "low", "playlist.m3u8"), "#EXTM3U\n");
    fs.writeFileSync(path.join(dir, "high", "segment_00000001.ts"), "x");
    fs.writeFileSync(path.join(dir, "keep.txt"), "x");
    removeHlsOutput(dir, silentLogger());
    expect(fs.readdirSync(dir)).toEqual(["keep.txt"]);
    // Nothing there: still fine.
    removeHlsOutput(dir, silentLogger());
  });

  it("hlsPlaylistMtimeMs reads the low playlist's modification time, null without one", () => {
    expect(hlsPlaylistMtimeMs(dir)).toBeNull();
    fs.mkdirSync(path.join(dir, "low"));
    fs.writeFileSync(path.join(dir, "low", "playlist.m3u8"), "#EXTM3U\n");
    expect(hlsPlaylistMtimeMs(dir)).toBe(fs.statSync(path.join(dir, "low", "playlist.m3u8")).mtimeMs);
  });
});
