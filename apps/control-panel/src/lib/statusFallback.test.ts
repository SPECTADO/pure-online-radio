import { describe, expect, it } from "vitest";
import { ApiError } from "./apiClient";
import { statusOutage } from "./statusFallback";

const healthOf = (error: unknown) =>
  Object.fromEntries(statusOutage(error)!.components.map((c) => [c.key, c.health]));

describe("statusOutage", () => {
  it("marks the web server and the API down when nothing answers", () => {
    const h = healthOf(new TypeError("Failed to fetch"));
    expect(h.webserver).toBe("error");
    expect(h.api).toBe("error");
    expect(h.database).toBe("unknown");
    expect(h.encoder).toBe("unknown");
  });

  it("marks only the API down on a gateway error", () => {
    const h = healthOf(new ApiError(502, null));
    expect(h.api).toBe("error");
    expect(h.webserver).toBe("unknown");
    expect(h.database).toBe("unknown");
  });

  it("marks the API, the database and Redis down on an internal server error", () => {
    const outage = statusOutage(new ApiError(500, { error: "internal server error" }, "internal server error"))!;
    const h = Object.fromEntries(outage.components.map((c) => [c.key, c.health]));
    expect(h.api).toBe("error");
    expect(h.database).toBe("error");
    expect(h.redis).toBe("error");
    expect(h.nats).toBe("unknown");
    expect(outage.summary).toContain("internal server error");
  });

  it("is no outage on a 4xx", () => {
    expect(statusOutage(new ApiError(403, null))).toBeNull();
    expect(statusOutage(new ApiError(401, null))).toBeNull();
  });

  it("lists every component the routing diagram colours", () => {
    const keys = statusOutage(new TypeError("x"))!.components.map((c) => c.key);
    expect(keys).toEqual(expect.arrayContaining(["webserver", "api", "nats", "encoder", "icecast", "control-panel", "player"]));
  });
});
