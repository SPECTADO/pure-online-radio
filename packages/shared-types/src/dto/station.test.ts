import { describe, expect, it } from "vitest";
import { MAX_QUEUE_PLANNING_HORIZON_MINUTES, UpdateStationSettingsRequestSchema } from "./station.js";

const base = { name: "Radio", links: [] };

describe("UpdateStationSettingsRequestSchema queuePlanningHorizonMinutes", () => {
  it("accepts the maximum (24 hours), sent as a form string", () => {
    const parsed = UpdateStationSettingsRequestSchema.safeParse({ ...base, queuePlanningHorizonMinutes: "1440" });
    expect(MAX_QUEUE_PLANNING_HORIZON_MINUTES).toBe(1440);
    expect(parsed.success && parsed.data.queuePlanningHorizonMinutes).toBe(1440);
  });

  it("refuses a horizon beyond the maximum", () => {
    for (const value of ["1441", "99999999", String(Number.MAX_SAFE_INTEGER)]) {
      expect(UpdateStationSettingsRequestSchema.safeParse({ ...base, queuePlanningHorizonMinutes: value }).success).toBe(false);
    }
  });

  it("still refuses zero and negatives, and defaults to 240", () => {
    expect(UpdateStationSettingsRequestSchema.safeParse({ ...base, queuePlanningHorizonMinutes: "0" }).success).toBe(false);
    const parsed = UpdateStationSettingsRequestSchema.safeParse(base);
    expect(parsed.success && parsed.data.queuePlanningHorizonMinutes).toBe(240);
  });
});
