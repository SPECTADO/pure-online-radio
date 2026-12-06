import { describe, expect, it } from "vitest";
import { MonitorStateSchema, type MonitorState } from "./monitor.js";
import { MonitorSnapshotResponseSchema } from "../dto/monitor.js";
import { NATS_SUBJECTS } from "./subjects.js";

const track = {
  mediaKind: "SONG",
  mediaId: "song-1",
  title: "Song",
  startedAt: "2026-12-06T10:00:00.000Z",
  startOffsetMs: 1200,
  fileDurationMs: 180_000,
  fadeInMs: 5000,
} as const;

const states: MonitorState[] = [
  {
    ts: "2026-12-06T10:00:05.000Z",
    seq: 7,
    primary: {
      kind: "track",
      track,
      outgoing: {
        track: { ...track, mediaId: "song-0", startOffsetMs: 0, fadeInMs: 0 },
        fadeStartedAt: "2026-12-06T10:00:00.000Z",
        fadeOutMs: 6000,
      },
    },
    jingle: {
      jingleId: "j1",
      title: "Station ID",
      startedAt: "2026-12-06T10:00:04.000Z",
      durationMs: 4000,
      duckDb: -14,
      fadeInMs: 300,
      fadeOutMs: 800,
    },
    mic: { active: true, ducked: true, musicVolume: 0.3 },
  },
  {
    ts: "2026-12-06T10:00:05.000Z",
    seq: 8,
    primary: { kind: "relay", relayId: "r1", name: "News", startedAt: "2026-12-06T10:00:05.000Z" },
    jingle: null,
    mic: { active: false, ducked: false, musicVolume: 1 },
  },
  {
    ts: "2026-12-06T10:00:05.000Z",
    seq: 0,
    primary: { kind: "silence" },
    jingle: null,
    mic: { active: false, ducked: false, musicVolume: 0 },
  },
];

describe("MonitorStateSchema", () => {
  it("round-trips every primary kind through JSON", () => {
    for (const s of states) expect(MonitorStateSchema.parse(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it("rejects invalid shapes", () => {
    const base = states[0]!;
    expect(MonitorStateSchema.safeParse({ ...base, seq: -1 }).success).toBe(false);
    expect(MonitorStateSchema.safeParse({ ...base, mic: { active: true, ducked: true, musicVolume: 1.5 } }).success).toBe(false);
    expect(MonitorStateSchema.safeParse({ ...base, primary: { kind: "track", track } }).success).toBe(false);
    expect(
      MonitorStateSchema.safeParse({
        ...base,
        primary: { kind: "track", track: { ...track, mediaKind: "X" }, outgoing: null },
      }).success,
    ).toBe(false);
    expect(
      MonitorStateSchema.safeParse({
        ...base,
        primary: { kind: "track", track: { ...track, fileDurationMs: 0 }, outgoing: null },
      }).success,
    ).toBe(false);
    expect(MonitorStateSchema.safeParse({ ...base, primary: { kind: "mic" } }).success).toBe(false);
  });
});

describe("MonitorSnapshotResponseSchema", () => {
  it("round-trips with and without a state", () => {
    const withState = {
      serverTime: "2026-12-06T10:00:06.000Z",
      state: states[0],
      receivedAt: "2026-12-06T10:00:05.010Z",
    };
    const empty = { serverTime: "2026-12-06T10:00:06.000Z", state: null, receivedAt: null };
    for (const r of [withState, empty]) {
      expect(MonitorSnapshotResponseSchema.parse(JSON.parse(JSON.stringify(r)))).toEqual(r);
    }
  });
});

describe("subject", () => {
  it("lives under the encoder status namespace", () => {
    expect(NATS_SUBJECTS.encoderStatus.monitor).toBe("radio.encoder.status.monitor");
  });
});
