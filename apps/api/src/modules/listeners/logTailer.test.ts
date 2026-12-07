/**
 * The playlist log tailer (ADR-0020) against real files: starting mid-file, appends, partial lines, Caddy's roll
 * (rename + re-create), truncation, a file that appears late, the per-poll byte budget and over-long lines.
 */
import { appendFile, mkdtemp, rename, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LogFileTailer, type LogTailerOptions } from "./logTailer.js";

let dir: string;
let file: string;
let lines: string[];
let tailer: LogFileTailer;

function makeTailer(options: Partial<LogTailerOptions> = {}): LogFileTailer {
  tailer = new LogFileTailer({ path: file, onLine: (line) => lines.push(line), ...options });
  return tailer;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "logtailer-"));
  file = join(dir, "playlists.log");
  lines = [];
});
afterEach(async () => {
  await tailer?.close();
  await rm(dir, { recursive: true, force: true });
});

describe("LogFileTailer", () => {
  it("starts at the end of an existing file, then reads only what is appended", async () => {
    await writeFile(file, "old-1\nold-2\n");
    const t = makeTailer();
    await t.poll();
    expect(t.isFollowing()).toBe(true);
    expect(lines).toEqual([]);

    await appendFile(file, "new-1\nnew-2\n");
    await t.poll();
    expect(lines).toEqual(["new-1", "new-2"]);
    await t.poll();
    expect(lines).toEqual(["new-1", "new-2"]);
  });

  it("holds a partial line until its newline arrives", async () => {
    await writeFile(file, "");
    const t = makeTailer();
    await t.poll();
    await appendFile(file, '{"a":');
    await t.poll();
    expect(lines).toEqual([]);
    await appendFile(file, "1}\nnext");
    await t.poll();
    expect(lines).toEqual(['{"a":1}']);
    await appendFile(file, "\n");
    await t.poll();
    expect(lines).toEqual(['{"a":1}', "next"]);
  });

  it("a file that only appears later is read from its start; a missing file is not an error", async () => {
    const t = makeTailer();
    await t.poll();
    expect(t.isFollowing()).toBe(false);
    await writeFile(file, "first\n");
    await t.poll();
    expect(t.isFollowing()).toBe(true);
    expect(lines).toEqual(["first"]);
  });

  it("follows a roll: drains the renamed file, then reads the new one from offset 0", async () => {
    await writeFile(file, "");
    const t = makeTailer();
    await t.poll();
    await appendFile(file, "a\n");
    await t.poll();
    // Caddy (timberjack): last lines land in the old file, it is renamed, and a new file is created.
    await appendFile(file, "b\n");
    await rename(file, join(dir, "playlists-2026-12-07T21-32-37.555-size.log"));
    await t.poll(); // path missing for a moment: keep the old handle, which still yields "b"
    expect(lines).toEqual(["a", "b"]);
    expect(t.isFollowing()).toBe(true);
    await writeFile(file, "c\n");
    await t.poll();
    expect(lines).toEqual(["a", "b", "c"]);
    await appendFile(file, "d\n");
    await t.poll();
    expect(lines).toEqual(["a", "b", "c", "d"]);
  });

  it("a roll where the new file already exists at the next poll loses nothing from the old one", async () => {
    await writeFile(file, "");
    const t = makeTailer();
    await t.poll();
    await appendFile(file, "old-tail\n");
    await rename(file, join(dir, "backup.log"));
    await writeFile(file, "new-head\n");
    await t.poll();
    expect(lines).toEqual(["old-tail", "new-head"]);
  });

  it("restarts at offset 0 after the file is truncated", async () => {
    await writeFile(file, "");
    const t = makeTailer();
    await t.poll();
    await appendFile(file, "one line that is long\n");
    await t.poll();
    await truncate(file, 0);
    await appendFile(file, "short\n");
    await t.poll();
    expect(lines).toEqual(["one line that is long", "short"]);
  });

  it("reads at most maxBytesPerPoll per poll and continues on the next one", async () => {
    await writeFile(file, "");
    const t = makeTailer({ maxBytesPerPoll: 8, chunkBytes: 4 });
    await t.poll();
    await appendFile(file, "aaa\nbbb\nccc\nddd\n");
    await t.poll();
    expect(lines).toEqual(["aaa", "bbb"]);
    await t.poll();
    expect(lines).toEqual(["aaa", "bbb", "ccc", "ddd"]);
  });

  it("drops a line longer than maxLineBytes and keeps the following ones", async () => {
    await writeFile(file, "");
    const t = makeTailer({ maxLineBytes: 10, chunkBytes: 4 });
    await t.poll();
    await appendFile(file, `ok\n${"x".repeat(50)}\nfine\n`);
    await t.poll();
    expect(lines).toEqual(["ok", "fine"]);
  });
});
