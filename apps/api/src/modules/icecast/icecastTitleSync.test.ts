/**
 * Track titles to Icecast (v0.6.0): when a push happens (now-playing change, a connected mount with a missing or
 * different title), when it does not (HLS mode, not configured, matching title, cooldown), and that failures never
 * escape or loop.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IcecastQuality } from "@spectado/shared-types";
import type { IcecastPoll } from "./icecastClient.js";
import type { MetadataPushResult } from "./icecastMetadata.js";

vi.mock("../../config/env.js", () => ({ config: { icecast: { url: "http://icecast:8000", adminUser: "admin", adminPassword: "x" } } }));
vi.mock("../../logger.js", () => ({ logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("../nowPlaying/nowPlayingCache.js", () => ({ getNowPlaying: vi.fn() }));
vi.mock("../settings/activeOutputs.js", () => ({ getActiveOutputs: vi.fn() }));
vi.mock("../settings/stationSettings.js", () => ({ ensureStationSettings: vi.fn() }));
vi.mock("./icecastPoller.js", () => ({ onIcecastPoll: vi.fn() }));

const { IcecastTitleSync, MIN_PUSH_GAP_MS, WANTED_TEXT_MAX_AGE_MS } = await import("./icecastTitleSync.js");

type NP = { type: "track" | "jingle" | "external_relay" | "filler" | "silence"; title: string | null; artist: string | null };
const song: NP = { type: "track", title: "Kůň", artist: "Kerová" };
const SONG_TEXT = "Kerová - Kůň";

let icecastOn: boolean;
let configured: boolean;
let cached: NP | null;
let cacheReads: number;
let stationName: () => Promise<string>;
let pushImpl: (q: IcecastQuality, s: string) => Promise<MetadataPushResult>;
let pushes: Array<[IcecastQuality, string]>;
let now: number;
let warn: ReturnType<typeof vi.fn<(obj: object, msg: string) => void>>;
let sync: InstanceType<typeof IcecastTitleSync>;

beforeEach(() => {
  icecastOn = true;
  configured = true;
  cached = song;
  cacheReads = 0;
  stationName = async () => "Spectado Radio";
  pushes = [];
  pushImpl = async (q, s) => {
    pushes.push([q, s]);
    return { ok: true };
  };
  now = 1_000_000;
  warn = vi.fn<(obj: object, msg: string) => void>();
  sync = new IcecastTitleSync({
    push: (q, s) => pushImpl(q, s),
    icecastRunning: async () => icecastOn,
    nowPlaying: async () => {
      cacheReads++;
      return cached;
    },
    stationName: () => stationName(),
    configured: () => configured,
    now: () => now,
    log: { warn, debug: vi.fn() },
  });
});

const mount = (connected: boolean, title: string | null) => ({ connected, listeners: 0, listenerPeak: 0, title });
const poll = (low: ReturnType<typeof mount>, high: ReturnType<typeof mount>): IcecastPoll => ({
  state: "ok",
  stats: { low, high, serverStart: null },
});

describe("now-playing change", () => {
  it("pushes 'Artist - Title' to both mounts with the Icecast output running", async () => {
    await sync.onNowPlaying(song);
    expect(pushes.sort()).toEqual([
      ["high", SONG_TEXT],
      ["low", SONG_TEXT],
    ]);
  });

  it("uses the station name for silence and jingles", async () => {
    await sync.onNowPlaying({ type: "silence", title: null, artist: null });
    await sync.onNowPlaying({ type: "jingle", title: "jingle-03", artist: null });
    expect(pushes.map(([, s]) => s)).toEqual(["Spectado Radio", "Spectado Radio"]); // once per mount; the second is unchanged
  });

  it("makes no call with the Icecast output off", async () => {
    icecastOn = false;
    await sync.onNowPlaying(song);
    expect(pushes).toHaveLength(0);
  });

  it("makes no call when the Icecast admin password is not configured", async () => {
    configured = false;
    await sync.onNowPlaying(song);
    expect(pushes).toHaveLength(0);
  });

  it("skips an unchanged title (the same item republished) but pushes the next one at once", async () => {
    await sync.onNowPlaying(song);
    await sync.onNowPlaying(song);
    expect(pushes).toHaveLength(2);
    await sync.onNowPlaying({ type: "track", title: "Next", artist: null });
    expect(pushes).toHaveLength(4); // no minimum gap for a track change
  });

  it("pushes the same text again after the Icecast output was off in between (the mounts were rebuilt)", async () => {
    await sync.onNowPlaying(song);
    icecastOn = false;
    await sync.onNowPlaying(song);
    icecastOn = true;
    await sync.onNowPlaying(song);
    expect(pushes).toHaveLength(4);
  });

  it("does not warn when the mount simply has no source (reconnecting, or the encoder just left Icecast mode)", async () => {
    pushImpl = async () => ({ ok: false, error: "the mount has no source connected (HTTP 404)", noSource: true });
    await sync.onNowPlaying(song);
    expect(warn).not.toHaveBeenCalled();
  });

  it("never throws: a failing push, a station-name error or a mode error is swallowed", async () => {
    pushImpl = async () => ({ ok: false, error: "fetch failed (ECONNREFUSED)" });
    await expect(sync.onNowPlaying(song)).resolves.toBeUndefined();
    stationName = async () => Promise.reject(new Error("db down"));
    await expect(sync.onNowPlaying(song)).resolves.toBeUndefined();
    pushImpl = async () => Promise.reject(new Error("boom"));
    stationName = async () => "x";
    await expect(sync.onNowPlaying({ ...song, title: "New" })).resolves.toBeUndefined();
  });
});

describe("re-push from the stats poll", () => {
  it("pushes to a connected mount that has no title (a source reconnect cleared it)", async () => {
    await sync.onPoll(poll(mount(true, null), mount(true, null)));
    expect(pushes.sort()).toEqual([
      ["high", SONG_TEXT],
      ["low", SONG_TEXT],
    ]);
  });

  it("falls back to the station name when no now-playing is cached", async () => {
    cached = null;
    await sync.onPoll(poll(mount(true, null), mount(false, null)));
    expect(pushes).toEqual([["low", "Spectado Radio"]]);
  });

  it("pushes only to the mount whose title is missing or different, never to a mount without a source", async () => {
    await sync.onPoll(poll(mount(true, SONG_TEXT), mount(true, "Old title")));
    expect(pushes).toEqual([["high", SONG_TEXT]]);
    pushes = [];
    now += MIN_PUSH_GAP_MS;
    await sync.onPoll(poll(mount(false, null), mount(true, SONG_TEXT)));
    expect(pushes).toHaveLength(0);
  });

  it("does not push when both mounts already carry the wanted title", async () => {
    await sync.onPoll(poll(mount(true, SONG_TEXT), mount(true, SONG_TEXT)));
    expect(pushes).toHaveLength(0);
  });

  it("costs no read at all while the mounts carry the text of the last now-playing status", async () => {
    await sync.onNowPlaying(song);
    pushes = [];
    for (let i = 0; i < 3; i++) {
      now += 10_000;
      await sync.onPoll(poll(mount(true, SONG_TEXT), mount(true, SONG_TEXT)));
    }
    expect(cacheReads).toBe(0);
    expect(pushes).toHaveLength(0);
  });

  it("works the wanted text out again once it is old, so a renamed station reaches the mounts during silence", async () => {
    await sync.onNowPlaying({ type: "silence", title: null, artist: null });
    cached = { type: "silence", title: null, artist: null };
    pushes = [];
    stationName = async () => "Renamed Radio";
    now += 10_000;
    await sync.onPoll(poll(mount(true, "Spectado Radio"), mount(true, "Spectado Radio")));
    expect(pushes).toHaveLength(0); // still trusted
    now += WANTED_TEXT_MAX_AGE_MS;
    await sync.onPoll(poll(mount(true, "Spectado Radio"), mount(true, "Spectado Radio")));
    expect(pushes.sort()).toEqual([
      ["high", "Renamed Radio"],
      ["low", "Renamed Radio"],
    ]);
  });

  it("corrects a mount left on the previous item when the newer status could not be handled", async () => {
    await sync.onNowPlaying(song); // accepted by both mounts
    const next: NP = { type: "track", title: "Next", artist: null };
    cached = next;
    stationName = async () => Promise.reject(new Error("db down"));
    await sync.onNowPlaying(next); // nothing pushed: the mounts still say SONG_TEXT
    expect(pushes).toHaveLength(2);
    stationName = async () => "Spectado Radio";
    now += 10_000;
    await sync.onPoll(poll(mount(true, SONG_TEXT), mount(true, SONG_TEXT)));
    expect(pushes.slice(2).sort()).toEqual([
      ["high", "Next"],
      ["low", "Next"],
    ]);
  });

  it("does nothing after a failed or absent poll", async () => {
    await sync.onPoll({ state: "unreachable", error: "down" });
    await sync.onPoll({ state: "not-configured" });
    expect(pushes).toHaveLength(0);
  });

  it("makes no call with the Icecast output off or without the admin password", async () => {
    icecastOn = false;
    await sync.onPoll(poll(mount(true, null), mount(true, null)));
    icecastOn = true;
    configured = false;
    await sync.onPoll(poll(mount(true, null), mount(true, null)));
    expect(pushes).toHaveLength(0);
  });

  it("does not repeat a push inside the minimum gap, then retries at the next poll", async () => {
    const stale = poll(mount(true, null), mount(true, null));
    pushImpl = async (q, s) => {
      pushes.push([q, s]);
      return { ok: false, error: "Icecast answered HTTP 500" };
    };
    await sync.onPoll(stale);
    expect(pushes).toHaveLength(2);
    await sync.onPoll(stale); // an on-demand poll a moment later
    expect(pushes).toHaveLength(2);
    now += MIN_PUSH_GAP_MS;
    await sync.onPoll(stale); // the next scheduled poll
    expect(pushes).toHaveLength(4);
  });

  it("logs a repeating failure once, not on every poll, and never with the password or title", async () => {
    pushImpl = async () => ({ ok: false, error: "Icecast rejected the admin password (HTTP 401)" });
    const stale = poll(mount(true, null), mount(true, null));
    for (let i = 0; i < 5; i++) {
      await sync.onPoll(stale);
      now += 10_000;
    }
    expect(warn).toHaveBeenCalledTimes(2); // one per mount
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SONG_TEXT);
  });

  it("never throws, even when now-playing or the station name cannot be read", async () => {
    stationName = async () => Promise.reject(new Error("db down"));
    await expect(sync.onPoll(poll(mount(true, null), mount(true, null)))).resolves.toBeUndefined();
    expect(pushes).toHaveLength(0);
  });

  it("never runs two calls for one mount at once: a track change during a call goes out right after it", async () => {
    const releases: Array<(r: MetadataPushResult) => void> = [];
    pushImpl = (q, s) => {
      pushes.push([q, s]);
      return new Promise((resolve) => releases.push(resolve));
    };
    const first = sync.onNowPlaying(song);
    await vi.waitFor(() => expect(pushes).toHaveLength(2));
    const second = sync.onNowPlaying({ ...song, title: "Newer" });
    await new Promise((r) => setTimeout(r, 5));
    expect(pushes).toHaveLength(2); // the first calls are still running
    releases.splice(0).forEach((release) => release({ ok: true }));
    await vi.waitFor(() => expect(pushes).toHaveLength(4));
    expect(pushes.slice(2).sort()).toEqual([
      ["high", "Kerová - Newer"],
      ["low", "Kerová - Newer"],
    ]);
    releases.splice(0).forEach((release) => release({ ok: true }));
    await Promise.all([first, second]);
    // The mounts now carry the newer text and the poll agrees: nothing more is sent.
    await sync.onPoll(poll(mount(true, "Kerová - Newer"), mount(true, "Kerová - Newer")));
    expect(pushes).toHaveLength(4);
  });

  it("does not repeat the same text that arrived again during a call", async () => {
    const releases: Array<(r: MetadataPushResult) => void> = [];
    pushImpl = (q, s) => {
      pushes.push([q, s]);
      return new Promise((resolve) => releases.push(resolve));
    };
    const first = sync.onNowPlaying(song);
    await vi.waitFor(() => expect(pushes).toHaveLength(2));
    const second = sync.onNowPlaying(song); // the republish after a playback-mode change
    await new Promise((r) => setTimeout(r, 5));
    releases.splice(0).forEach((release) => release({ ok: true }));
    await Promise.all([first, second]);
    expect(pushes).toHaveLength(2);
  });
});

describe("statuses overtaking each other", () => {
  it("sends only the newest status when an older one finishes its reads later", async () => {
    // The station-name read of the first status is slow; the second status arrives and completes meanwhile.
    let releaseFirst!: (name: string) => void;
    let calls = 0;
    stationName = () => (++calls === 1 ? new Promise<string>((resolve) => (releaseFirst = resolve)) : Promise.resolve("Spectado Radio"));
    const older = sync.onNowPlaying({ type: "track", title: "Older", artist: null });
    await vi.waitFor(() => expect(calls).toBe(1));
    await sync.onNowPlaying({ type: "track", title: "Newer", artist: null });
    releaseFirst("Spectado Radio");
    await older;
    expect(pushes.sort()).toEqual([
      ["high", "Newer"],
      ["low", "Newer"],
    ]);
  });

  it("drops a poll's text when a now-playing status arrived while the poll was reading", async () => {
    let releaseRead!: (name: string) => void;
    let calls = 0;
    stationName = () => (++calls === 1 ? new Promise<string>((resolve) => (releaseRead = resolve)) : Promise.resolve("Spectado Radio"));
    const polling = sync.onPoll(poll(mount(true, null), mount(true, null))); // reads the cached `song`
    await vi.waitFor(() => expect(calls).toBe(1));
    await sync.onNowPlaying({ type: "track", title: "Newer", artist: null });
    releaseRead("Spectado Radio");
    await polling;
    expect(pushes.map(([, s]) => s)).toEqual(["Newer", "Newer"]); // never the older SONG_TEXT
  });
});
