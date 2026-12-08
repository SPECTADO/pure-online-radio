import { z } from "zod";

export const StreamCodecSchema = z.enum(["AAC", "MP3"]);
export type StreamCodec = z.infer<typeof StreamCodecSchema>;

/**
 * The station's one output (v0.6.0, README "Icecast output"): HLS (standard or LL-HLS, from the HLS-only fields
 * below) or the two Icecast mounts. Exclusive -- never both at once.
 */
export const StreamOutputModeSchema = z.enum(["HLS", "ICECAST"]);
export type StreamOutputMode = z.infer<typeof StreamOutputModeSchema>;

/**
 * Icecast mounts as the encoder pushes them (`icecast://…/low`) and as the api reads them in `/admin/stats`. Fixed,
 * not settings: the Caddyfile is baked into the release image and could not follow a stored value.
 */
export const ICECAST_MOUNTS = { low: "/low", high: "/high" } as const;
export type IcecastQuality = keyof typeof ICECAST_MOUNTS;

/** The public paths listeners use for the same two mounts; Caddy proxies exactly these to Icecast. */
export const ICECAST_PUBLIC_PATHS = { low: "/stream/low", high: "/stream/high" } as const satisfies Record<
  IcecastQuality,
  string
>;

/**
 * The Content-Type each codec is pushed (and so served to listeners) with on the Icecast mounts. AAC is raw ADTS
 * frames, the form a plain <audio> element and Icecast clients play.
 */
export const ICECAST_CONTENT_TYPES = { MP3: "audio/mpeg", AAC: "audio/aac" } as const satisfies Record<
  StreamCodec,
  string
>;

export const StreamSettingsSchema = z.object({
  // Defaulted so a new encoder still parses an older api's answer during an upgrade (and vice versa: a field the
  // older side does not know is simply stripped).
  outputMode: StreamOutputModeSchema.default("HLS"),
  // Codec and both bitrates are shared by both output modes.
  codec: StreamCodecSchema,
  lowBitrateKbps: z.number().int().positive(),
  highBitrateKbps: z.number().int().positive(),
  // HLS only, and kept untouched in Icecast mode so switching back restores them.
  // Used by both HLS pipelines: ffmpeg's -hls_time/-hls_list_size in standard
  // mode, GPAC's segdur/tsb in low-latency mode (see masterEncoder.ts /
  // llHlsEncoder.ts) -- segmentSeconds * segmentCount is the live-edge/
  // time-shift (DVR) window either way. Low-latency mode additionally
  // derives a much shorter internal LL-HLS "part" duration from
  // segmentSeconds; that part duration isn't separately user-configurable.
  segmentSeconds: z.number().int().positive(),
  segmentCount: z.number().int().positive(),
  lowLatencyEnabled: z.boolean(),
  updatedAt: z.string().datetime(),
});
export type StreamSettingsDTO = z.infer<typeof StreamSettingsSchema>;

/**
 * The fields an output pipeline is built from (v0.6.0 "Apply and Restart"). The encoder's heartbeat reports the ones it is
 * RUNNING (`outputMode` + `runningSettings`), so the api can tell whether the saved settings are applied.
 */
export const StreamPipelineSettingsSchema = z.object({
  outputMode: StreamOutputModeSchema,
  codec: StreamCodecSchema,
  lowBitrateKbps: z.number().int().positive(),
  highBitrateKbps: z.number().int().positive(),
  segmentSeconds: z.number().int().positive(),
  segmentCount: z.number().int().positive(),
  lowLatencyEnabled: z.boolean(),
});
export type StreamPipelineSettings = z.infer<typeof StreamPipelineSettingsSchema>;

/** The pipeline fields of a settings object, under the given output mode. */
export function toPipelineSettings(
  outputMode: StreamOutputMode,
  settings: Omit<StreamPipelineSettings, "outputMode">,
): StreamPipelineSettings {
  return {
    outputMode,
    codec: settings.codec,
    lowBitrateKbps: settings.lowBitrateKbps,
    highBitrateKbps: settings.highBitrateKbps,
    segmentSeconds: settings.segmentSeconds,
    segmentCount: settings.segmentCount,
    lowLatencyEnabled: settings.lowLatencyEnabled,
  };
}

const SHARED_PIPELINE_FIELDS = ["codec", "lowBitrateKbps", "highBitrateKbps"] as const;
const HLS_PIPELINE_FIELDS = ["segmentSeconds", "segmentCount", "lowLatencyEnabled"] as const;

/**
 * Which pipeline fields of `wanted` the `running` pipeline does not have -- empty = nothing to apply. The mode, codec
 * and both bitrates always count; the HLS-only fields only when `wanted` is HLS (in Icecast mode they are kept but
 * unused, so a change to them changes nothing that runs). Deliberately not based on `updatedAt`: after the encoder
 * refused Icecast it runs HLS from the very settings it was given, so the timestamps match while the mode differs.
 */
export function streamPipelineDifferences(
  wanted: StreamPipelineSettings,
  running: StreamPipelineSettings,
): (keyof StreamPipelineSettings)[] {
  const fields: (keyof StreamPipelineSettings)[] = [
    "outputMode",
    ...SHARED_PIPELINE_FIELDS,
    ...(wanted.outputMode === "HLS" ? HLS_PIPELINE_FIELDS : []),
  ];
  return fields.filter((field) => wanted[field] !== running[field]);
}

