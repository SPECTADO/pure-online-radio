import { describe, expect, it } from "vitest";
import { MIC_DUCK, type MonitorTrack } from "@spectado/shared-types";
import {
  ENCODER_START_LAG_MS,
  RealtimeNotices,
  deckCheckAction,
  micDuckRamp,
  MIC_DUCK_FLOOR,
  MONITOR_STALE_MS,
  RESYNC,
  expectedPositionMs,
  fadeInCurve,
  fadeOutCurve,
  isNewerState,
  isPastEnd,
  isStale,
  jingleDuckEnvelope,
  jingleEnvelope,
  micDuckTarget,
  msUntilFileStarts,
  resyncAction,
  trackKey,
} from "./mixModel";
import { mediaAudioPath } from "./mediaUrls";

const T0 = Date.parse("2026-12-06T12:00:00.000Z");

function track(overrides: Partial<MonitorTrack> = {}): MonitorTrack {
  return {
    mediaKind: "SONG",
    mediaId: "song-1",
    title: "Song",
    startedAt: new Date(T0).toISOString(),
    startOffsetMs: 3_000,
    fileDurationMs: 200_000,
    fadeInMs: 5_000,
    ...overrides,
  };
}

describe("expectedPositionMs", () => {
  it("is the mount offset plus the time since the mount, minus the ffmpeg start lag", () => {
    expect(expectedPositionMs(track(), T0 + 10_000)).toBe(3_000 + 10_000 - ENCODER_START_LAG_MS);
  });

  it("never goes before the mount offset", () => {
    expect(expectedPositionMs(track(), T0)).toBe(3_000);
    expect(expectedPositionMs(track(), T0 - 5_000)).toBe(3_000);
  });

  it("flags the end of the file", () => {
    const t = track({ startOffsetMs: 0, fileDurationMs: 10_000 });
    expect(isPastEnd(t, T0 + 10_000)).toBe(false);
    expect(isPastEnd(t, T0 + 10_000 + ENCODER_START_LAG_MS)).toBe(true);
  });

  it("never flags the end of a track whose duration is only an estimate (podcast without itunes:duration)", () => {
    const t = track({ mediaKind: "PODCAST", startOffsetMs: 0, fileDurationMs: 10_000, durationEstimated: true });
    expect(isPastEnd(t, T0 + 10 * 60_000)).toBe(false);
  });

  it("never flags the end of any podcast, even with a known itunes:duration (dynamic ads make it longer)", () => {
    const t = track({ mediaKind: "PODCAST", startOffsetMs: 0, fileDurationMs: 10_000 });
    expect(isPastEnd(t, T0 + 10 * 60_000)).toBe(false);
  });
});

describe("msUntilFileStarts", () => {
  it("is the rest of the encoder's start lag for a mount seen just now (the deck must wait, not run ahead)", () => {
    expect(msUntilFileStarts(track(), T0)).toBe(ENCODER_START_LAG_MS);
    expect(msUntilFileStarts(track(), T0 + 30)).toBe(ENCODER_START_LAG_MS - 30);
  });

  it("is 0 once the file has started, so a deck loaded mid-track plays at once", () => {
    expect(msUntilFileStarts(track(), T0 + ENCODER_START_LAG_MS)).toBe(0);
    expect(msUntilFileStarts(track(), T0 + 60_000)).toBe(0);
  });

  it("starts the deck exactly where expectedPositionMs begins to move", () => {
    const t = track();
    const start = T0 + msUntilFileStarts(t, T0);
    expect(expectedPositionMs(t, start)).toBe(t.startOffsetMs);
    expect(expectedPositionMs(t, start + 1_000)).toBe(t.startOffsetMs + 1_000);
  });
});

describe("trackKey", () => {
  it("separates two mounts of the same file", () => {
    const a = track();
    const b = track({ startedAt: new Date(T0 + 1).toISOString() });
    expect(trackKey(a)).not.toBe(trackKey(b));
    expect(trackKey(a)).toBe(trackKey({ ...a }));
  });
});

