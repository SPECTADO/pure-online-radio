import { describe, expect, it } from "vitest";
import { mapRightsMetadata } from "./audioMetadata.js";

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
