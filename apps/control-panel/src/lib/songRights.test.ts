import { describe, expect, it } from "vitest";
import { changedRightsFields, rightsFormValues } from "./songRights";

const song = { composer: "Bach", lyricist: null, publisher: null, isrc: "CZABC2600001", year: 1998 };

describe("changedRightsFields", () => {
  it("sends nothing when the user changed no rights field (whitespace/case alone is no change)", () => {
    const initial = rightsFormValues(song);
    expect(changedRightsFields(initial, initial)).toEqual([]);
    expect(changedRightsFields(initial, { ...initial, composer: " Bach ", isrc: "czabc2600001" })).toEqual([]);
  });

  it("sends only the changed fields, trimmed, ISRC upper-cased", () => {
    const initial = rightsFormValues(song);
    expect(changedRightsFields(initial, { ...initial, lyricist: " Smith ", isrc: "gbaaa0000001" })).toEqual([
      ["lyricist", "Smith"],
      ["isrc", "GBAAA0000001"],
    ]);
  });

  it("clears with \"\" for text and \"null\" for the year", () => {
    const initial = rightsFormValues(song);
    expect(changedRightsFields(initial, { ...initial, composer: "", year: " " })).toEqual([
      ["composer", ""],
      ["year", "null"],
    ]);
    expect(changedRightsFields(initial, { ...initial, year: "2001" })).toEqual([["year", "2001"]]);
  });
});
