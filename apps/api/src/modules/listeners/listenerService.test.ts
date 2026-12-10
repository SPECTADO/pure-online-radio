/**
 * The listener sampler and its wiring (brief §2, ADR-0020; v0.6.0 ADR-0030): the minute rollover (one
 * ListenerSample upsert per finished minute, distinct clients + peak of the 10-second readings), the
 * `radio.control.listeners` publish, a real log file line reaching the collector, listenersAtStart on the claimed
 * history row, the summed count of the running outputs with its split (v0.7.0), and the 25-month prune.
 */
import { appendFile, chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  upserts: [] as Array<{ where: { at: Date }; create: { at: Date; listeners: number; peak: number; hlsListeners: number; icecastListeners: number }; update: unknown }>,
  deleteMany: [] as Array<{ where: { at: { lt: Date } } }>,
}));
const published = vi.hoisted(() => [] as Array<{ subject: string; payload: unknown }>);
// The shared Icecast poll, driven by hand: the service subscribes on start.
const icecastPolls = vi.hoisted(() => ({ listeners: new Set<(poll: unknown, at: number) => void>() }));
const running = vi.hoisted(() => ({ hls: true, icecast: false }));

vi.mock("@spectado/database", () => ({
  prisma: {
    listenerSample: {
      upsert: vi.fn(async (args: (typeof db.upserts)[number]) => {
        db.upserts.push(args);
        return args.create;
      }),
      deleteMany: vi.fn(async (args: (typeof db.deleteMany)[number]) => {
        db.deleteMany.push(args);
        return { count: 0 };
      }),
    },
  },
}));
vi.mock("../icecast/icecastPoller.js", () => ({
  onIcecastPoll: (listener: (poll: unknown, at: number) => void) => {
    icecastPolls.listeners.add(listener);
    return () => icecastPolls.listeners.delete(listener);
  },
}));
vi.mock("../settings/activeOutputs.js", () => ({
  getActiveOutputs: async () => ({ hls: running.hls ? {} : null, icecast: running.icecast ? {} : null }),
}));
vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../nats/client.js", () => ({
  isNatsConnected: () => true,
  publish: (subject: string, schema: { parse: (v: unknown) => unknown }, payload: unknown) => {
    published.push({ subject, payload: schema.parse(payload) });
  },
}));

const { NATS_SUBJECTS, LISTENER_SAMPLE_RETENTION_MONTHS } = await import("@spectado/shared-types");
const { ListenerTracker } = await import("./listenerCollector.js");
const { ListenerSampler } = await import("./listenerSampler.js");
const service = await import("./listenerService.js");
const { historySnapshot } = await import("../internal/historySnapshot.js");
const retention = await import("../../scheduler/listenerSampleRetention.js");

function logLine(clientIp: string, userAgent: string, uri = "/high/stream.m3u8", status = 200): string {
  return JSON.stringify({ request: { client_ip: clientIp, uri, headers: { "User-Agent": [userAgent] } }, status });
}
const hit = (clientIp: string, userAgent = "hls.js") => ({ clientIp, userAgent });
const mountStats = (listeners: number) => ({ connected: true, listeners, listenerPeak: listeners, title: null });
const icecastOk = (low: number, high: number) => ({
  state: "ok" as const,
  stats: { low: mountStats(low), high: mountStats(high), serverStart: null },
});
function emitIcecastPoll(poll: unknown, at: number): void {
  for (const listener of icecastPolls.listeners) listener(poll, at);
}

const MINUTE = Date.UTC(2026, 11, 7, 12, 0, 0);

beforeEach(() => {
  db.upserts.length = 0;
  db.deleteMany.length = 0;
  published.length = 0;
  running.hls = true;
  running.icecast = false;
  service.resetListenerState();
});
afterEach(() => service.stopListenerCollector());

