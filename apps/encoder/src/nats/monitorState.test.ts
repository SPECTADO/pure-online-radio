import { describe, expect, it } from "vitest";
import {
  MonitorStateSchema,
  type JinglePlayCommand,
  type LiveStateSnapshot,
  type MonitorMic,
  type MonitorState,
  type TrackDirectiveDTO,
} from "@spectado/shared-types";
import { MonitorStateTracker, monitorMicFromLiveState } from "./monitorState.js";
import { silentLogger } from "../__tests__/helpers.js";

function directive(mediaId: string, overrides: Partial<TrackDirectiveDTO> = {}): TrackDirectiveDTO {
  return {
    type: "track",
    requestId: `req-${mediaId}`,
    mediaKind: "SONG",
    mediaId,
    title: `Title ${mediaId}`,
    artist: null,
    coverArtUrl: null,
    durationMs: 180_000,
    url: "http://garage:3900/bucket/file.mp3",
    urlExpiresAt: new Date(0).toISOString(),
    mixInPointMs: 1_500,
    mixInDurationMs: 4_000,
    mixOutPointMs: 175_000,
    mixOutDurationMs: 5_000,
    ...overrides,
  };
}

function setup(mic: MonitorMic = { active: false, ducked: false, musicVolume: 0.3 }) {
  const published: MonitorState[] = [];
  let nowMs = Date.parse("2026-12-06T10:00:00.000Z");
  const tracker = new MonitorStateTracker({
    // Every published state must satisfy the wire schema.
    publish: (state) => published.push(MonitorStateSchema.parse(state)),
    readMic: () => mic,
    logger: silentLogger(),
    now: () => new Date(nowMs),
  });
  const at = (offsetMs: number) => new Date(Date.parse("2026-12-06T10:00:00.000Z") + offsetMs);
  return {
    tracker,
    published,
    last: () => published.at(-1)!,
    advance: (ms: number) => {
      nowMs += ms;
    },
    at,
    mic,
  };
}

describe("MonitorStateTracker", () => {
  it("reports a plain mount as a hard cut with the ffmpeg start offset", () => {
    const { tracker, last, at } = setup();
    tracker.setTrack(directive("a", { mediaKind: "AD", mixInPointMs: null }), at(0), {
      startOffsetMs: 0,
      fadeInMs: 0,
      outgoing: null,
    });
    expect(last().primary).toEqual({
      kind: "track",
      track: {
        mediaKind: "AD",
        mediaId: "a",
        title: "Title a",
        startedAt: at(0).toISOString(),
        startOffsetMs: 0,
        fileDurationMs: 180_000,
        fadeInMs: 0,
      },
      outgoing: null,
    });
    expect(last().jingle).toBeNull();
  });

  it("models a crossfade and its completion", () => {
    const { tracker, last, at } = setup();
    tracker.setTrack(directive("a"), at(0), { startOffsetMs: 1_500, fadeInMs: 0, outgoing: null });
    const a = tracker.currentTrack!;

    tracker.setTrack(directive("b"), at(173_500), {
      startOffsetMs: 1_500,
      fadeInMs: 4_000,
      outgoing: { track: a, fadeStartedAt: at(173_500).toISOString(), fadeOutMs: 5_000 },
    });
    const fading = last().primary;
    expect(fading.kind).toBe("track");
    if (fading.kind !== "track") throw new Error("unreachable");
    expect(fading.track.mediaId).toBe("b");
    expect(fading.track.fadeInMs).toBe(4_000);
    expect(fading.outgoing).toEqual({ track: a, fadeStartedAt: at(173_500).toISOString(), fadeOutMs: 5_000 });

    tracker.clearOutgoing();
    expect(last().primary).toMatchObject({ kind: "track", track: { mediaId: "b" }, outgoing: null });
  });

  it("clearOutgoing without a crossfade publishes nothing", () => {
    const { tracker, published, at } = setup();
    tracker.clearOutgoing(); // silence
    tracker.setTrack(directive("a"), at(0), { startOffsetMs: 0, fadeInMs: 0, outgoing: null });
    const count = published.length;
    tracker.clearOutgoing();
    expect(published).toHaveLength(count);
  });

  it("relay and silence replace the primary; the jingle overlay is independent", () => {
    const { tracker, last, at } = setup();
    tracker.setTrack(directive("a"), at(0), { startOffsetMs: 0, fadeInMs: 0, outgoing: null });
    const jingle: JinglePlayCommand = {
      commandId: "c1",
      jingleId: "j1",
      title: "Station ID",
      durationMs: 6_000,
      url: "http://garage:3900/bucket/j.mp3",
      duckDb: -14,
      fadeInMs: 300,
      fadeOutMs: 800,
    };
    tracker.setJingle(jingle, at(10_000));
    expect(last().jingle).toEqual({
      jingleId: "j1",
      title: "Station ID",
      startedAt: at(10_000).toISOString(),
      durationMs: 6_000,
      duckDb: -14,
      fadeInMs: 300,
      fadeOutMs: 800,
    });

    tracker.setRelay("r1", "Morning relay", at(12_000));
    expect(last().primary).toEqual({ kind: "relay", relayId: "r1", name: "Morning relay", startedAt: at(12_000).toISOString() });
    expect(last().jingle?.jingleId).toBe("j1");
    expect(tracker.currentTrack).toBeNull();

    tracker.setJingle(null);
    expect(last().jingle).toBeNull();
    tracker.setSilence();
    expect(last().primary).toEqual({ kind: "silence" });
  });

  it("seq is monotonic across changes and republishes, ts follows the clock", () => {
    const { tracker, published, advance, at } = setup();
    tracker.setSilence();
    advance(5_000);
    tracker.republish();
    tracker.setTrack(directive("a"), at(5_000), { startOffsetMs: 0, fadeInMs: 0, outgoing: null });
    advance(5_000);
    tracker.republish();
    expect(published.map((s) => s.seq)).toEqual([0, 1, 2, 3]);
    expect(published[1]!.ts).toBe(at(5_000).toISOString());
    expect(published[3]!.ts).toBe(at(10_000).toISOString());
    // A republish carries the unchanged state.
    expect(published[3]!.primary).toEqual(published[2]!.primary);
  });

  it("reads the mic at publish time", () => {
    const { tracker, last, mic } = setup();
    tracker.republish();
    expect(last().mic).toEqual({ active: false, ducked: false, musicVolume: 0.3 });
    mic.active = true;
    mic.ducked = true;
    mic.musicVolume = 0.5;
    tracker.republish();
    expect(last().mic).toEqual({ active: true, ducked: true, musicVolume: 0.5 });
  });

  it("never throws into the caller when publishing or reading the mic fails", () => {
    const tracker = new MonitorStateTracker({
      publish: () => {
        throw new Error("nats down");
      },
      readMic: () => {
        throw new Error("mic in flux");
      },
      logger: silentLogger(),
    });
    expect(() => tracker.setSilence()).not.toThrow();
    expect(() => tracker.republish()).not.toThrow();
  });
});

