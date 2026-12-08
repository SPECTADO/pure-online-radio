import { prisma } from "@spectado/database";
import type { StreamOutputMode, StreamSettingsDTO, StreamSettingsResponseDTO } from "@spectado/shared-types";
import { config } from "../../config/env.js";
import { getLatestHeartbeat } from "../status/heartbeatCache.js";
import { computeApplyStatus } from "./applyStatus.js";

/** There's only ever one row -- app enforces a single row via
 * findFirst-or-create, same pattern as StationSettings. */
export async function ensureStreamSettings() {
  const existing = await prisma.streamSettings.findFirst();
  if (existing) return existing;
  return prisma.streamSettings.create({ data: {} });
}

export function toStreamSettingsDTO(row: {
  outputMode: string;
  codec: string;
  lowBitrateKbps: number;
  highBitrateKbps: number;
  segmentSeconds: number;
  segmentCount: number;
  lowLatencyEnabled: boolean;
  updatedAt: Date;
}): StreamSettingsDTO {
  return {
    outputMode: toOutputMode(row.outputMode),
    codec: row.codec === "MP3" ? "MP3" : "AAC",
    lowBitrateKbps: row.lowBitrateKbps,
    highBitrateKbps: row.highBitrateKbps,
    segmentSeconds: row.segmentSeconds,
    segmentCount: row.segmentCount,
    lowLatencyEnabled: row.lowLatencyEnabled,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toOutputMode(value: string): StreamOutputMode {
  return value === "ICECAST" ? "ICECAST" : "HLS";
}

/**
 * Whether the Icecast output can be chosen: the api needs the admin password (stats, titles). The encoder needs
 * ICECAST_SOURCE_PASSWORD on its own side, which the api cannot see -- an encoder without it refuses Icecast mode,
 * reports an error and stays on HLS. install.sh generates both together.
 */
export function isIcecastAvailable(): boolean {
  return Boolean(config.icecast.adminPassword);
}

/** The settings plus what the panel needs around them, including whether the encoder runs them (`apply`). */
export function toStreamSettingsResponse(row: Parameters<typeof toStreamSettingsDTO>[0]): StreamSettingsResponseDTO {
  const dto = toStreamSettingsDTO(row);
  return {
    ...dto,
    icecastAvailable: isIcecastAvailable(),
    publicBaseUrl: config.publicBaseUrl.replace(/\/+$/, ""),
    apply: computeApplyStatus(dto, getLatestHeartbeat()),
  };
}
