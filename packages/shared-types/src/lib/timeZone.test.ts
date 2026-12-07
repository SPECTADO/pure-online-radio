import { describe, expect, it } from "vitest";
import { detectLocalTimeZone, isValidTimeZone } from "./timeZone.js";
import { UpdateStationSettingsRequestSchema } from "../dto/station.js";

describe("isValidTimeZone", () => {
  it("accepts IANA names and UTC", () => {
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Europe/Prague")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
  });
  it("rejects empty, padded and unknown names", () => {
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone(" Europe/Prague")).toBe(false);
    expect(isValidTimeZone("Europe/Atlantis")).toBe(false);
    expect(isValidTimeZone("not a zone")).toBe(false);
  });
  it("detectLocalTimeZone returns a valid zone", () => {
    expect(isValidTimeZone(detectLocalTimeZone())).toBe(true);
  });
});

describe("UpdateStationSettingsRequestSchema.timeZone", () => {
  const base = { name: "Radio", links: [] };
  it("defaults to UTC and accepts a valid zone", () => {
    expect(UpdateStationSettingsRequestSchema.parse(base).timeZone).toBe("UTC");
    expect(UpdateStationSettingsRequestSchema.parse({ ...base, timeZone: "Europe/Prague" }).timeZone).toBe(
      "Europe/Prague",
    );
  });
  it("rejects an invalid zone", () => {
    expect(UpdateStationSettingsRequestSchema.safeParse({ ...base, timeZone: "Mars/Olympus" }).success).toBe(false);
  });
});