describe("fade curves", () => {
  it("fade-in runs from the elapsed point of the sin curve to 1", () => {
    const curve = fadeInCurve(0, 1_000, 5)!;
    expect(curve).toHaveLength(5);
    expect(curve[0]).toBeCloseTo(0, 6);
    expect(curve[2]).toBeCloseTo(Math.sin(Math.PI / 4), 6);
    expect(curve[4]).toBeCloseTo(1, 6);
    const tail = fadeInCurve(500, 1_000, 3)!;
    expect(tail[0]).toBeCloseTo(Math.sin(Math.PI / 4), 6);
    expect(tail[2]).toBeCloseTo(1, 6);
  });

  it("fade-in is null for a hard cut or a finished fade", () => {
    expect(fadeInCurve(0, 0)).toBeNull();
    expect(fadeInCurve(1_000, 1_000)).toBeNull();
  });

  it("fade-out runs the cos curve to 0, scaled by the starting gain", () => {
    const curve = fadeOutCurve(0, 1_000, 3)!;
    expect(curve[0]).toBeCloseTo(1, 6);
    expect(curve[1]).toBeCloseTo(Math.cos(Math.PI / 4), 6);
    expect(curve[2]).toBeCloseTo(0, 6);
    const scaled = fadeOutCurve(0, 1_000, 3, 0.5)!;
    expect(scaled[0]).toBeCloseTo(0.5, 6);
    expect(fadeOutCurve(2_000, 1_000)).toBeNull();
  });

  it("crossfade keeps constant power at the midpoint", () => {
    const fin = fadeInCurve(0, 1_000, 3)!;
    const fout = fadeOutCurve(0, 1_000, 3)!;
    expect(fin[1]! ** 2 + fout[1]! ** 2).toBeCloseTo(1, 6);
  });
});

describe("jingle envelope", () => {
  it("lists the corners from the start", () => {
    expect(jingleEnvelope(0, 10_000, 300, 800)).toEqual([
      { atMs: 0, gain: 0 },
      { atMs: 300, gain: 1 },
      { atMs: 9_200, gain: 1 },
      { atMs: 10_000, gain: 0 },
    ]);
  });

  it("starts mid-envelope with the interpolated gain", () => {
    const points = jingleEnvelope(150, 10_000, 300, 800);
    expect(points[0]).toEqual({ atMs: 0, gain: 0.5 });
    expect(points[1]).toEqual({ atMs: 150, gain: 1 });
    const fadingOut = jingleEnvelope(9_600, 10_000, 300, 800);
    expect(fadingOut[0]!.gain).toBeCloseTo(0.5, 6);
    expect(fadingOut).toHaveLength(2);
  });

  it("ducks the music to duckDb at full jingle gain (about 0.2 at -14 dB)", () => {
    const duck = jingleDuckEnvelope(jingleEnvelope(0, 10_000, 300, 800), -14);
    expect(duck[0]!.gain).toBeCloseTo(1, 6);
    expect(duck[1]!.gain).toBeCloseTo(10 ** (-14 / 20), 6);
    expect(duck[3]!.gain).toBeCloseTo(1, 6);
  });
});

describe("micDuckTarget", () => {
  it("is the music volume, floored at -60 dB", () => {
    expect(micDuckTarget(0.3)).toBe(0.3);
    expect(micDuckTarget(0)).toBe(MIC_DUCK_FLOOR);
    expect(MIC_DUCK_FLOOR).toBeCloseTo(0.001, 6);
    expect(micDuckTarget(2)).toBe(1);
  });
});