describe("ListenerSampler", () => {
  it("the peak is the highest 10-second reading of the minute; distinct counts everyone seen in it", () => {
    const tracker = new ListenerTracker();
    const sampler = new ListenerSampler(tracker);
    // 12:00:00 one client, 12:00:20 three.
    tracker.record(hit("a"), MINUTE);
    expect(sampler.tick(MINUTE).listeners).toBe(1);
    tracker.record(hit("b"), MINUTE + 15_000);
    tracker.record(hit("c"), MINUTE + 18_000);
    expect(sampler.tick(MINUTE + 20_000).listeners).toBe(3);
    expect(sampler.tick(MINUTE + 50_000).finished).toEqual([]);

    // 12:01:10: "a" expired (last seen 12:00:00), b and c still in the window, d new.
    tracker.record(hit("d"), MINUTE + 65_000);
    const reading = sampler.tick(MINUTE + 70_000);
    expect(reading.listeners).toBe(3);
    expect(reading.finished).toEqual([{ at: new Date(MINUTE), listeners: 3, peak: 3 }]);
    // Closed once only.
    expect(sampler.tick(MINUTE + 80_000).finished).toEqual([]);

    // Nobody for a while: the next minute closes with its own distinct set and peak, then zero minutes follow.
    const next = sampler.tick(MINUTE + 120_000);
    expect(next.finished).toEqual([{ at: new Date(MINUTE + 60_000), listeners: 1, peak: 3 }]);
    expect(next.listeners).toBe(1); // d, seen at 12:01:05
    const later = sampler.tick(MINUTE + 180_000);
    expect(later.listeners).toBe(0);
    expect(later.finished).toEqual([{ at: new Date(MINUTE + 120_000), listeners: 0, peak: 1 }]);
  });

  it("a skipped minute (no tick in it) is still closed from its distinct set", () => {
    const tracker = new ListenerTracker();
    const sampler = new ListenerSampler(tracker);
    sampler.tick(MINUTE);
    tracker.record(hit("a"), MINUTE + 61_000);
    const reading = sampler.tick(MINUTE + 125_000);
    expect(reading.finished).toEqual([
      { at: new Date(MINUTE), listeners: 0, peak: 0 },
      { at: new Date(MINUTE + 60_000), listeners: 1, peak: 0 },
    ]);
  });
});

