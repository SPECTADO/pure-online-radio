import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MonitorStateSchema, type JinglePlayCommand, type MonitorState } from "@spectado/shared-types";
import { silentLogger } from "../__tests__/helpers.js";

/** JingleSource spawns ffmpeg -- replaced by an inert emitter. */
const sources = vi.hoisted(() => [] as EventEmitter[]);
vi.mock("../sources/jingleSource.js", () => ({
  JingleSource: class extends EventEmitter {
    constructor() {
      super();
      sources.push(this);
    }
    buildGainEnvelope() {
      return { gainAt: () => 1 };
    }
    getFrame() {
      return null;
    }
    destroy() {}
  },
}));

const { JingleController } = await import("./jingleController.js");
const { MonitorStateTracker } = await import("../nats/monitorState.js");

const command = (jingleId: string): JinglePlayCommand => ({
  commandId: `c-${jingleId}`,
  jingleId,
  title: `Jingle ${jingleId}`,
  durationMs: 4_000,
  url: "http://garage:3900/bucket/j.mp3",
  duckDb: -14,
  fadeInMs: 300,
  fadeOutMs: 800,
});

function setup() {
  const monitor: MonitorState[] = [];
  const started: { ts: string }[] = [];
  const mixer = { setJingleSource: vi.fn(), clearJingleSource: vi.fn() };
  const statusPublisher = { publishJingleStarted: (s: { ts: string }) => started.push(s), publishJingleEnded: vi.fn() };
  const logger = silentLogger();
  const tracker = new MonitorStateTracker({
    publish: (state) => monitor.push(MonitorStateSchema.parse(state)),
    readMic: () => ({ active: false, ducked: false, musicVolume: 0.3 }),
    logger,
  });
  const controller = new JingleController(mixer as never, statusPublisher as never, tracker, logger);
  return { controller, started, last: () => monitor.at(-1)! };
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-06T10:00:00.000Z") });
  sources.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("JingleController -> monitor state", () => {
  it("reports the overlay on play with the command's envelope, and clears it on the natural end", async () => {
    const { controller, started, last } = setup();
    await controller.handleJinglePlay(command("j1"));
    expect(last().jingle).toEqual({
      jingleId: "j1",
      title: "Jingle j1",
      startedAt: started[0]!.ts,
      durationMs: 4_000,
      duckDb: -14,
      fadeInMs: 300,
      fadeOutMs: 800,
    });
    sources[0]!.emit("ended");
    expect(last().jingle).toBeNull();
  });

  it("clears it on jingle.stop and on the hang backstop", async () => {
    const { controller, last } = setup();
    await controller.handleJinglePlay(command("j1"));
    await controller.handleJingleStop({ commandId: "stop" });
    expect(last().jingle).toBeNull();

    await controller.handleJinglePlay(command("j2"));
    expect(last().jingle?.jingleId).toBe("j2");
    await vi.advanceTimersByTimeAsync(4_000 + 5_000);
    expect(last().jingle).toBeNull();
  });

  it("a new jingle replaces the playing one in a single update", async () => {
    const { controller, last } = setup();
    await controller.handleJinglePlay(command("j1"));
    await controller.handleJinglePlay(command("j2"));
    expect(last().jingle?.jingleId).toBe("j2");
    // The replaced source's late "ended" must not clear the new one.
    sources[0]!.emit("ended");
    expect(last().jingle?.jingleId).toBe("j2");
  });
});
