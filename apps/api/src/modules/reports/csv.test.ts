import { describe, expect, it } from "vitest";
import type { AirplayPlayRowDTO } from "@spectado/shared-types";
import { CSV_BOM, durationCell, numberCell, playsCsv, textCell } from "./csv.js";

describe("CSV cells", () => {
  it("RFC 4180 quoting for ; \" CR LF", () => {
    expect(textCell("plain")).toBe("plain");
    expect(textCell("a;b")).toBe('"a;b"');
    expect(textCell('say "hi"')).toBe('"say ""hi"""');
    expect(textCell("line\nbreak")).toBe('"line\nbreak"');
    expect(textCell("comma, is fine")).toBe("comma, is fine");
    expect(textCell(null)).toBe("");
  });

  it("formula-injection guard: = + - @ (and tab/CR) get a leading apostrophe", () => {
    expect(textCell("=HYPERLINK(\"x\")")).toBe('"\'=HYPERLINK(""x"")"');
    expect(textCell("+420")).toBe("'+420");
    expect(textCell("-ish")).toBe("'-ish");
    expect(textCell("@home")).toBe("'@home");
    expect(textCell("\tTab")).toBe("'\tTab");
    expect(textCell("a=b")).toBe("a=b");
  });

  it("decimal comma, no grouping; h:mm:ss durations", () => {
    expect(numberCell(12.5)).toBe("12,5");
    expect(numberCell(1234567)).toBe("1234567");
    expect(numberCell(1 / 3)).toBe("0,33");
    expect(numberCell(null)).toBe("");
    expect(durationCell(205_000)).toBe("0:03:25");
    expect(durationCell(27 * 3_600_000 + 65_000)).toBe("27:01:05");
    expect(durationCell(null)).toBe("");
  });
});

describe("playsCsv", () => {
  it("BOM, ; separator, CRLF, English headers", () => {
    const row: AirplayPlayRowDTO = {
      id: "h1",
      startedAt: "2026-12-01T10:00:00.000Z",
      localDate: "2026-12-01",
      localTime: "11:00:00",
      mediaKind: "SONG",
      title: "Píseň; část 2",
      artist: "Žluťoučký kůň",
      album: null,
      composer: "-Dash",
      lyricist: null,
      publisher: null,
      isrc: "CZ1",
      year: 2001,
      durationMs: 180_000,
      listenersAtStart: 3,
      avgListeners: 2.75,
      peakListeners: 4,
      avgHlsListeners: 1.5,
      avgIcecastListeners: 1.25,
      itemDeleted: false,
    };
    const csv = playsCsv([row]);
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    const lines = csv.slice(1).split("\r\n");
    expect(lines[0]).toBe(
      "Date;Time;Title;Artist;Album;Composer;Lyricist;Publisher;ISRC;Year;Kind;Duration;Listeners at start;Avg listeners;Peak listeners;Avg HLS listeners;Avg Icecast listeners",
    );
    expect(lines[1]).toBe('2026-12-01;11:00:00;"Píseň; část 2";Žluťoučký kůň;;\'-Dash;;;CZ1;2001;SONG;0:03:00;3;2,75;4;1,5;1,25');
    expect(lines[2]).toBe("");
    expect(lines).toHaveLength(3);
  });
});
