import { describe, expect, it, vi } from "vitest";

vi.mock("@spectado/database", () => ({ prisma: {}, Prisma: {} }));
vi.mock("../../lib/storage.js", () => ({ getObjectStream: vi.fn() }));
vi.mock("../../logger.js", async () => {
  const pino = (await import("pino")).default;
  return { logger: pino({ level: "silent" }) };
});

const { backfillSongRightsMetadata, ObjectReadError, replacedFileRightsFill, rightsFill, runSongMetadataBackfill } =
  await import(
  "./songMetadataBackfill.js"
);
type Deps = Parameters<typeof backfillSongRightsMetadata>[1] & {};
type Rights = { composer: string | null; lyricist: string | null; publisher: string | null; isrc: string | null; year: number | null };

const EMPTY: Rights = { composer: null, lyricist: null, publisher: null, isrc: null, year: null };
const TAGS: Rights = { composer: "C", lyricist: "L", publisher: "P", isrc: "ISRC1", year: 1999 };

interface Row extends Rights {
  id: string;
  fileKey: string;
  fileMimeType: string;
  metadataScannedAt: Date | null;
}

/** In-memory fake of the three DB/storage operations, with the same "only null fields" write rule. */
function fakeStore(rows: Row[], tags: Record<string, Rights | Error>) {
  const reads: string[] = [];
  const deps: Deps = {
    async listSongs(mode, cursor, take) {
      return rows
        .filter((r) =>
          mode === "unscanned"
            ? r.metadataScannedAt === null
            : r.composer === null || r.lyricist === null || r.publisher === null || r.isrc === null || r.year === null,
        )
        .filter((r) => cursor === null || r.id > cursor)
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, take)
        .map((r) => ({ ...r }));
    },
    async readRights(song) {
      reads.push(song.id);
      const t = tags[song.id];
      if (t instanceof Error) throw t;
      return t ?? EMPTY;
    },
    async saveSong(id, fill, scannedAt) {
      const row = rows.find((r) => r.id === id)!;
      for (const [k, v] of Object.entries(fill)) {
        const key = k as keyof Rights;
        if (row[key] === null) (row as unknown as Record<string, unknown>)[key] = v;
      }
      row.metadataScannedAt = scannedAt;
    },
  };
  return { deps, reads };
}

const row = (id: string, over: Partial<Row> = {}): Row => ({
  id,
  fileKey: `songs/${id}/original.mp3`,
  fileMimeType: "audio/mpeg",
  metadataScannedAt: null,
  ...EMPTY,
  ...over,
});

describe("rightsFill", () => {
  it("keeps only fields that are null on the song and present in the tags", () => {
    expect(rightsFill({ ...EMPTY, composer: "Manual" }, { ...TAGS, isrc: null })).toEqual({
      lyricist: "L",
      publisher: "P",
      year: 1999,
    });
  });
});

describe("replacedFileRightsFill", () => {
  it("fills only still-empty fields the request did not set", () => {
    const existing = { ...EMPTY, composer: "Kept" };
    // The panel sent only `lyricist` (the user changed it); everything else is left to the new file's tags.
    expect(replacedFileRightsFill(existing, TAGS, { lyricist: "Typed" })).toEqual({
      publisher: "P",
      isrc: "ISRC1",
      year: 1999,
    });
    // A field explicitly cleared in the same request (null) is not refilled either.
    expect(replacedFileRightsFill(EMPTY, TAGS, { year: null, isrc: null })).toEqual({
      composer: "C",
      lyricist: "L",
      publisher: "P",
    });
  });
});