describe("resyncAction", () => {
  const base = { currentRate: 1, msSinceLastSeek: Infinity, trigger: "tick" as const };

  it("does nothing inside the tolerance", () => {
    expect(resyncAction({ ...base, driftMs: 100 })).toEqual({ kind: "none" });
    expect(resyncAction({ ...base, driftMs: -RESYNC.toleranceMs })).toEqual({ kind: "none" });
  });

  it("nudges the rate between the tolerance and the seek threshold", () => {
    expect(resyncAction({ ...base, driftMs: 400 })).toEqual({ kind: "rate", rate: RESYNC.slowRate });
    expect(resyncAction({ ...base, driftMs: -400 })).toEqual({ kind: "rate", rate: RESYNC.fastRate });
  });

  it("keeps nudging until settled, then resets the rate", () => {
    expect(resyncAction({ ...base, currentRate: 0.97, driftMs: 100 })).toEqual({ kind: "rate", rate: 0.97 });
    expect(resyncAction({ ...base, currentRate: 0.97, driftMs: 30 })).toEqual({ kind: "rate", rate: 1 });
  });

  it("seeks above one second, at most once per interval", () => {
    expect(resyncAction({ ...base, driftMs: 1_500 })).toEqual({ kind: "seek" });
    expect(resyncAction({ ...base, driftMs: 1_500, msSinceLastSeek: 1_000 })).toEqual({ kind: "none" });
    expect(resyncAction({ ...base, driftMs: -1_500, msSinceLastSeek: 1_000, currentRate: 1.03 })).toEqual({
      kind: "rate",
      rate: 1,
    });
  });

  it("first playing seeks once if out of tolerance, regardless of the rate limit", () => {
    expect(resyncAction({ ...base, trigger: "firstPlaying", driftMs: 200, msSinceLastSeek: 0 })).toEqual({
      kind: "seek",
    });
    expect(resyncAction({ ...base, trigger: "firstPlaying", driftMs: 100 })).toEqual({ kind: "none" });
  });

  it("seeks after a stall or a hidden tab when out of tolerance, rate-limited", () => {
    expect(resyncAction({ ...base, trigger: "recovered", driftMs: 300 })).toEqual({ kind: "seek" });
    expect(resyncAction({ ...base, trigger: "recovered", driftMs: 300, msSinceLastSeek: 10 })).toEqual({
      kind: "none",
    });
    expect(resyncAction({ ...base, trigger: "recovered", driftMs: 50 })).toEqual({ kind: "none" });
  });
});

describe("deckCheckAction", () => {
  const playing = { pastEnd: false, ended: false, paused: false, firstPlayingPending: false };

  it("never restarts a file that played to its end before the encoder clock reached the end", () => {
    // The element ended (paused = true, ended = true) up to seek lead + tolerance early: play() would seek to 0:00.
    expect(deckCheckAction({ ...playing, ended: true, paused: true })).toBe("finished");
    expect(deckCheckAction({ ...playing, ended: true, paused: true, firstPlayingPending: true })).toBe("finished");
  });

  it("drops a deck once the encoder is past the end, resumes one paused for another reason, else only resyncs", () => {
    expect(deckCheckAction({ ...playing, pastEnd: true })).toBe("drop");
    expect(deckCheckAction({ ...playing, pastEnd: true, ended: true, paused: true })).toBe("drop");
    expect(deckCheckAction({ ...playing, paused: true })).toBe("play");
    // Still loading: play() is already pending.
    expect(deckCheckAction({ ...playing, paused: true, firstPlayingPending: true })).toBe("resync");
    expect(deckCheckAction(playing)).toBe("resync");
  });
});

describe("micDuckRamp", () => {
  it("sets the first state without a ramp", () => {
    expect(micDuckRamp(null, { ducked: false, musicVolume: 0.3 })).toEqual({ target: 1, rampMs: 0 });
    expect(micDuckRamp(null, { ducked: true, musicVolume: 0.3 })).toEqual({ target: 0.3, rampMs: 0 });
  });

  it("attacks when the encoder's duck engages and releases at once when it lets go (no hold of its own)", () => {
    expect(micDuckRamp({ ducked: false, musicVolume: 0.3 }, { ducked: true, musicVolume: 0.3 })).toEqual({
      target: 0.3,
      rampMs: MIC_DUCK.attackMs,
    });
    expect(micDuckRamp({ ducked: true, musicVolume: 0.3 }, { ducked: false, musicVolume: 0.3 })).toEqual({
      target: 1,
      rampMs: MIC_DUCK.releaseMs,
    });
  });

  it("does nothing for a republish, or for a volume change while not ducked", () => {
    expect(micDuckRamp({ ducked: true, musicVolume: 0.3 }, { ducked: true, musicVolume: 0.3 })).toBeNull();
    expect(micDuckRamp({ ducked: false, musicVolume: 0.3 }, { ducked: false, musicVolume: 0.8 })).toBeNull();
  });

  it("moves to a new depth when the music volume changes while ducked", () => {
    expect(micDuckRamp({ ducked: true, musicVolume: 0.3 }, { ducked: true, musicVolume: 0.6 })).toEqual({
      target: 0.6,
      rampMs: MIC_DUCK.releaseMs,
    });
    expect(micDuckRamp({ ducked: true, musicVolume: 0.3 }, { ducked: true, musicVolume: 0 })).toEqual({
      target: MIC_DUCK_FLOOR,
      rampMs: MIC_DUCK.attackMs,
    });
  });
});

