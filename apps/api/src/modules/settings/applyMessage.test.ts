import { describe, expect, it } from "vitest";
import { applySuccessMessage } from "./applyMessage.js";

const result = (action: "unchanged" | "started" | "stopped" | "restarted") => ({ action, ok: true, error: null });

describe("applySuccessMessage", () => {
  it("names what happened to each output", () => {
    expect(applySuccessMessage({ hls: result("unchanged"), icecast: result("restarted") })).toBe(
      "The saved stream settings are on air (HLS unchanged, Icecast restarted).",
    );
  });
  it("falls back to the generic sentence without the per-output outcome", () => {
    expect(applySuccessMessage(undefined)).toBe("The saved stream settings are on air.");
  });
  it("warns when no output is enabled", () => {
    expect(applySuccessMessage({ hls: result("stopped"), icecast: result("unchanged") }, false)).toMatch(
      /not broadcasting\.$/,
    );
  });
});
