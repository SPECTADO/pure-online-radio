// TopBar listener count (v0.5.0, ADR-0020): initial GET, live NATS updates, newest-reading-wins, reload on reconnect.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NATS_SUBJECTS } from "@spectado/shared-types";

const api = vi.hoisted(() => ({
  get: vi.fn(async (_path: string): Promise<unknown> => ({ listeners: 3, at: "2026-12-07T12:00:00.000Z" })),
}));
const nats = vi.hoisted(() => ({
  handlers: new Map<string, (data: unknown) => void>(),
  status: null as null | ((s: string) => void),
}));
vi.mock("./apiClient", () => ({ apiClient: api }));
vi.mock("./natsClient", () => ({
  natsClient: {
    onMessage: (subject: string, handler: (data: unknown) => void) => {
      nats.handlers.set(subject, handler);
      return () => nats.handlers.delete(subject);
    },
    onStatusChange: (handler: (s: string) => void) => {
      nats.status = handler;
      return () => {
        nats.status = null;
      };
    },
  },
}));

const { useListenerStore } = await import("./listenerStore");

beforeEach(() => {
  api.get.mockClear();
  useListenerStore.setState({ count: null });
});

describe("listenerStore", () => {
  it("loads GET /status/listeners, then follows radio.control.listeners", async () => {
    const stop = useListenerStore.getState().init();
    expect(api.get).toHaveBeenCalledWith("/status/listeners");
    await vi.waitFor(() => expect(useListenerStore.getState().count?.listeners).toBe(3));

    const push = nats.handlers.get(NATS_SUBJECTS.control.listeners)!;
    push({ listeners: 5, at: "2026-12-07T12:00:10.000Z" });
    expect(useListenerStore.getState().count).toEqual({ listeners: 5, hls: 5, icecast: 0, at: "2026-12-07T12:00:10.000Z" });
    // Older or malformed readings are ignored.
    push({ listeners: 1, at: "2026-12-07T12:00:05.000Z" });
    push({ listeners: -1, at: "2026-12-07T12:00:20.000Z" });
    push("nope");
    expect(useListenerStore.getState().count?.listeners).toBe(5);

    // Reconnect reloads (broadcasts may have been missed).
    nats.status!("connected");
    expect(api.get).toHaveBeenCalledTimes(2);

    stop();
    expect(nats.handlers.size).toBe(0);
    expect(useListenerStore.getState().count).toBeNull();
  });
});
