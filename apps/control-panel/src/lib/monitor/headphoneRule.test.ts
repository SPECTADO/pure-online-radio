import { describe, expect, it } from "vitest";
import { monitorModeNeedsHeadphones } from "./monitorStore";

describe("headphone rule (ADR-0008 dec. 5, extended for several presenters)", () => {
  it("this tab on air: every monitor mode needs the confirmation", () => {
    expect(monitorModeNeedsHeadphones("stream", true, true)).toBe(true);
    expect(monitorModeNeedsHeadphones("realtime", true, true)).toBe(true);
    expect(monitorModeNeedsHeadphones("off", true, true)).toBe(false);
  });

  it("anyone else on air: the Stream monitor needs it (it would re-air every voice); Realtime does not", () => {
    expect(monitorModeNeedsHeadphones("stream", false, true)).toBe(true);
    expect(monitorModeNeedsHeadphones("realtime", false, true)).toBe(false);
  });

  it("nobody on air: nothing needs it", () => {
    expect(monitorModeNeedsHeadphones("stream", false, false)).toBe(false);
    expect(monitorModeNeedsHeadphones("realtime", false, false)).toBe(false);
  });
});
