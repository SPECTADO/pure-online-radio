import { prisma } from "@spectado/database";
import {
  toLegacyStreamSettings,
  trimTrailingSlashes,
  type StreamCodec,
  type StreamOutputsSettings,
  type StreamSettingsDTO,
  type StreamSettingsResponseDTO,
} from "@spectado/shared-types";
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

/** The StreamSettings row's output columns (v0.7.0). HLS's columns kept their pre-0.7 names (`codec`, …). */
export interface StreamSettingsRow {
  hlsEnabled: boolean;
  codec: string;
  lowBitrateKbps: number;
  highBitrateKbps: number;
  segmentSeconds: number;
  segmentCount: number;
  lowLatencyEnabled: boolean;
  icecastEnabled: boolean;
  icecastCodec: string;
  icecastLowBitrateKbps: number;
  icecastHighBitrateKbps: number;
  updatedAt: Date;
}

function toCodec(value: string): StreamCodec {
  return value === "MP3" ? "MP3" : "AAC";
}

export function toStreamSettingsDTO(row: StreamSettingsRow): StreamSettingsDTO {
  return {
    hls: {
      enabled: row.hlsEnabled,
      codec: toCodec(row.codec),
      lowBitrateKbps: row.lowBitrateKbps,
      highBitrateKbps: row.highBitrateKbps,
      segmentSeconds: row.segmentSeconds,
      segmentCount: row.segmentCount,
      lowLatencyEnabled: row.lowLatencyEnabled,
    },
    icecast: {
      enabled: row.icecastEnabled,
      codec: toCodec(row.icecastCodec),
      lowBitrateKbps: row.icecastLowBitrateKbps,
      highBitrateKbps: row.icecastHighBitrateKbps,
    },
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The row columns of both outputs' settings (for `prisma.streamSettings.update`). */
export function toStreamSettingsRowData(
  settings: StreamOutputsSettings,
): Omit<StreamSettingsRow, "updatedAt" | "codec" | "icecastCodec"> & { codec: StreamCodec; icecastCodec: StreamCodec } {
  return {
    hlsEnabled: settings.hls.enabled,
    codec: settings.hls.codec,
    lowBitrateKbps: settings.hls.lowBitrateKbps,
    highBitrateKbps: settings.hls.highBitrateKbps,
    segmentSeconds: settings.hls.segmentSeconds,
    segmentCount: settings.hls.segmentCount,
    lowLatencyEnabled: settings.hls.lowLatencyEnabled,
    icecastEnabled: settings.icecast.enabled,
    icecastCodec: settings.icecast.codec,
    icecastLowBitrateKbps: settings.icecast.lowBitrateKbps,
    icecastHighBitrateKbps: settings.icecast.highBitrateKbps,
  };
}

/**
 * The encoder's `/internal/stream-settings` answer: the 0.7 settings plus their 0.6 flat projection
 * (toLegacyStreamSettings), so an encoder that is still 0.6 during an upgrade keeps running a sensible output. A 0.7
 * encoder strips the flat fields when it parses the answer.
 */
export function toInternalStreamSettings(row: StreamSettingsRow): StreamSettingsDTO & ReturnType<typeof toLegacyStreamSettings> {
  const dto = toStreamSettingsDTO(row);
  return { ...toLegacyStreamSettings(dto), ...dto };
}

/** Why the Icecast output cannot be enabled (the 409 of `PATCH /settings/stream`, the System Status message). */
export const ICECAST_NOT_CONFIGURED_MESSAGE =
  "The Icecast output is not configured: set ICECAST_SOURCE_PASSWORD and ICECAST_ADMIN_PASSWORD in .env";

/**
 * Whether the Icecast output can be enabled: the api needs the admin password (stats, titles). The encoder needs
 * ICECAST_SOURCE_PASSWORD on its own side, which the api cannot see -- an encoder without it refuses the Icecast
 * output and reports why in its heartbeat (`outputs.icecast.error`). install.sh generates both together.
 */
export function isIcecastAvailable(): boolean {
  return Boolean(config.icecast.adminPassword);
}

/** The settings plus what the panel needs around them, including whether the encoder runs them (`apply`). */
export function toStreamSettingsResponse(row: StreamSettingsRow): StreamSettingsResponseDTO {
  const dto = toStreamSettingsDTO(row);
  return {
    ...dto,
    icecastAvailable: isIcecastAvailable(),
    publicBaseUrl: trimTrailingSlashes(config.publicBaseUrl),
    apply: computeApplyStatus(dto, getLatestHeartbeat()),
  };
}
