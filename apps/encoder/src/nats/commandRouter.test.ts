import { describe, expect, it } from "vitest";
import { NATS_SUBJECTS, type OutputReloadResults } from "@spectado/shared-types";
import { handleCommand, redactCommandPayload, type CommandControllers } from "./commandRouter.js";
import { capturingLogger } from "../__tests__/helpers.js";

const TOKEN = "very-secret-session-token";

function liveStart(overrides: Record<string, unknown> = {}) {
  return {
    commandId: "cmd-1",
    sessionId: "sess-1",
    token: TOKEN,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    userId: "u1",
    userName: "Alice",
    musicVolume: 0.3,
    ...overrides,
  };
}

function setup(liveStartImpl: () => Promise<void>) {
  const events: string[] = [];
  const published: { subject: string; data: unknown }[] = [];
  const nats = {
    publish(subject: string, data: unknown) {
      events.push(`publish ${subject}`);
      published.push({ subject, data });
    },
  };
  const controllers = {
    liveMicController: {
      async handleLiveStart() {
        events.push("handler start");
        await liveStartImpl();
        events.push("handler end");
      },
    },
  } as unknown as CommandControllers;
  return { events, published, nats, controllers };
}

describe("handleCommand", () => {
  it("publishes the ack only after the handler has finished", async () => {
    const { events, published, nats, controllers } = setup(() => new Promise((r) => setTimeout(r, 30)));
    const { logger } = capturingLogger();
    await handleCommand(nats, logger, controllers, NATS_SUBJECTS.cmd.liveStart, liveStart());
    expect(events).toEqual(["handler start", "handler end", `publish ${NATS_SUBJECTS.encoderStatus.commandAck}`]);
    expect(published[0]!.data).toEqual({ commandId: "cmd-1", ok: true, error: null });
  });

  it("acks ok:false with the handler's error message when it throws", async () => {
    const { published, nats, controllers } = setup(async () => {
      throw new Error("a live mic session is already active (sess-0, Bob)");
    });
    const { logger } = capturingLogger();
    await handleCommand(nats, logger, controllers, NATS_SUBJECTS.cmd.liveStart, liveStart());
    expect(published).toHaveLength(1);
    expect(published[0]!.data).toEqual({
      commandId: "cmd-1",
      ok: false,
      error: "a live mic session is already active (sess-0, Bob)",
    });
  });

  it("acks ok:false without calling the handler when the payload is invalid", async () => {
    const { events, published, nats, controllers } = setup(async () => {});
    const { logger } = capturingLogger();
    await handleCommand(nats, logger, controllers, NATS_SUBJECTS.cmd.liveStart, liveStart({ musicVolume: 7 }));
    expect(events).not.toContain("handler start");
    expect(published[0]!.data).toMatchObject({ commandId: "cmd-1", ok: false });
  });

  it("never logs the session token, even at debug level or on failure", async () => {
    const { nats, controllers } = setup(async () => {
      throw new Error("nope");
    });
    const { logger, lines } = capturingLogger();
    await handleCommand(nats, logger, controllers, NATS_SUBJECTS.cmd.liveStart, liveStart());
    await handleCommand(nats, logger, controllers, NATS_SUBJECTS.cmd.liveStart, liveStart({ userName: "" , musicVolume: -1 }));
    expect(lines.length).toBeGreaterThan(2);
    const all = lines.join("\n");
    expect(all).not.toContain(TOKEN);
    expect(all).toContain("[redacted]");
  });
});

describe("output.reload", () => {
  function reloadSetup(reload: () => Promise<OutputReloadResults>) {
    const published: { subject: string; data: unknown }[] = [];
    const nats = { publish: (subject: string, data: unknown) => published.push({ subject, data }) };
    let calls = 0;
    const controllers = {
      outputReloader: {
        reload: async () => {
          calls++;
          return reload();
        },
      },
    } as unknown as CommandControllers;
    return { published, nats, controllers, calls: () => calls };
  }
  const ok = (action: OutputReloadResults["hls"]["action"]) => ({ action, ok: true, error: null });

  it("routes radio.encoder.cmd.output.reload to the reloader and acks ok with each output's outcome", async () => {
    const outputs = { hls: ok("unchanged"), icecast: ok("restarted") };
    const { published, nats, controllers, calls } = reloadSetup(async () => outputs);
    const { logger } = capturingLogger();
    await handleCommand(nats, logger, controllers, "radio.encoder.cmd.output.reload", { commandId: "r-1" });
    expect(calls()).toBe(1);
    expect(published).toEqual([
      { subject: NATS_SUBJECTS.encoderStatus.commandAck, data: { commandId: "r-1", ok: true, error: null, outputs } },
    ]);
  });

  it("acks ok:false naming the output that failed, with both outcomes", async () => {
    const refusal = "Icecast output enabled but ICECAST_SOURCE_PASSWORD is not set for the encoder; the Icecast output is not running";
    const outputs = { hls: ok("restarted"), icecast: { action: "unchanged" as const, ok: false, error: refusal } };
    const { published, nats, controllers } = reloadSetup(async () => outputs);
    const { logger } = capturingLogger();
    await handleCommand(nats, logger, controllers, NATS_SUBJECTS.cmd.outputReload, { commandId: "r-2" });
    expect(published[0]!.data).toEqual({ commandId: "r-2", ok: false, error: `Icecast: ${refusal}`, outputs });
  });

  it("acks ok:false without outputs when the settings could not be read", async () => {
    const { published, nats, controllers } = reloadSetup(async () => {
      throw new Error("could not read the saved stream settings from the api; the outputs were not changed");
    });
    const { logger } = capturingLogger();
    await handleCommand(nats, logger, controllers, NATS_SUBJECTS.cmd.outputReload, { commandId: "r-3" });
    expect(published[0]!.data).toEqual({
      commandId: "r-3",
      ok: false,
      error: "could not read the saved stream settings from the api; the outputs were not changed",
    });
  });
});

describe("redactCommandPayload", () => {
  it("replaces the token and leaves everything else", () => {
    expect(redactCommandPayload({ a: 1, token: "x" })).toEqual({ a: 1, token: "[redacted]" });
    expect(redactCommandPayload(null)).toBeNull();
    expect(redactCommandPayload("str")).toBe("str");
  });
});
