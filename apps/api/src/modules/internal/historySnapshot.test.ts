import { afterEach, describe, expect, it } from "vitest";
import { historySnapshot, setListenerCountProvider } from "./historySnapshot.js";

const song = {
  artist: "Artist",
  album: "Album",
  composer: "Composer A; Composer B",
  lyricist: "Lyricist",
  publisher: "Publisher",
  isrc: "CZA011800123",
};

afterEach(() => setListenerCountProvider(() => null));

describe("historySnapshot (claimNextQueueItem's history row)", () => {
  it("copies the song's rights metadata into the snapshots", () => {
    expect(historySnapshot({ song, podcastEpisode: null }, "Title")).toEqual({
      titleSnapshot: "Title",
      artistSnapshot: "Artist",
      albumSnapshot: "Album",
      composerSnapshot: "Composer A; Composer B",
      lyricistSnapshot: "Lyricist",
      publisherSnapshot: "Publisher",
      isrcSnapshot: "CZA011800123",
      listenersAtStart: null,
    });
  });

  it("non-song items get null rights snapshots; podcasts keep the podcast title as artist", () => {
    expect(historySnapshot({ song: null, podcastEpisode: { podcast: { title: "Pod" } } }, "Episode")).toEqual({
      titleSnapshot: "Episode",
      artistSnapshot: "Pod",
      albumSnapshot: null,
      composerSnapshot: null,
      lyricistSnapshot: null,
      publisherSnapshot: null,
      isrcSnapshot: null,
      listenersAtStart: null,
    });
  });

  it("listenersAtStart comes from the registered listener-count provider", () => {
    setListenerCountProvider(() => 7);
    expect(historySnapshot({ song, podcastEpisode: null }, "Title").listenersAtStart).toBe(7);
  });
});
