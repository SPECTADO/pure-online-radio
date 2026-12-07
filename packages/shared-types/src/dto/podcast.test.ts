import { describe, expect, it } from "vitest";
import { CreatePodcastRequestSchema, PodcastEpisodeListQuerySchema } from "./podcast.js";
import { CreateQueueEntryRequestSchema } from "./queue-entry.js";
import { ScheduleRuleItemInputSchema } from "./schedule.js";
import { PickRuleInputSchema, UpsertClockWheelRequestSchema } from "./clock-wheel.js";
import { MonitorTrackSchema } from "../nats/monitor.js";
import { TrackDirectiveSchema } from "./playback-directive.js";

const itemSchemas = [
  ["CreateQueueEntryRequestSchema", CreateQueueEntryRequestSchema],
  ["ScheduleRuleItemInputSchema", ScheduleRuleItemInputSchema],
] as const;

describe.each(itemSchemas)("%s podcast reference", (_name, schema) => {
  it("accepts PODCAST with a dynamic selection", () => {
    const r = schema.safeParse({ mediaKind: "PODCAST", mediaId: "p1", podcastSelection: "LATEST" });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ podcastEpisodeId: null, podcastSelection: "LATEST", skipIfAlreadyPlayed: false });
  });

  it("accepts PODCAST with a fixed episode and the skip toggle", () => {
    const r = schema.safeParse({
      mediaKind: "PODCAST",
      mediaId: "p1",
      podcastEpisodeId: "e1",
      skipIfAlreadyPlayed: true,
    });
    expect(r.success).toBe(true);
  });

  it("rejects PODCAST with both a fixed episode and a selection", () => {
    const r = schema.safeParse({
      mediaKind: "PODCAST",
      mediaId: "p1",
      podcastEpisodeId: "e1",
      podcastSelection: "RANDOM",
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/exactly one of podcastEpisodeId or podcastSelection/);
  });

  it("rejects PODCAST with neither", () => {
    const r = schema.safeParse({ mediaKind: "PODCAST", mediaId: "p1" });
    expect(r.success).toBe(false);
  });

  it("rejects podcast fields on a SONG", () => {
    expect(schema.safeParse({ mediaKind: "SONG", mediaId: "s1", podcastSelection: "LATEST" }).success).toBe(false);
    expect(schema.safeParse({ mediaKind: "SONG", mediaId: "s1", skipIfAlreadyPlayed: true }).success).toBe(false);
  });

  it("accepts a SONG without podcast fields and applies the defaults", () => {
    const r = schema.safeParse({ mediaKind: "SONG", mediaId: "s1" });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ podcastEpisodeId: null, podcastSelection: null, skipIfAlreadyPlayed: false });
  });
});

describe("PickRuleInputSchema", () => {
  const podcastStep = {
    mediaKind: "PODCAST",
    selectionStrategy: "RANDOM",
    categoryId: null,
    tag: null,
    podcastId: "p1",
    podcastSelection: "SECOND_LATEST",
    skipIfAlreadyPlayed: true,
  } as const;

  it("accepts a complete PODCAST step", () => {
    expect(PickRuleInputSchema.safeParse(podcastStep).success).toBe(true);
  });

  it("rejects a PODCAST step without podcastId", () => {
    expect(PickRuleInputSchema.safeParse({ ...podcastStep, podcastId: null }).success).toBe(false);
  });

  it("rejects a PODCAST step without podcastSelection", () => {
    expect(PickRuleInputSchema.safeParse({ ...podcastStep, podcastSelection: null }).success).toBe(false);
  });

  it("rejects a PODCAST step with a categoryId", () => {
    expect(PickRuleInputSchema.safeParse({ ...podcastStep, categoryId: "c1" }).success).toBe(false);
  });

  it("rejects a SONG step with skipIfAlreadyPlayed", () => {
    const r = PickRuleInputSchema.safeParse({
      mediaKind: "SONG",
      selectionStrategy: "RANDOM",
      categoryId: null,
      tag: null,
      skipIfAlreadyPlayed: true,
    });
    expect(r.success).toBe(false);
  });

  it("accepts a legacy SONG step without the podcast fields (defaults applied)", () => {
    const r = UpsertClockWheelRequestSchema.safeParse({
      name: "w",
      slots: [],
      steps: [{ mediaKind: "SONG", selectionStrategy: "RANDOM", categoryId: null, tag: null }],
    });
    expect(r.success).toBe(true);
    expect(r.data?.steps[0]).toMatchObject({ podcastId: null, podcastSelection: null, skipIfAlreadyPlayed: false });
  });
});

describe("PodcastEpisodeListQuerySchema", () => {
  it('parses includeUnavailable "false" as false (not the z.coerce.boolean trap)', () => {
    expect(PodcastEpisodeListQuerySchema.parse({ includeUnavailable: "false" }).includeUnavailable).toBe(false);
    expect(PodcastEpisodeListQuerySchema.parse({ includeUnavailable: "true" }).includeUnavailable).toBe(true);
    expect(PodcastEpisodeListQuerySchema.parse({})).toEqual({ page: 1, pageSize: 50, includeUnavailable: false });
  });
});

describe("CreatePodcastRequestSchema", () => {
  it("trims the feed URL and accepts http(s) only", () => {
    expect(CreatePodcastRequestSchema.parse({ feedUrl: "  https://example.com/feed.xml " }).feedUrl).toBe(
      "https://example.com/feed.xml",
    );
    expect(CreatePodcastRequestSchema.safeParse({ feedUrl: "ftp://example.com/feed.xml" }).success).toBe(false);
    expect(CreatePodcastRequestSchema.safeParse({ feedUrl: "https://example.com/", refreshIntervalMinutes: 1 }).success).toBe(
      false,
    );
  });
});

describe("wire shapes", () => {
  it("TrackDirectiveSchema accepts a PODCAST directive with a publisher URL and an estimated duration", () => {
    const r = TrackDirectiveSchema.safeParse({
      type: "track",
      requestId: "r1",
      mediaKind: "PODCAST",
      mediaId: "e1",
      title: "Episode",
      artist: "Podcast",
      coverArtUrl: "/public/podcasts/p1/image",
      durationMs: 1_800_000,
      durationEstimated: true,
      url: "https://publisher.example/ep.mp3",
      urlExpiresAt: "2026-12-08T10:00:00.000Z",
      mixInPointMs: null,
      mixInDurationMs: null,
      mixOutPointMs: null,
      mixOutDurationMs: null,
    });
    expect(r.success).toBe(true);
  });

  it("MonitorTrackSchema accepts PODCAST and keeps durationEstimated optional", () => {
    const base = {
      mediaKind: "PODCAST",
      mediaId: "e1",
      title: "Episode",
      startedAt: "2026-12-07T10:00:00.000Z",
      startOffsetMs: 0,
      fileDurationMs: 1_800_000,
      fadeInMs: 0,
    };
    expect(MonitorTrackSchema.safeParse(base).success).toBe(true);
    expect(MonitorTrackSchema.safeParse({ ...base, durationEstimated: true }).success).toBe(true);
  });
});
