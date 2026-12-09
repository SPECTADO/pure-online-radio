import { describe, expect, it } from "vitest";
import { safeAudioContentType, safeImageContentType, sniffImageType } from "./safeMedia.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const GIF = Buffer.from("GIF89a\x01\x00", "latin1");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 2, 3, 4]), Buffer.from("WEBPVP8 ")]);

describe("sniffImageType", () => {
  it("recognises the raster formats by their bytes", () => {
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(JPEG)).toBe("image/jpeg");
    expect(sniffImageType(GIF)).toBe("image/gif");
    expect(sniffImageType(WEBP)).toBe("image/webp");
    expect(sniffImageType(new Uint8Array(PNG))).toBe("image/png");
  });

  it("refuses everything a browser would render as a page or run", () => {
    expect(sniffImageType(Buffer.from('<script src="/api/public/songs/x/cover-art"></script>'))).toBeNull();
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'))).toBeNull();
    expect(sniffImageType(Buffer.from("fetch('/api/users',{method:'POST'})"))).toBeNull();
    expect(sniffImageType(Buffer.from("RIFF\x00\x00\x00\x00WAVEfmt ", "latin1"))).toBeNull();
    expect(sniffImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe("safeImageContentType", () => {
  it("passes only the raster types", () => {
    expect(safeImageContentType("image/png")).toBe("image/png");
    expect(safeImageContentType("IMAGE/JPEG; charset=x")).toBe("image/jpeg");
    for (const type of ["text/html", "image/svg+xml", "text/javascript", "application/xhtml+xml", "", null, undefined]) {
      expect(safeImageContentType(type)).toBe("application/octet-stream");
    }
  });
});

describe("safeAudioContentType", () => {
  it("keeps media types and falls back past anything else", () => {
    expect(safeAudioContentType("audio/mpeg")).toBe("audio/mpeg");
    expect(safeAudioContentType("video/mp4; codecs=mp4a")).toBe("video/mp4");
    expect(safeAudioContentType("application/ogg")).toBe("application/ogg");
    expect(safeAudioContentType("text/html", "audio/x-m4a")).toBe("audio/x-m4a");
    expect(safeAudioContentType("text/javascript", "text/html")).toBe("application/octet-stream");
    expect(safeAudioContentType("audio/mpeg, text/html")).toBe("application/octet-stream");
    expect(safeAudioContentType(null, undefined)).toBe("application/octet-stream");
  });
});
