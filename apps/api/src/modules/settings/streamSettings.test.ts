import { describe, expect, it, vi } from "vitest";
import { StreamSettingsSchema } from "@spectado/shared-types";

vi.mock("@spectado/database", () => ({ prisma: {} }));
vi.mock("../../config/env.js", () => ({ config: { icecast: {}, publicBaseUrl: "http://x" } }));
vi.mock("../status/heartbeatCache.js", () => ({ getLatestHeartbeat: () => null }));

const { toInternalStreamSettings, toStreamSettingsDTO, toStreamSettingsRowData } = await import("./streamSettings.js");

const row = {
  hlsEnabled: false,
  codec: "AAC",
  lowBitrateKbps: 64,
  highBitrateKbps: 256,
  segmentSeconds: 4,
  segmentCount: 8,
  lowLatencyEnabled: false,
  icecastEnabled: true,
  icecastCodec: "MP3",
  icecastLowBitrateKbps: 96,
  icecastHighBitrateKbps: 192,
  updatedAt: new Date("2026-12-08T12:00:00.000Z"),
};

describe("stream settings row <-> DTO", () => {
  it("groups the HLS columns and the icecast* columns", () => {
    expect(toStreamSettingsDTO(row)).toEqual({
      hls: { enabled: false, codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false },
      icecast: { enabled: true, codec: "MP3", lowBitrateKbps: 96, highBitrateKbps: 192 },
      updatedAt: "2026-12-08T12:00:00.000Z",
    });
  });

  it("writes back the same columns", () => {
    const { updatedAt: _u, ...columns } = row;
    expect(toStreamSettingsRowData(toStreamSettingsDTO(row))).toEqual(columns);
  });

  it("sends the encoder the groups plus the 0.6 projection, which a 0.7 parse strips", () => {
    const body = toInternalStreamSettings(row);
    expect(body).toMatchObject({ outputMode: "ICECAST", codec: "MP3", lowBitrateKbps: 96, highBitrateKbps: 192, segmentSeconds: 4 });
    expect(StreamSettingsSchema.parse(body)).toEqual(toStreamSettingsDTO(row));
  });
});
