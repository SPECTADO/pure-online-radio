import { describe, expect, it } from "vitest";
import { formatRelativeTime } from "./format";

const NOW = Date.parse("2026-12-07T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("formatRelativeTime", () => {
  it("covers never / just now / minutes / hours / days", () => {
    expect(formatRelativeTime(null, NOW)).toBe("never");
    expect(formatRelativeTime(ago(30_000), NOW)).toBe("just now");
    expect(formatRelativeTime(ago(5 * 60_000), NOW)).toBe("5 min ago");
    expect(formatRelativeTime(ago(3 * 3_600_000), NOW)).toBe("3 h ago");
    expect(formatRelativeTime(ago(3 * 86_400_000), NOW)).toBe("3 d ago");
  });
});