describe("monitorMicFromLiveState", () => {
  const session = (state: "connecting" | "live" | "reconnecting" | "ending"): LiveStateSnapshot["sessions"][number] => ({
    sessionId: "s1",
    userId: "u1",
    userName: "Alice",
    startedAt: new Date(0).toISOString(),
    expiresAt: new Date(60_000).toISOString(),
    state,
  });

  it("is active only while the session is live", () => {
    expect(monitorMicFromLiveState({ sessions: [], musicVolume: 0.3 }, false)).toEqual({ active: false, ducked: false, musicVolume: 0.3 });
    expect(monitorMicFromLiveState({ sessions: [session("connecting")], musicVolume: 0.3 }, false).active).toBe(false);
    expect(monitorMicFromLiveState({ sessions: [session("live")], musicVolume: 0.4 }, true)).toEqual({ active: true, ducked: true, musicVolume: 0.4 });
    expect(monitorMicFromLiveState({ sessions: [session("reconnecting")], musicVolume: 0.3 }, true).active).toBe(false);
    expect(monitorMicFromLiveState({ sessions: [session("ending")], musicVolume: 0.3 }, true).active).toBe(false);
  });

  it("takes `ducked` from the mixer, not from the session state", () => {
    // Live but nothing decoded yet: the mixer has not ducked.
    expect(monitorMicFromLiveState({ sessions: [session("live")], musicVolume: 0.3 }, false).ducked).toBe(false);
    // Ending / reconnecting: the buffered tail still plays (or the duck is holding), so the music is still down.
    expect(monitorMicFromLiveState({ sessions: [session("ending")], musicVolume: 0.3 }, true)).toEqual({ active: false, ducked: true, musicVolume: 0.3 });
    expect(monitorMicFromLiveState({ sessions: [session("reconnecting")], musicVolume: 0.3 }, true).ducked).toBe(true);
    // The session is gone but the duck flag is the mixer's: it is reported as it is.
    expect(monitorMicFromLiveState({ sessions: [], musicVolume: 0.3 }, true).ducked).toBe(true);
  });
});
