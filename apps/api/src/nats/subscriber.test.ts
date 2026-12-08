import { beforeEach, describe, expect, it, vi } from "vitest";
import { NATS_SUBJECTS } from "@spectado/shared-types";

const setMonitorState = vi.fn();
const warn = vi.fn();
let handler: ((subject: string, data: unknown) => Promise<void>) | null = null;

vi.mock("@spectado/database", () => ({ prisma: {} }));
vi.mock("../logger.js", () => ({ logger: { info: vi.fn(), warn: (...a: unknown[]) => warn(...a), error: vi.fn(), debug: vi.fn() } }));
vi.mock("./client.js", () => ({
  subscribeRaw: (_subject: string, h: (subject: string, data: unknown) => Promise<void>) => {
    handler = h;
  },
}));
const setNowPlaying = vi.fn();
const notifyIcecastNowPlaying = vi.fn();
vi.mock("../modules/nowPlaying/nowPlayingCache.js", () => ({ setNowPlaying: (...a: unknown[]) => setNowPlaying(...a) }));
vi.mock("../modules/icecast/icecastTitleSync.js", () => ({
  notifyIcecastNowPlaying: (...a: unknown[]) => notifyIcecastNowPlaying(...a),
}));
vi.mock("../modules/status/heartbeatCache.js", () => ({ setLatestHeartbeat: vi.fn() }));
vi.mock("../modules/status/monitorCache.js", () => ({ setMonitorState: (...a: unknown[]) => setMonitorState(...a) }));
vi.mock("../modules/liveMic/liveMicSessionState.js", () => ({ applyCommandAck: vi.fn(), applyLiveSnapshot: vi.fn() }));
vi.mock("../modules/liveMic/musicVolumeSync.js", () => ({ reconcileEncoderMusicVolume: vi.fn() }));

const { startEncoderStatusSubscriber } = await import("./subscriber.js");
startEncoderStatusSubscriber();

const monitor = {
  ts: "2026-12-06T10:00:05.000Z",
  seq: 3,
  primary: { kind: "relay", relayId: "r1", name: "Relay", startedAt: "2026-12-06T10:00:00.000Z" },
  jingle: null,
  mic: { active: true, ducked: true, musicVolume: 0.3 },
};

beforeEach(() => {
  setMonitorState.mockReset().mockResolvedValue(undefined);
  setNowPlaying.mockReset().mockResolvedValue(undefined);
  notifyIcecastNowPlaying.mockReset();
  warn.mockReset();
});

describe("encoder status subscriber: monitor", () => {
  it("caches a valid monitor message", async () => {
    await handler!(NATS_SUBJECTS.encoderStatus.monitor, monitor);
    expect(setMonitorState).toHaveBeenCalledWith(monitor);
  });

  it("drops an invalid one with a warning", async () => {
    await handler!(NATS_SUBJECTS.encoderStatus.monitor, { ...monitor, primary: { kind: "track" } });
    expect(setMonitorState).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("encoder status subscriber: nowPlaying", () => {
  const nowPlaying = {
    ts: "2026-12-06T10:00:05.000Z",
    trackId: "t1",
    isLive: true,
    type: "track",
    title: "Kůň",
    artist: "Kerová",
    album: null,
    coverArtUrl: null,
    startedAt: "2026-12-06T10:00:05.000Z",
    durationMs: 180000,
    mode: "LIVE",
  };

  it("caches a valid status, then hands it to the Icecast title sync", async () => {
    await handler!(NATS_SUBJECTS.encoderStatus.nowPlaying, nowPlaying);
    expect(setNowPlaying).toHaveBeenCalledWith(expect.objectContaining({ title: "Kůň" }));
    expect(notifyIcecastNowPlaying).toHaveBeenCalledWith(expect.objectContaining({ title: "Kůň", artist: "Kerová" }));
  });

  it("does not notify for an invalid status", async () => {
    await handler!(NATS_SUBJECTS.encoderStatus.nowPlaying, { ...nowPlaying, type: "bogus" });
    expect(setNowPlaying).not.toHaveBeenCalled();
    expect(notifyIcecastNowPlaying).not.toHaveBeenCalled();
  });
});
