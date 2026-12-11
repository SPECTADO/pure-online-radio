import { describe, expect, it } from "vitest";
import { searchHelp } from "./search";

const pages = [
  { slug: null, title: "Help", text: "Contents of the help." },
  { slug: "queue", title: "The queue", text: "The queue lists what plays next.\nDrag a song to move it." },
  { slug: "clock-wheels", title: "Clock wheels", text: `${"Filler text. ".repeat(20)}A wheel fills the queue every hour.` },
];

describe("searchHelp", () => {
  it("returns nothing for an empty query", () => {
    expect(searchHelp(pages, "  ")).toEqual([]);
  });

  it("matches every word, case-insensitive, title matches first", () => {
    expect(searchHelp(pages, "QUEUE").map((h) => h.page.slug)).toEqual(["queue", "clock-wheels"]);
    expect(searchHelp(pages, "wheel hour").map((h) => h.page.slug)).toEqual(["clock-wheels"]);
    expect(searchHelp(pages, "queue banana")).toEqual([]);
  });

  it("gives a snippet around the first match, on one line", () => {
    const hit = searchHelp(pages, "hour")[0]!;
    expect(hit.snippet.startsWith("…")).toBe(true);
    expect(hit.snippet).toContain("A wheel fills the queue every hour.");
    expect(searchHelp(pages, "drag")[0]?.snippet).toBe("The queue lists what plays next. Drag a song to move it.");
  });

  it("limits the number of hits", () => {
    expect(searchHelp(pages, "e", 2)).toHaveLength(2);
  });
});