describe("backfillSongRightsMetadata", () => {
  it("fills only null fields, never overwrites a manual value, and is idempotent", async () => {
    const rows = [row("a"), row("b", { composer: "Manual composer", year: 2001 }), row("c")];
    const { deps, reads } = fakeStore(rows, { a: TAGS, b: TAGS, c: EMPTY });

    const first = await backfillSongRightsMetadata("unscanned", deps);
    expect(first).toEqual({ scanned: 3, filled: 2, failed: 0 });
    expect(rows[0]).toMatchObject(TAGS);
    expect(rows[1]).toMatchObject({ composer: "Manual composer", year: 2001, lyricist: "L", isrc: "ISRC1" });
    expect(rows.every((r) => r.metadataScannedAt instanceof Date)).toBe(true);

    // Second startup run: nothing left unscanned, no object is read again.
    reads.length = 0;
    expect(await backfillSongRightsMetadata("unscanned", deps)).toEqual({ scanned: 0, filled: 0, failed: 0 });
    expect(reads).toEqual([]);

    // The rescan endpoint revisits songs with empty fields (c) but changes nothing that is set.
    const before = structuredClone(rows.map(({ metadataScannedAt: _, ...r }) => r));
    expect(await backfillSongRightsMetadata("missing", deps)).toEqual({ scanned: 1, filled: 0, failed: 0 });
    expect(reads).toEqual(["c"]);
    expect(rows.map(({ metadataScannedAt: _, ...r }) => r)).toEqual(before);
  });

  it("leaves a song unstamped when storage fails (retried next run), stamps it when the file can't be parsed", async () => {
    const rows = [row("a"), row("b")];
    const { deps } = fakeStore(rows, { a: new ObjectReadError("garage down"), b: new Error("not audio") });
    expect(await backfillSongRightsMetadata("unscanned", deps)).toEqual({ scanned: 0, filled: 0, failed: 2 });
    expect(rows[0]!.metadataScannedAt).toBeNull();
    expect(rows[1]!.metadataScannedAt).toBeInstanceOf(Date);
  });

  it("pages through more than one page of songs", async () => {
    const rows = Array.from({ length: 250 }, (_, i) => row(`s${String(i).padStart(3, "0")}`));
    const { deps } = fakeStore(rows, Object.fromEntries(rows.map((r) => [r.id, TAGS])));
    expect(await backfillSongRightsMetadata("unscanned", deps)).toEqual({ scanned: 250, filled: 250, failed: 0 });
  });
});

describe("runSongMetadataBackfill", () => {
  it("runs one scan at a time, queues another mode instead of returning the running one's result", async () => {
    // a: scanned already but still missing fields (only "missing" sees it); b: never scanned.
    const rows = [row("a", { metadataScannedAt: new Date(0) }), row("b")];
    const { deps, reads } = fakeStore(rows, { a: TAGS, b: TAGS });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const gated: Deps = { ...deps, readRights: async (song) => (await gate, deps.readRights(song)) };

    const unscanned = runSongMetadataBackfill("unscanned", gated);
    const missing = runSongMetadataBackfill("missing", gated);
    const missingAgain = runSongMetadataBackfill("missing", gated);
    expect(missingAgain).toBe(missing); // a waiting run of the same mode is joined
    release();
    expect(await unscanned).toEqual({ scanned: 1, filled: 1, failed: 0 });
    // The "missing" run ran after it, on its own: b is now complete, a still had empty fields.
    expect(await missing).toEqual({ scanned: 1, filled: 1, failed: 0 });
    expect(reads).toEqual(["b", "a"]);
  });

  it("a request during a running scan of the same mode queues a fresh run", async () => {
    const rows = [row("a")];
    const { deps, reads } = fakeStore(rows, { a: EMPTY });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const gated: Deps = { ...deps, readRights: async (song) => (await gate, deps.readRights(song)) };
    const first = runSongMetadataBackfill("missing", gated);
    await Promise.resolve();
    await Promise.resolve(); // let the first run start (it is now reading, no longer waiting)
    const second = runSongMetadataBackfill("missing", gated);
    expect(second).not.toBe(first);
    release();
    await first;
    await second;
    expect(reads).toEqual(["a", "a"]);
  });

  it("a failed run does not block the next one", async () => {
    const failing: Deps = { ...fakeStore([], {}).deps, listSongs: async () => Promise.reject(new Error("db down")) };
    await expect(runSongMetadataBackfill("unscanned", failing)).rejects.toThrow("db down");
    const { deps } = fakeStore([row("a")], { a: TAGS });
    expect(await runSongMetadataBackfill("unscanned", deps)).toEqual({ scanned: 1, filled: 1, failed: 0 });
  });
});
