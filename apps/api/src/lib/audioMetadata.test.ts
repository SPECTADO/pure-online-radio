import { describe, expect, it } from "vitest";
import { extractAudioMetadata, mapRightsMetadata } from "./audioMetadata.js";

describe("mapRightsMetadata (rights tags -> Song columns)", () => {
  it("maps composers, lyricists, publishers, isrcs and year", () => {
    expect(
      mapRightsMetadata({
        composers: ["Jan Novák", " Petr Svoboda "],
        lyricists: ["Eva Dvořáková"],
        writers: ["ignored when lyricists exist"],
        publishers: ["Supraphon"],
        labels: ["ignored when publishers exist"],
        isrcs: ["CZA011800123", "CZA011800999"],
        year: 2018,
      }),
    ).toEqual({
      composer: "Jan Novák; Petr Svoboda",
      lyricist: "Eva Dvořáková",
      publisher: "Supraphon",
      isrc: "CZA011800123",
      year: 2018,
    });
  });

  it("falls back to writers for the lyricist and to labels (ID3 TPUB) for the publisher", () => {
    expect(mapRightsMetadata({ writers: ["A", "B", "A"], labels: ["", "Indies Scope"] })).toMatchObject({
      lyricist: "A; B",
      publisher: "Indies Scope",
    });
  });

  it("returns nulls for missing, blank or nonsensical tags", () => {
    expect(mapRightsMetadata({})).toEqual({ composer: null, lyricist: null, publisher: null, isrc: null, year: null });
    expect(mapRightsMetadata({ composers: [" "], isrcs: [""], year: 0 })).toEqual({
      composer: null,
      lyricist: null,
      publisher: null,
      isrc: null,
      year: null,
    });
  });
});

/** An MP3 whose ID3v2.3 tag carries one APIC (picture) frame with the given MIME field and bytes. */
function mp3WithPicture(mime: string, picture: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from([0]), Buffer.from(`${mime}\0`, "latin1"), Buffer.from([3, 0]), picture]);
  const frameHeader = Buffer.alloc(10);
  frameHeader.write("APIC", 0, "latin1");
  frameHeader.writeUInt32BE(body.length, 4);
  const tagBody = Buffer.concat([frameHeader, body]);
  const size = tagBody.length;
  const tagHeader = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]);
  // MPEG-1 Layer III, 128 kbit/s, 44.1 kHz: 417-byte frames.
  const frame = Buffer.alloc(417);
  frame.writeUInt32BE(0xfffb9064, 0);
  return Buffer.concat([tagHeader, tagBody, ...Array.from({ length: 40 }, () => frame)]);
}

describe("extractAudioMetadata: the embedded picture", () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

  it("drops a picture frame that is not an image, whatever type it claims", async () => {
    for (const [mime, bytes] of [
      ["text/html", '<script src="/api/public/songs/x/cover-art"></script>'],
      ["text/javascript", "fetch('/api/users',{method:'POST'})"],
      ["image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
      ["image/png", "<html><script>alert(1)</script></html>"],
    ] as const) {
      const meta = await extractAudioMetadata(mp3WithPicture(mime, Buffer.from(bytes)), "audio/mpeg");
      expect(meta.durationMs).toBeGreaterThan(0); // the file itself parsed
      expect(meta.picture).toBeNull();
    }
  });

  it("keeps a real image under the type its bytes have, not the claimed one", async () => {
    const meta = await extractAudioMetadata(mp3WithPicture("text/html", PNG), "audio/mpeg");
    expect(meta.picture?.mimeType).toBe("image/png");
    expect(meta.picture?.data.equals(PNG)).toBe(true);
  });
});

describe("extractAudioMetadata: a file the parser cannot read", () => {
  it.each([
    ["a playlist sent as audio/mpegurl", "#EXTM3U\nhttp://example.com/a.ts\n", "audio/mpegurl"],
    ["text sent as audio/mpeg", "just some text, not audio at all", "audio/mpeg"],
    ["an empty file", "", "audio/flac"],
  ])("%s has no duration instead of throwing", async (_name, body, mimeType) => {
    const meta = await extractAudioMetadata(Buffer.from(body), mimeType);
    expect(meta.durationMs).toBe(0);
    expect(meta.picture).toBeNull();
  });
});
