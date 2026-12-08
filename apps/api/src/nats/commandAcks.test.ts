import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveCommandAck, waitForCommandAck } from "./commandAcks.js";

describe("command ack waiters", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves with the ack of its own command only", async () => {
    const waiter = waitForCommandAck("cmd-1", 1000);
    resolveCommandAck({ commandId: "other", ok: true, error: null });
    resolveCommandAck({ commandId: "cmd-1", ok: false, error: "refused" });
    expect(await waiter.ack).toEqual({ commandId: "cmd-1", ok: false, error: "refused" });
  });

  it("resolves with null after the timeout, and a late ack is ignored", async () => {
    const waiter = waitForCommandAck("cmd-2", 1000);
    vi.advanceTimersByTime(1000);
    expect(await waiter.ack).toBeNull();
    // No waiter is left behind: a late ack finds nobody and does not throw.
    expect(() => resolveCommandAck({ commandId: "cmd-2", ok: true, error: null })).not.toThrow();
  });

  it("cancel resolves with null and clears the timer", async () => {
    const waiter = waitForCommandAck("cmd-3", 1000);
    waiter.cancel();
    expect(await waiter.ack).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("an ack clears the timer", async () => {
    const waiter = waitForCommandAck("cmd-4", 1000);
    resolveCommandAck({ commandId: "cmd-4", ok: true, error: null });
    expect(await waiter.ack).toMatchObject({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});
