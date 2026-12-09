import { describe, expect, it } from "vitest";
import { RelayStartCommandSchema } from "../nats/messages.js";
import { CreateExternalStreamRequestSchema, RelayUrlSchema } from "./external-stream.js";

describe("RelayUrlSchema", () => {
  it("accepts http(s), also with credentials", () => {
    for (const url of ["http://example.com/live", "https://example.com/a.m3u8", "http://source:pw@example.com:8000/live"]) {
      expect(RelayUrlSchema.safeParse(url).success).toBe(true);
    }
  });

  it("refuses every other protocol ffmpeg knows", () => {
    for (const url of ["file:///etc/passwd", "concat:/a|/b", "pipe:0", "tcp://10.0.0.1:2375", "ftp://example.com/a", "rtmp://example.com/live", "data:text/plain,x"]) {
      expect(RelayUrlSchema.safeParse(url).success).toBe(false);
    }
  });

  it("guards both the create request and the command the encoder acts on", () => {
    const trigger = { triggerType: "ONE_TIME", runAt: "2026-12-10T10:00:00.000Z", insertionMode: "AT_TIME" };
    const request = CreateExternalStreamRequestSchema.safeParse({ ...trigger, name: "x", url: "file:///etc/passwd" });
    expect(request.success).toBe(false);
    if (!request.success) expect(request.error.issues.some((issue) => issue.path[0] === "url")).toBe(true);

    const command = { commandId: "c", relayId: "r", name: "x", startAt: "2026-12-10T10:00:00.000Z", endAt: null };
    expect(RelayStartCommandSchema.safeParse({ ...command, url: "file:///etc/passwd" }).success).toBe(false);
    expect(RelayStartCommandSchema.safeParse({ ...command, url: "https://example.com/live" }).success).toBe(true);
  });
});
