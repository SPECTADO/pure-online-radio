import { describe, expect, it } from "vitest";
import { ListenerCountSchema, ListenerHistorySchema } from "./listeners.js";

const AT = "2026-12-08T12:00:00.000Z";

describe("ListenerCountSchema", () => {
  it("takes the 0.7 shape as it is", () => {
    expect(ListenerCountSchema.parse({ listeners: 7, hls: 5, icecast: 2, at: AT })).toEqual({ listeners: 7, hls: 5, icecast: 2, at: AT });
  });

  it("reads a 0.5 message (no source, no split) as all HLS", () => {
    expect(ListenerCountSchema.parse({ listeners: 4, at: AT })).toEqual({ listeners: 4, hls: 4, icecast: 0, at: AT });
  });

  it("reads a 0.6 message by its source and drops the source", () => {
    expect(ListenerCountSchema.parse({ listeners: 4, at: AT, source: "HLS" })).toEqual({ listeners: 4, hls: 4, icecast: 0, at: AT });
    expect(ListenerCountSchema.parse({ listeners: 3, at: AT, source: "ICECAST" })).toEqual({ listeners: 3, hls: 0, icecast: 3, at: AT });
  });

  it("rejects negative or non-integer counts", () => {
    expect(ListenerCountSchema.safeParse({ listeners: -1, hls: -1, icecast: 0, at: AT }).success).toBe(false);
    expect(ListenerCountSchema.safeParse({ listeners: 1.5, hls: 1, icecast: 0.5, at: AT }).success).toBe(false);
  });

  it("is what the history response carries as `current`", () => {
    const history = ListenerHistorySchema.parse({
      hours: 1,
      bucketMinutes: 5,
      timeZone: "UTC",
      from: AT,
      to: AT,
      current: { listeners: 2, hls: 1, icecast: 1, at: AT },
      average: 2,
      averageHls: 1,
      averageIcecast: 1,
      peak: 3,
      peakAt: AT,
      buckets: [{ start: AT, avg: 2, max: 3, avgHls: 1, avgIcecast: 1 }],
    });
    expect(history.current.icecast).toBe(1);
  });
});
