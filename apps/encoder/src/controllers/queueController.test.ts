import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MonitorStateSchema,
  type MonitorState,
  type NowPlayingStatus,
  type PlaybackDirectiveDTO,
  type RelayStartCommand,
  type TrackDirectiveDTO,
} from "@spectado/shared-types";
import { silentLogger } from "../__tests__/helpers.js";

/** Decode sources spawn ffmpeg -- replaced by inert emitters that remember how they were started. */
const created = vi.hoisted(() => ({
  queue: [] as (EventEmitter & { directive: { mediaId: string }; startOffsetMs: number; stalled: boolean })[],
}));
vi.mock("../sources/queueSource.js", () => ({
  QueueSource: class extends EventEmitter {
    stalled = false;
    constructor(
      readonly directive: { mediaId: string },
      _logger: unknown,
      readonly startOffsetMs = 0,
    ) {
      super();
      created.queue.push(this);
    }
    getFrame() {
      return null;
    }
    destroy() {}
  },
}));
vi.mock("../sources/relaySource.js", () => ({
  RelaySource: class extends EventEmitter {
    getFrame() {
      return null;
    }
    destroy() {}
  },
}));

const { QueueController, podcastBackstopMs, MAX_MIC_TAIL_WAIT_MS, MIC_TAIL_MARGIN_MS } = await import("./queueController.js");
const { RelayController } = await import("./relayController.js");
const { MonitorStateTracker } = await import("../nats/monitorState.js");

function song(mediaId: string, overrides: Partial<TrackDirectiveDTO> = {}): TrackDirectiveDTO {
  return {
    type: "track",
    requestId: `req-${mediaId}`,
    mediaKind: "SONG",
    mediaId,
    title: `Song ${mediaId}`,
    artist: null,
    coverArtUrl: null,
    durationMs: 60_000,
    url: "http://garage:3900/bucket/file.mp3",
    urlExpiresAt: new Date(0).toISOString(),
    mixInPointMs: 1_000,
    mixInDurationMs: 3_000,
    mixOutPointMs: 55_000,
    mixOutDurationMs: 5_000,
    ...overrides,
  };
}

function setup(directives: (PlaybackDirectiveDTO | null)[], options: { micLagMs?: () => number } = {}) {
  const monitor: MonitorState[] = [];
  const nowPlaying: NowPlayingStatus[] = [];
  const mixer = { setPrimarySource: vi.fn() };
  const apiClient = {
    fetchNextDirective: vi.fn(async () => directives.shift() ?? null),
    reportPlaybackFailed: vi.fn(async () => undefined),
  };
  const statusPublisher = {
    publishNowPlaying: (s: NowPlayingStatus) => nowPlaying.push(s),
    publishQueueAdvanced: vi.fn(),
    publishRelayStarted: vi.fn(),
    publishRelayEnded: vi.fn(),
    publishError: vi.fn(),
  };
  const logger = silentLogger();
  const tracker = new MonitorStateTracker({
    publish: (state) => monitor.push(MonitorStateSchema.parse(state)),
    readMic: () => ({ active: false, ducked: false, musicVolume: 0.3 }),
    logger,
  });
  const micLagMs = options.micLagMs;
  const queue = new QueueController(mixer as never, apiClient as never, statusPublisher as never, tracker, logger, {
    micPlayout: micLagMs ? { micPlayoutLagMs: micLagMs } : null,
  });
  const relay = new RelayController(mixer as never, queue, statusPublisher as never, tracker, logger);
  return { queue, relay, monitor, nowPlaying, apiClient, statusPublisher, last: () => monitor.at(-1)! };
}