describe("listener service", () => {
  it("each tick publishes {listeners, at}; the minute rollover upserts one ListenerSample", async () => {
    service.ingestLines(`${logLine("1.1.1.1", "A")}\n${logLine("2.2.2.2", "B")}\n`, MINUTE + 1000);
    service.ingestLines(logLine("1.1.1.1", "A"), MINUTE + 3000); // same client again
    service.ingestLines(logLine("3.3.3.3", "C", "/high/segment_1.ts"), MINUTE + 3000); // not a playlist
    service.ingestLines(logLine("4.4.4.4", "D", "/high/stream.m3u8", 404), MINUTE + 3000); // error
    service.ingestLines("garbage\n{", MINUTE + 3000);
    await service.listenerTick(MINUTE + 10_000);
    expect(published).toEqual([
      {
        subject: NATS_SUBJECTS.control.listeners,
        payload: { listeners: 2, hls: 2, icecast: 0, at: new Date(MINUTE + 10_000).toISOString() },
      },
    ]);
    expect(db.upserts).toEqual([]);

    await service.listenerTick(MINUTE + 60_000);
    expect(db.upserts).toEqual([
      {
        where: { at: new Date(MINUTE) },
        create: { at: new Date(MINUTE), listeners: 2, peak: 2, hlsListeners: 2, icecastListeners: 0 },
        update: { listeners: 2, peak: 2, hlsListeners: 2, icecastListeners: 0 },
      },
    ]);
    expect(service.currentListeners(MINUTE + 63_000)).toEqual({
      listeners: 0,
      hls: 0,
      icecast: 0,
      at: new Date(MINUTE + 63_000).toISOString(),
    });
  });

  it("lines appended to the playlist log file are counted, and the claimed history row gets listenersAtStart", async () => {
    // Not collecting: unknown, not zero.
    expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBeNull();

    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      const file = join(dir, "playlists.log");
      // A line from before the api started is history: skipped.
      await writeFile(file, `${logLine("9.9.9.9", "Old")}\n`);
      await service.startListenerCollector(file, 20);
      expect(service.currentListeners().listeners).toBe(0);
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBe(0);

      await appendFile(file, `${logLine("1.1.1.1", "A")}\n${logLine("2.2.2.2", "B")}\n`);
      await vi.waitFor(() => expect(service.currentListeners().listeners).toBe(2));
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBe(2);

      service.stopListenerCollector();
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a missing log file leaves listenersAtStart null until it appears", async () => {
    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      const file = join(dir, "playlists.log");
      await service.startListenerCollector(file, 20);
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBeNull();
      await writeFile(file, `${logLine("1.1.1.1", "A")}\n`);
      await vi.waitFor(() => expect(service.currentListeners().listeners).toBe(1));
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBe(1);
    } finally {
      service.stopListenerCollector();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a log directory owned by another uid means HLS listeners are unknown: no listenersAtStart, no minute row", async () => {
    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      const file = join(dir, "playlists.log");
      // A stale file from before the upgrade: the tailer would follow it and read a false zero.
      await writeFile(file, `${logLine("9.9.9.9", "Old")}\n`);
      const anotherUid = (process.getuid?.() ?? 1000) + 1;
      await service.startListenerCollector(file, 20, anotherUid);
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBeNull();
      await service.listenerTick(MINUTE + 10_000);
      await service.listenerTick(MINUTE + 61_000);
      expect(db.upserts).toHaveLength(0);

      // Icecast alone is still counted and written once HLS is off for a whole minute.
      running.hls = false;
      running.icecast = true;
      emitIcecastPoll(icecastOk(1, 2), MINUTE + 125_000);
      await service.listenerTick(MINUTE + 130_000);
      await service.listenerTick(MINUTE + 181_000);
      expect(db.upserts.map((u) => u.create.at)).toEqual([new Date(MINUTE + 120_000)]);
    } finally {
      service.stopListenerCollector();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("an unusable log: a minute is judged by whether HLS ran in it, not by the tick that reports it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      const anotherUid = (process.getuid?.() ?? 1000) + 1;
      await service.startListenerCollector(join(dir, "playlists.log"), 20, anotherUid);
      // Minute 1: Icecast only. HLS is switched on just before the rollover's tick.
      running.hls = false;
      running.icecast = true;
      emitIcecastPoll(icecastOk(1, 2), MINUTE + 5000);
      await service.listenerTick(MINUTE + 10_000);
      running.hls = true;
      emitIcecastPoll(icecastOk(1, 2), MINUTE + 61_000);
      await service.listenerTick(MINUTE + 62_000);
      expect(db.upserts.map((u) => u.create)).toEqual([
        { at: new Date(MINUTE), listeners: 3, peak: 3, hlsListeners: 0, icecastListeners: 3 },
      ]);
      // Minute 2 had HLS running: not written, even though HLS is off again when it is reported.
      running.hls = false;
      await service.listenerTick(MINUTE + 121_000);
      expect(db.upserts).toHaveLength(1);
    } finally {
      service.stopListenerCollector();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a log directory its owner may not write is unusable too", async () => {
    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      const file = join(dir, "playlists.log");
      await writeFile(file, "");
      await chmod(dir, 0o555);
      await service.startListenerCollector(file, 20, (await stat(dir)).uid);
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBeNull();
      await service.listenerTick(MINUTE + 10_000);
      await service.listenerTick(MINUTE + 61_000);
      expect(db.upserts).toHaveLength(0);
    } finally {
      service.stopListenerCollector();
      await chmod(dir, 0o755);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a start that is stopped while it looks at the log directory installs nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      const file = join(dir, "playlists.log");
      await writeFile(file, "");
      const starting = service.startListenerCollector(file, 20);
      service.stopListenerCollector();
      await starting;
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBeNull();
    } finally {
      service.stopListenerCollector();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("root (the dev stack's api) never treats the log directory as foreign", async () => {
    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      const file = join(dir, "playlists.log");
      await writeFile(file, "");
      await service.startListenerCollector(file, 20, 0);
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBe(0);
    } finally {
      service.stopListenerCollector();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("listener service with Icecast", () => {
  it("Icecast only: publishes and writes the Icecast count (both mounts summed), HLS clients are not counted", async () => {
    running.hls = false;
    running.icecast = true;
    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      await service.startListenerCollector(join(dir, "playlists.log"), 20);
      service.ingestLines(logLine("1.1.1.1", "A"), MINUTE + 1000);
      emitIcecastPoll(icecastOk(1, 2), MINUTE + 5000);
      await service.listenerTick(MINUTE + 10_000);
      emitIcecastPoll(icecastOk(0, 1), MINUTE + 15_000);
      await service.listenerTick(MINUTE + 20_000);
      expect(published.map((p) => p.payload)).toEqual([
        { listeners: 3, hls: 0, icecast: 3, at: new Date(MINUTE + 10_000).toISOString() },
        { listeners: 1, hls: 0, icecast: 1, at: new Date(MINUTE + 20_000).toISOString() },
      ]);
      expect(service.currentListeners(MINUTE + 21_000)).toMatchObject({ listeners: 1, hls: 0, icecast: 1 });

      await service.listenerTick(MINUTE + 60_000);
      expect(db.upserts.map((u) => u.create)).toEqual([
        { at: new Date(MINUTE), listeners: 3, peak: 3, hlsListeners: 0, icecastListeners: 3 },
      ]);
    } finally {
      service.stopListenerCollector();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("both outputs: the count is HLS + Icecast with the split, in the broadcast and the minute row", async () => {
    running.icecast = true;
    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      await service.startListenerCollector(join(dir, "playlists.log"), 20);
      service.ingestLines(`${logLine("1.1.1.1", "A")}\n${logLine("2.2.2.2", "B")}`, MINUTE + 1000);
      emitIcecastPoll(icecastOk(1, 1), MINUTE + 5000);
      await service.listenerTick(MINUTE + 10_000);
      expect(published.map((p) => p.payload)).toEqual([
        { listeners: 4, hls: 2, icecast: 2, at: new Date(MINUTE + 10_000).toISOString() },
      ]);
      await service.listenerTick(MINUTE + 60_000);
      expect(db.upserts.map((u) => u.create)).toEqual([
        { at: new Date(MINUTE), listeners: 4, peak: 4, hlsListeners: 2, icecastListeners: 2 },
      ]);
    } finally {
      service.stopListenerCollector();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("HLS turned off: its clients still in the log window are not counted any more", async () => {
    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      await service.startListenerCollector(join(dir, "playlists.log"), 20);
      service.ingestLines(logLine("1.1.1.1", "A"), MINUTE + 1000);
      await service.listenerTick(MINUTE + 10_000);
      running.hls = false;
      await service.listenerTick(MINUTE + 20_000);
      expect(published.map((p) => p.payload)).toEqual([
        { listeners: 1, hls: 1, icecast: 0, at: new Date(MINUTE + 10_000).toISOString() },
        { listeners: 0, hls: 0, icecast: 0, at: new Date(MINUTE + 20_000).toISOString() },
      ]);
      expect(service.currentListeners(MINUTE + 21_000)).toMatchObject({ listeners: 0, hls: 0 });
    } finally {
      service.stopListenerCollector();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("listenersAtStart is null while a running output's source is unavailable, a number once it is known", async () => {
    running.hls = false;
    running.icecast = true;
    const dir = await mkdtemp(join(tmpdir(), "listeners-"));
    try {
      const file = join(dir, "playlists.log");
      await writeFile(file, "");
      await service.startListenerCollector(file, 20);
      await service.listenerTick(Date.now()); // the running outputs are learnt on a reading
      // The log file is followed, but with only Icecast running only a good poll makes the count known.
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBeNull();

      emitIcecastPoll(icecastOk(2, 0), Date.now());
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBe(2);

      emitIcecastPoll({ state: "unreachable", error: "no answer within 3 s" }, Date.now());
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBeNull();
      expect(service.currentListeners()).toMatchObject({ listeners: 0, icecast: 0 });

      // Back to HLS only: the followed log file answers again.
      running.hls = true;
      running.icecast = false;
      await service.listenerTick(Date.now());
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBe(0);

      // No output at all is a known zero.
      running.hls = false;
      await service.listenerTick(Date.now());
      expect(historySnapshot({ song: null, podcastEpisode: null }, "T").listenersAtStart).toBe(0);
    } finally {
      service.stopListenerCollector();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("listener sample retention", () => {
  beforeEach(() => retention.resetListenerSampleRetentionClock());

  it("deletes samples older than 25 months, at most once an hour", async () => {
    const now = new Date("2026-12-07T10:00:00.000Z");
    await retention.evaluateListenerSampleRetention(now);
    expect(LISTENER_SAMPLE_RETENTION_MONTHS).toBe(25);
    expect(db.deleteMany).toEqual([{ where: { at: { lt: new Date("2024-11-07T10:00:00.000Z") } } }]);

    await retention.evaluateListenerSampleRetention(new Date(now.getTime() + 30 * 60_000));
    expect(db.deleteMany).toHaveLength(1);
    await retention.evaluateListenerSampleRetention(new Date(now.getTime() + 60 * 60_000));
    expect(db.deleteMany).toHaveLength(2);
  });
});
