import { describe, expect, it } from "vitest";
import type { QueueEntryDTO } from "@spectado/shared-types";
import { formatItemDuration, pendingQueuedEpisodeIds } from "./podcasts";

const entry = (over: Partial<QueueEntryDTO>): QueueEntryDTO =>
  ({
    id: "q1",
    mediaKind: "PODCAST",
    mediaId: "ep1",
    status: "PENDING",
    podcastSelection: null,
    durationMs: 29 * 60_000,
    durationEstimated: false,
    ...over,
  }) as QueueEntryDTO;

describe("formatItemDuration", () => {
  it("always marks podcasts as approximate", () => {
    expect(formatItemDuration(entry({}))).toBe("≈ 29:00");
  });
  it("only marks other kinds when flagged estimated", () => {
    expect(formatItemDuration({ mediaKind: "SONG", durationMs: 180_000, durationEstimated: false })).toBe("3:00");
    expect(formatItemDuration({ mediaKind: "SONG", durationMs: 180_000, durationEstimated: true })).toBe("≈ 3:00");
  });
});

describe("pendingQueuedEpisodeIds", () => {
  it("collects pending fixed podcast episodes only", () => {
    const ids = pendingQueuedEpisodeIds([
      entry({ mediaId: "a" }),
      entry({ mediaId: "b", status: "PLAYED" }),
      entry({ mediaId: "c", podcastSelection: "LATEST" }),
      entry({ mediaId: "d", mediaKind: "SONG" }),
    ]);
    expect([...ids]).toEqual(["a"]);
  });
});