/**
 * Whether the saved stream settings are what the encoder runs (part of `GET`/`PATCH /settings/stream`):
 *  - `applied`: the running pipeline matches the saved one;
 *  - `notApplied`: it differs (`differences` names the fields) -- "Apply and Restart" (or an encoder restart) applies them;
 *  - `encoderOffline`: no fresh heartbeat; the saved settings apply when the encoder starts.
 */
export const StreamApplyStateSchema = z.enum(["applied", "notApplied", "encoderOffline"]);
export type StreamApplyState = z.infer<typeof StreamApplyStateSchema>;

export const StreamApplyStatusSchema = z.object({
  state: StreamApplyStateSchema,
  /** What the encoder runs (null while it is offline, or for an encoder that predates the report). */
  running: StreamPipelineSettingsSchema.nullable(),
  differences: z.array(z.string()),
  /**
   * Why the running output is not what was asked for, or why it is unhealthy, as the encoder reports it: e.g. it
   * refused Icecast mode (no ICECAST_SOURCE_PASSWORD) and runs HLS, or the Icecast push keeps failing. Null when fine.
   */
  outputError: z.string().nullable(),
});
export type StreamApplyStatusDTO = z.infer<typeof StreamApplyStatusSchema>;

/**
 * `POST /settings/stream/apply`: the outcome of asking the encoder to apply the saved settings now.
 *  - `applied`: the encoder runs them (HTTP 200);
 *  - `pending`: the encoder is not running; they apply when it starts (HTTP 202);
 *  - `failed`: the encoder refused or the new output did not come up, or it did not answer in time (HTTP 502/504);
 *    `message` says why and what runs now.
 */
export const ApplyStreamSettingsResultSchema = z.enum(["applied", "pending", "failed"]);
export type ApplyStreamSettingsResult = z.infer<typeof ApplyStreamSettingsResultSchema>;

export const ApplyStreamSettingsResponseSchema = z.object({
  result: ApplyStreamSettingsResultSchema,
  message: z.string(),
});
export type ApplyStreamSettingsResponseDTO = z.infer<typeof ApplyStreamSettingsResponseSchema>;

/**
 * What `GET`/`PATCH /settings/stream` answer: the settings plus whether the Icecast output can be chosen at all
 * (the api has the Icecast admin password; the encoder separately needs the source password) and the public base
 * URL. Read-only -- never part of a request. The encoder's `/internal/stream-settings` answer is the plain StreamSettingsSchema.
 */
export const StreamSettingsResponseSchema = StreamSettingsSchema.extend({
  icecastAvailable: z.boolean(),
  // The station's public address (PUBLIC_BASE_URL, no trailing slash), so the panel can show the absolute listener
  // URLs of the saved mode (buildPublicStream() in public-stream.ts). Optional: a pre-0.6 api does not send it.
  publicBaseUrl: z.string().optional(),
  // Whether the saved settings are running (v0.6.0 "Apply and Restart"). Optional: a pre-0.6 api does not send it.
  apply: StreamApplyStatusSchema.optional(),
});
export type StreamSettingsResponseDTO = z.infer<typeof StreamSettingsResponseSchema>;

function refineStreamSettings(
  data: {
    outputMode?: StreamOutputMode;
    codec: StreamCodec;
    lowBitrateKbps: number;
    highBitrateKbps: number;
    lowLatencyEnabled: boolean;
  },
  ctx: z.RefinementCtx,
): void {
  if (data.highBitrateKbps < data.lowBitrateKbps) {
    ctx.addIssue({
      code: "custom",
      message: "highBitrateKbps must be greater than or equal to lowBitrateKbps",
      path: ["highBitrateKbps"],
    });
  }
  // Low-latency mode packages audio as fragmented MP4 (CMAF) for real
  // EXT-X-PART/PRELOAD-HINT support (see llHlsEncoder.ts) -- MP3-in-fMP4
  // isn't part of Apple's HLS authoring spec and isn't a combination any
  // mainstream player reliably supports, unlike AAC-in-fMP4. Only an HLS
  // concern: in Icecast mode the (kept, unused) LL flag must not block MP3.
  // A request without outputMode comes from a pre-0.6 client, which only knew HLS.
  if ((data.outputMode ?? "HLS") === "HLS" && data.lowLatencyEnabled && data.codec === "MP3") {
    ctx.addIssue({
      code: "custom",
      message: "Low Latency HLS requires the AAC codec (MP3-in-fMP4 isn't a supported HLS combination)",
      path: ["lowLatencyEnabled"],
    });
  }
}

export const UpdateStreamSettingsRequestSchema = z
  .object({
    // Optional, not defaulted: a client that predates the output switch (an old panel tab still open during an
    // upgrade) leaves the saved mode as it is instead of silently switching the station back to HLS.
    outputMode: StreamOutputModeSchema.optional(),
    codec: StreamCodecSchema,
    lowBitrateKbps: z.number().int().min(32).max(320),
    highBitrateKbps: z.number().int().min(32).max(320),
    segmentSeconds: z.number().int().min(1).max(30),
    segmentCount: z.number().int().min(3).max(30),
    lowLatencyEnabled: z.boolean(),
  })
  .superRefine(refineStreamSettings);
export type UpdateStreamSettingsRequestDTO = z.infer<typeof UpdateStreamSettingsRequestSchema>;