function primaryTrack(state: MonitorState) {
  if (state.primary.kind !== "track") throw new Error(`expected a track, got ${state.primary.kind}`);
  return state.primary;
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-06T10:00:00.000Z") });
  created.queue.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("QueueController -> monitor state", () => {
  it("plain mount: hard cut at the ffmpeg start offset, same startedAt as now-playing", async () => {
    const { queue, last, nowPlaying } = setup([song("a")]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);

    const primary = primaryTrack(last());
    expect(primary.outgoing).toBeNull();
    expect(primary.track).toMatchObject({ mediaKind: "SONG", mediaId: "a", startOffsetMs: 1_000, fadeInMs: 0, fileDurationMs: 60_000 });
    expect(created.queue[0]!.startOffsetMs).toBe(1_000);
    expect(primary.track.startedAt).toBe(nowPlaying.at(-1)!.startedAt);
  });

  it("non-song items start at 0", async () => {
    const { queue, last } = setup([song("ad", { mediaKind: "AD", mixInPointMs: null, mixInDurationMs: null, mixOutPointMs: null, mixOutDurationMs: null })]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(primaryTrack(last()).track).toMatchObject({ mediaKind: "AD", startOffsetMs: 0, fadeInMs: 0 });
  });

  it("crossfade at the mix-out point reports the outgoing track, then clears it once the fade completes", async () => {
    const { queue, last } = setup([song("a"), song("b", { mixInDurationMs: 3_000 })]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    const a = primaryTrack(last()).track;

    // mixOutPointMs - mixInPointMs = 54 s on air before the proactive trigger.
    await vi.advanceTimersByTimeAsync(54_000);
    const fading = primaryTrack(last());
    expect(fading.track).toMatchObject({ mediaId: "b", startOffsetMs: 1_000, fadeInMs: 3_000 });
    expect(fading.track.startedAt).toBe(new Date(Date.parse(a.startedAt) + 54_000).toISOString());
    expect(fading.outgoing).toEqual({ track: a, fadeStartedAt: fading.track.startedAt, fadeOutMs: 5_000 });

    // Transition window = max(5000 out, 3000 in).
    await vi.advanceTimersByTimeAsync(4_999);
    expect(primaryTrack(last()).outgoing).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(primaryTrack(last())).toMatchObject({ track: { mediaId: "b" }, outgoing: null });
  });

  it("a second skip mid-fade reports only the newest outgoing (the song that was fading in)", async () => {
    const { queue, last } = setup([song("a"), song("b", { mixOutDurationMs: 7_000 }), song("c")]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    await queue.handleAdvance({ commandId: "s1", reason: "skip", requestedBy: null });
    const b = primaryTrack(last()).track;
    expect(b.mediaId).toBe("b");

    await vi.advanceTimersByTimeAsync(1_000);
    await queue.handleAdvance({ commandId: "s2", reason: "skip", requestedBy: null });
    const fading = primaryTrack(last());
    expect(fading.track.mediaId).toBe("c");
    expect(fading.outgoing).toEqual({ track: b, fadeStartedAt: fading.track.startedAt, fadeOutMs: 7_000 });

    // The first transition's completion timer was cancelled; only c's (max(7000, 3000)) clears the outgoing.
    await vi.advanceTimersByTimeAsync(6_999);
    expect(primaryTrack(last()).outgoing?.track.mediaId).toBe("b");
    await vi.advanceTimersByTimeAsync(1);
    expect(primaryTrack(last()).outgoing).toBeNull();
  });

  it("a silence directive is a hard cut to silence", async () => {
    const { queue, last } = setup([song("a"), { type: "silence", requestId: "r", reason: "queue-empty", retryAfterMs: 10_000 }]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    await queue.handleAdvance({ commandId: "s1", reason: "skip", requestedBy: null });
    expect(last().primary).toEqual({ kind: "silence" });
  });

  it("a song ending naturally with nothing to crossfade into plays out, then the next item hard-cuts in", async () => {
    const jingle = song("j", { mediaKind: "JINGLE", mixInPointMs: null, mixInDurationMs: null, mixOutPointMs: null, mixOutDurationMs: null });
    const { queue, last } = setup([song("a"), jingle]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(54_000);
    // Deferred: song a still on air.
    expect(primaryTrack(last()).track.mediaId).toBe("a");

    created.queue[0]!.emit("ended", false);
    await vi.advanceTimersByTimeAsync(0);
    expect(primaryTrack(last())).toMatchObject({ track: { mediaId: "j", startOffsetMs: 0, fadeInMs: 0 }, outgoing: null });
  });

  it("relay start/stop: relay replaces the queue, then silence until the queue mounts again", async () => {
    const { queue, relay, monitor, last } = setup([song("a"), song("b")]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);

    const command: RelayStartCommand = {
      commandId: "c1",
      relayId: "r1",
      name: "Evening relay",
      url: "http://upstream.example/stream",
      startAt: new Date().toISOString(),
      endAt: null,
      onFailure: "fallbackToQueue",
    };
    const before = monitor.length;
    await relay.handleRelayStart(command);
    // Exactly one update for the takeover -- no transient silence.
    expect(monitor.slice(before).map((s) => s.primary.kind)).toEqual(["relay"]);
    expect(last().primary).toEqual({ kind: "relay", relayId: "r1", name: "Evening relay", startedAt: new Date().toISOString() });

    const beforeStop = monitor.length;
    await relay.handleRelayStop({ commandId: "c2", relayId: "r1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(monitor.slice(beforeStop).map((s) => s.primary.kind)).toEqual(["silence", "track"]);
    expect(primaryTrack(last())).toMatchObject({ track: { mediaId: "b", fadeInMs: 0 }, outgoing: null });
  });

  it("seq increases on every publish", async () => {
    const { queue, monitor } = setup([song("a"), song("b")]);
    queue.start();
    await vi.advanceTimersByTimeAsync(60_000);
    const seqs = monitor.map((s) => s.seq);
    expect(seqs.length).toBeGreaterThan(2);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    expect(new Set(seqs).size).toBe(seqs.length);
  });
});

function podcast(mediaId: string, overrides: Partial<TrackDirectiveDTO> = {}): TrackDirectiveDTO {
  return song(mediaId, {
    mediaKind: "PODCAST",
    title: `Episode ${mediaId}`,
    url: "https://cdn.example/ep.mp3",
    durationMs: 3_600_000,
    mixInPointMs: null,
    mixInDurationMs: null,
    mixOutPointMs: null,
    mixOutDurationMs: null,
    ...overrides,
  });
}

describe("QueueController -> podcasts", () => {
  it("podcastBackstopMs: estimated -> 3x within [90 min, 4 h]; known 1 h -> 1 h + 15 min; short -> +10 min floor", () => {
    // 30 min fallback estimate (a live-stream URL looks like this) -> 90 min, not half a day.
    expect(podcastBackstopMs(podcast("e", { durationEstimated: true, durationMs: 1_800_000 }))).toBe(90 * 60_000);
    expect(podcastBackstopMs(podcast("e", { durationEstimated: true }))).toBe(3 * 3_600_000);
    expect(podcastBackstopMs(podcast("e", { durationEstimated: true, durationMs: 3 * 3_600_000 }))).toBe(4 * 3_600_000);
    expect(podcastBackstopMs(podcast("e"))).toBe(3_600_000 + 900_000);
    expect(podcastBackstopMs(podcast("e", { durationMs: 60_000 }))).toBe(60_000 + 600_000);
  });

  it("a podcast is not cut at durationMs + 5 s -- only by its own end or the generous backstop", async () => {
    const { queue, apiClient } = setup([podcast("p", { durationMs: 60_000 }), song("next")]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(apiClient.fetchNextDirective).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(apiClient.fetchNextDirective).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600_000 - 5_000);
    expect(apiClient.fetchNextDirective).toHaveBeenCalledTimes(2);
  });

  it("natural EOF advances immediately (hard cut, no crossfade into the next song)", async () => {
    const { queue, apiClient, last, statusPublisher } = setup([podcast("p"), song("next")]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    created.queue[0]!.emit("audio");
    created.queue[0]!.emit("ended", false);
    await vi.advanceTimersByTimeAsync(0);
    expect(apiClient.fetchNextDirective).toHaveBeenCalledTimes(2);
    expect(primaryTrack(last())).toMatchObject({ track: { mediaId: "next", fadeInMs: 0 }, outgoing: null });
    expect(statusPublisher.publishError).not.toHaveBeenCalled();
  });

  it("first failed stream advances immediately and publishes an error; a second failure in a row backs off 5 s", async () => {
    const { queue, apiClient, statusPublisher, last } = setup([podcast("p1"), podcast("p2"), song("next")]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);

    created.queue[0]!.emit("ended", true);
    await vi.advanceTimersByTimeAsync(0);
    expect(apiClient.fetchNextDirective).toHaveBeenCalledTimes(2);
    expect(primaryTrack(last()).track.mediaId).toBe("p2");
    expect(statusPublisher.publishError).toHaveBeenCalledWith(
      "queue",
      'podcast episode "Episode p1" could not be streamed',
      "warning",
      true,
    );

    created.queue[1]!.emit("ended", true);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(apiClient.fetchNextDirective).toHaveBeenCalledTimes(2);
    expect(statusPublisher.publishError).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(apiClient.fetchNextDirective).toHaveBeenCalledTimes(3);
    expect(primaryTrack(last()).track.mediaId).toBe("next");
  });

  it("a failed stream is reported to the api (so it isn't counted as aired); a played one is not", async () => {
    const { queue, apiClient } = setup([
      podcast("p1", { scheduledItemId: "row1" }),
      podcast("p2", { scheduledItemId: "row2" }),
      song("next"),
    ]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    created.queue[0]!.emit("ended", true);
    await vi.advanceTimersByTimeAsync(0);
    expect(apiClient.reportPlaybackFailed).toHaveBeenCalledWith("row1");
    created.queue[1]!.emit("audio");
    created.queue[1]!.emit("ended", false);
    await vi.advanceTimersByTimeAsync(0);
    expect(apiClient.reportPlaybackFailed).toHaveBeenCalledTimes(1);
  });

  it("audio from any item re-arms the immediate skip", async () => {
    const { queue, apiClient } = setup([podcast("p1"), song("s"), podcast("p2"), song("next")]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    created.queue[0]!.emit("ended", true); // immediate -> s
    await vi.advanceTimersByTimeAsync(0);
    created.queue[1]!.emit("audio");
    await queue.handleAdvance({ commandId: "s1", reason: "skip", requestedBy: null }); // -> p2
    expect(apiClient.fetchNextDirective).toHaveBeenCalledTimes(3);
    created.queue[2]!.emit("ended", true); // immediate again
    await vi.advanceTimersByTimeAsync(0);
    expect(apiClient.fetchNextDirective).toHaveBeenCalledTimes(4);
  });

  it("a mid-episode stall (ended, not failed) reports the cut and advances normally", async () => {
    const { queue, apiClient, statusPublisher } = setup([podcast("p"), song("next")]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    created.queue[0]!.emit("audio");
    created.queue[0]!.stalled = true;
    created.queue[0]!.emit("ended", false);
    await vi.advanceTimersByTimeAsync(0);
    expect(apiClient.fetchNextDirective).toHaveBeenCalledTimes(2);
    expect(statusPublisher.publishError).toHaveBeenCalledWith(
      "queue",
      'podcast episode "Episode p" stalled and was cut',
      "warning",
      true,
    );
  });

  it("now-playing flags every podcast durationEstimated (no reliable end); the monitor keeps the feed's flag", async () => {
    const { queue, nowPlaying, last } = setup([podcast("p", { durationMs: 2_700_000 })]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(nowPlaying.at(-1)).toMatchObject({ trackId: "p", durationMs: 2_700_000, durationEstimated: true });
    expect(primaryTrack(last()).track).toMatchObject({ mediaKind: "PODCAST" });
    expect(primaryTrack(last()).track).not.toHaveProperty("durationEstimated");
  });

  it("now-playing and the monitor carry durationEstimated for an estimated episode", async () => {
    const { queue, nowPlaying, last } = setup([podcast("p", { durationEstimated: true, durationMs: 1_800_000 })]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(nowPlaying.at(-1)).toMatchObject({ type: "track", trackId: "p", durationMs: 1_800_000, durationEstimated: true });
    expect(primaryTrack(last()).track).toMatchObject({ mediaKind: "PODCAST", fileDurationMs: 1_800_000, durationEstimated: true, startOffsetMs: 0 });
  });

  it("songs report durationEstimated false and the monitor omits it", async () => {
    const { queue, nowPlaying, last } = setup([song("a")]);
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(nowPlaying.at(-1)!.durationEstimated).toBe(false);
    expect(primaryTrack(last()).track).not.toHaveProperty("durationEstimated");
  });
});

describe("QueueController -> live mic tail", () => {
  /** Starts song a, then returns how many ms after `reason` the next song (b) was mounted. */
  async function msUntilNextSong(reason: "skip" | "manual-start" | "scheduled", micLagMs: () => number): Promise<number> {
    const { queue, last } = setup([song("a"), song("b")], { micLagMs });
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(primaryTrack(last()).track.mediaId).toBe("a");
    void queue.handleAdvance({ commandId: "s1", reason, requestedBy: null });
    for (let ms = 0; ms <= 5_000; ms += 10) {
      await vi.advanceTimersByTimeAsync(ms === 0 ? 0 : 10);
      if (primaryTrack(last()).track.mediaId === "b") return ms;
    }
    throw new Error("the next song never started");
  }

  it("a presenter's skip or manual start waits until the mic audio up to the click has played (lag + margin)", async () => {
    // Still ON AIR, steady state: ~0.85 s of the presenter's words are buffered or in flight.
    expect(await msUntilNextSong("skip", () => 850)).toBe(850 + MIC_TAIL_MARGIN_MS);
    expect(await msUntilNextSong("manual-start", () => 850)).toBe(850 + MIC_TAIL_MARGIN_MS);
  });

  it("does not wait without a mic on air, and never longer than MAX_MIC_TAIL_WAIT_MS", async () => {
    expect(await msUntilNextSong("skip", () => 0)).toBe(0);
    expect(await msUntilNextSong("skip", () => 60_000)).toBe(MAX_MIC_TAIL_WAIT_MS);
  });

  it("scheduled advances and a song's own mix-out never wait for the mic", async () => {
    expect(await msUntilNextSong("scheduled", () => 850)).toBe(0);

    const { queue, last } = setup([song("a"), song("b")], { micLagMs: () => 850 });
    queue.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(54_000); // song a's mix-out trigger
    expect(primaryTrack(last()).track.mediaId).toBe("b");
  });

  it("reads the lag when the skip runs, so a presenter who went off air waits only for the draining tail", async () => {
    let lag = 600; // OFF AIR clicked: the drain still has 600 ms to play
    const ms = msUntilNextSong("skip", () => lag);
    expect(await ms).toBe(600 + MIC_TAIL_MARGIN_MS);
    lag = 0;
    expect(await msUntilNextSong("skip", () => lag)).toBe(0);
  });
});
