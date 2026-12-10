import { describe, expect, it, vi } from "vitest";
import { dispatchMessages, realtimeSocketUrl } from "./natsClient";

describe("realtimeSocketUrl", () => {
  it("uses the address the panel was opened on, not the api's PUBLIC_BASE_URL", () => {
    expect(realtimeSocketUrl("wss://radio.example.com/realtime/", { protocol: "http:", host: "192.168.1.10:8000" })).toBe(
      "ws://192.168.1.10:8000/realtime/",
    );
    expect(realtimeSocketUrl("ws://localhost/realtime/", { protocol: "https:", host: "radio.example.com" })).toBe(
      "wss://radio.example.com/realtime/",
    );
  });
  it("falls back to /realtime/ for a URL it cannot read", () => {
    expect(realtimeSocketUrl("nonsense", { protocol: "http:", host: "localhost:5173" })).toBe("ws://localhost:5173/realtime/");
  });
});

describe("dispatchMessages", () => {
  async function* messages(...items: Array<{ subject: string; json(): unknown }>) {
    yield* items;
  }
  const msg = (subject: string, data: unknown) => ({ subject, json: () => data });

  it("keeps delivering after a handler throws, to other handlers and later messages", async () => {
    const seen: unknown[] = [];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const handlers = [
      () => {
        throw new Error("broken component");
      },
      (data: unknown) => seen.push(data),
    ];
    await dispatchMessages(messages(msg("a", 1), msg("b", 2)), () => handlers);
    expect(seen).toEqual([1, 2]);
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it("skips a message whose payload is not JSON", async () => {
    const seen: unknown[] = [];
    const bad = {
      subject: "a",
      json: () => {
        throw new SyntaxError("bad json");
      },
    };
    await dispatchMessages(messages(bad, msg("a", 3)), () => [(d) => seen.push(d)]);
    expect(seen).toEqual([3]);
  });

  it("rejects when the subscription itself ends with an error", async () => {
    async function* failing() {
      yield msg("a", 1);
      throw new Error("permissions violation");
    }
    await expect(dispatchMessages(failing(), () => [])).rejects.toThrow("permissions violation");
  });
});