describe("RealtimeNotices", () => {
  it("clears a deck's load failure when that deck moves on, without touching the others", () => {
    const notices = new RealtimeNotices();
    expect(notices.current).toBeNull();
    expect(notices.set("deck:A", "Couldn't load Bad")).toBe(true);
    expect(notices.current).toBe("Couldn't load Bad");
    // Deck B loading and playing the next track does not clear A's notice; A being unloaded does.
    expect(notices.clear("deck:B")).toBe(false);
    expect(notices.current).toBe("Couldn't load Bad");
    expect(notices.clear("deck:A")).toBe(true);
    expect(notices.current).toBeNull();
    expect(notices.clear("deck:A")).toBe(false);
  });

  it("shows the most recently raised notice and falls back to an older one that still holds", () => {
    const notices = new RealtimeNotices();
    notices.set("relay", "relay failed");
    expect(notices.set("blocked", "blocked")).toBe(true);
    expect(notices.current).toBe("blocked");
    expect(notices.set("blocked", "blocked")).toBe(false);
    expect(notices.clear("blocked")).toBe(true);
    expect(notices.current).toBe("relay failed");
    expect(notices.clear("relay")).toBe(true);
    expect(notices.current).toBeNull();
  });
});

describe("isNewerState", () => {
  const ts = (ms: number) => new Date(T0 + ms).toISOString();

  it("accepts the first state, a higher seq and the same seq (heartbeat republish)", () => {
    expect(isNewerState(null, { seq: 0, ts: ts(0) })).toBe(true);
    expect(isNewerState({ seq: 4, ts: ts(0) }, { seq: 5, ts: ts(10) })).toBe(true);
    expect(isNewerState({ seq: 4, ts: ts(0) }, { seq: 4, ts: ts(5_000) })).toBe(true);
  });

  it("drops a lower seq unless its ts is newer (encoder restart)", () => {
    expect(isNewerState({ seq: 9, ts: ts(1_000) }, { seq: 8, ts: ts(500) })).toBe(false);
    expect(isNewerState({ seq: 9, ts: ts(1_000) }, { seq: 0, ts: ts(60_000) })).toBe(true);
  });
});

describe("isStale", () => {
  it("is stale without any state or after the heartbeat staleness window", () => {
    expect(isStale(null, T0)).toBe(true);
    expect(isStale(T0, T0 + MONITOR_STALE_MS)).toBe(false);
    expect(isStale(T0, T0 + MONITOR_STALE_MS + 1)).toBe(true);
  });
});

describe("mediaAudioPath", () => {
  it("maps each media kind to its library audio route", () => {
    expect(mediaAudioPath("SONG", "a")).toBe("/library/songs/a/audio");
    expect(mediaAudioPath("JINGLE", "b")).toBe("/library/jingles/b/audio");
    expect(mediaAudioPath("AD", "c")).toBe("/library/ads/c/audio");
    expect(mediaAudioPath("VOICE_TRACK", "d")).toBe("/library/voice-tracks/d/audio");
  });

  it("maps a podcast episode to the API's authenticated enclosure proxy", () => {
    expect(mediaAudioPath("PODCAST", "e1")).toBe("/podcasts/episodes/e1/audio");
  });
});
