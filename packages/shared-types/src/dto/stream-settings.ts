import { z } from "zod";

export const StreamCodecSchema = z.enum(["AAC", "MP3"]);
export type StreamCodec = z.infer<typeof StreamCodecSchema>;

/**
 * The two outputs (v0.7.0, docs/briefs/v0.7.0-hls-and-icecast-together.md, ADR-0026): HLS (standard or LL-HLS) and
 * the two Icecast mounts. Independent since 0.7.0 -- each has its own Enabled flag, codec and bitrates, and both,
 * one or none may run. This enum names an output where a single value is needed (`GET /public/stream`'s
 * `preferred`, a listener reading's source); the settings, heartbeat and apply status use the lowercase group
 * keys of StreamOutputKey instead.
 */
export const StreamOutputSchema = z.enum(["HLS", "ICECAST"]);
export type StreamOutput = z.infer<typeof StreamOutputSchema>;

/** The key of each output's group in the settings, the heartbeat (`outputs`), the apply status and the reload ack. */
export const STREAM_OUTPUT_KEYS = ["hls", "icecast"] as const;
export type StreamOutputKey = (typeof STREAM_OUTPUT_KEYS)[number];

/** Display name of each output, for messages built from a StreamOutputKey. */
export const STREAM_OUTPUT_LABELS = { hls: "HLS", icecast: "Icecast" } as const satisfies Record<StreamOutputKey, string>;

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


// --- the settings of each output ---

/**
 * What the HLS pipeline is built from. Used by both HLS pipelines: ffmpeg's -hls_time/-hls_list_size in standard
 * mode, GPAC's segdur/tsb in low-latency mode (see masterEncoder.ts / llHlsEncoder.ts) -- segmentSeconds *
 * segmentCount is the live-edge/time-shift (DVR) window either way. Low-latency mode additionally derives a much
 * shorter internal LL-HLS "part" duration from segmentSeconds; that part duration isn't separately configurable.
 */
export const HlsPipelineSettingsSchema = z.object({
  codec: StreamCodecSchema,
  lowBitrateKbps: z.number().int().positive(),
  highBitrateKbps: z.number().int().positive(),
  segmentSeconds: z.number().int().positive(),
  segmentCount: z.number().int().positive(),
  lowLatencyEnabled: z.boolean(),
});
export type HlsPipelineSettings = z.infer<typeof HlsPipelineSettingsSchema>;

/** What the Icecast push is built from: one codec, one bitrate per mount (`/low`, `/high`). */
export const IcecastPipelineSettingsSchema = z.object({
  codec: StreamCodecSchema,
  lowBitrateKbps: z.number().int().positive(),
  highBitrateKbps: z.number().int().positive(),
});
export type IcecastPipelineSettings = z.infer<typeof IcecastPipelineSettingsSchema>;

/** The pipeline settings type of each output, by its key. */
export interface StreamPipelineSettingsByOutput {
  hls: HlsPipelineSettings;
  icecast: IcecastPipelineSettings;
}

/** The saved HLS output: on/off plus its pipeline settings (kept while it is off). */
export const HlsOutputSettingsSchema = HlsPipelineSettingsSchema.extend({ enabled: z.boolean() });
export type HlsOutputSettings = z.infer<typeof HlsOutputSettingsSchema>;

/** The saved Icecast output: on/off plus its pipeline settings (kept while it is off). */
export const IcecastOutputSettingsSchema = IcecastPipelineSettingsSchema.extend({ enabled: z.boolean() });
export type IcecastOutputSettings = z.infer<typeof IcecastOutputSettingsSchema>;

/** Both saved outputs, without the row's metadata. */
export interface StreamOutputsSettings {
  hls: HlsOutputSettings;
  icecast: IcecastOutputSettings;
}

/** The pipeline fields of an output's saved settings (drops `enabled`). */
export function toHlsPipelineSettings(settings: HlsPipelineSettings): HlsPipelineSettings {
  return {
    codec: settings.codec,
    lowBitrateKbps: settings.lowBitrateKbps,
    highBitrateKbps: settings.highBitrateKbps,
    segmentSeconds: settings.segmentSeconds,
    segmentCount: settings.segmentCount,
    lowLatencyEnabled: settings.lowLatencyEnabled,
  };
}

export function toIcecastPipelineSettings(settings: IcecastPipelineSettings): IcecastPipelineSettings {
  return { codec: settings.codec, lowBitrateKbps: settings.lowBitrateKbps, highBitrateKbps: settings.highBitrateKbps };
}

// --- upgrade compatibility with the 0.6 shape ---

const LEGACY_HLS_FIELDS = ["codec", "lowBitrateKbps", "highBitrateKbps", "segmentSeconds", "segmentCount", "lowLatencyEnabled"] as const;
const LEGACY_SHARED_FIELDS = ["codec", "lowBitrateKbps", "highBitrateKbps"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (key in source) out[key] = source[key];
  return out;
}

/**
 * A 0.6 settings object (`outputMode` + flat codec/bitrates/segment fields, no `hls`/`icecast` groups) in the 0.7
 * shape: the mode becomes the two Enabled flags and the shared codec/bitrates are copied to both outputs -- the same
 * mapping as the 0.7.0 database migration. Anything else is returned unchanged. Lets a 0.7 encoder read a 0.6 api's
 * `/internal/stream-settings` answer (and a 0.7 panel a 0.6 api's `GET /settings/stream`) during an upgrade.
 */
export function upgradeLegacyStreamSettings(value: unknown): unknown {
  if (!isRecord(value) || "hls" in value || "icecast" in value || !("codec" in value)) return value;
  const icecastMode = value.outputMode === "ICECAST";
  const { outputMode: _mode, ...rest } = value;
  for (const key of LEGACY_HLS_FIELDS) delete rest[key];
  return {
    ...rest,
    hls: { enabled: !icecastMode, ...pick(value, LEGACY_HLS_FIELDS) },
    icecast: { enabled: icecastMode, ...pick(value, LEGACY_SHARED_FIELDS) },
  };
}

/**
 * The 0.6 flat projection of 0.7 settings, sent next to the groups in the api's `/internal/stream-settings` answer
 * so a 0.6 encoder (which strips the unknown groups) keeps running during an upgrade: the output it can run (HLS if
 * on, else Icecast if on, else HLS) with that output's codec and bitrates, and HLS's segment fields.
 */
export function toLegacyStreamSettings(settings: StreamOutputsSettings): {
  outputMode: StreamOutput;
  codec: StreamCodec;
  lowBitrateKbps: number;
  highBitrateKbps: number;
  segmentSeconds: number;
  segmentCount: number;
  lowLatencyEnabled: boolean;
} {
  const icecastOnly = !settings.hls.enabled && settings.icecast.enabled;
  const shared = icecastOnly ? settings.icecast : settings.hls;
  return {
    outputMode: icecastOnly ? "ICECAST" : "HLS",
    codec: shared.codec,
    lowBitrateKbps: shared.lowBitrateKbps,
    highBitrateKbps: shared.highBitrateKbps,
    segmentSeconds: settings.hls.segmentSeconds,
    segmentCount: settings.hls.segmentCount,
    lowLatencyEnabled: settings.hls.lowLatencyEnabled,
  };
}

// --- the saved settings on the wire ---

const StreamSettingsObjectSchema = z.object({
  hls: HlsOutputSettingsSchema,
  icecast: IcecastOutputSettingsSchema,
  updatedAt: z.string().datetime(),
});

/**
 * The saved stream settings (v0.7.0): `{ hls: { enabled, codec, lowBitrateKbps, highBitrateKbps, segmentSeconds,
 * segmentCount, lowLatencyEnabled }, icecast: { enabled, codec, lowBitrateKbps, highBitrateKbps }, updatedAt }`.
 * The encoder reads this from `/internal/stream-settings`. A 0.6 answer (flat, with `outputMode`) is upgraded
 * first (upgradeLegacyStreamSettings); unknown fields -- e.g. the 0.6 projection the api adds for old encoders, or
 * the panel-only fields of the response -- are stripped.
 */
export const StreamSettingsSchema = z.preprocess(upgradeLegacyStreamSettings, StreamSettingsObjectSchema);
export type StreamSettingsDTO = z.infer<typeof StreamSettingsSchema>;

// --- what runs vs. what is saved ("Apply and Restart") ---

const HLS_DIFFERENCE_FIELDS = [
  "codec",
  "lowBitrateKbps",
  "highBitrateKbps",
  "segmentSeconds",
  "segmentCount",
  "lowLatencyEnabled",
] as const satisfies readonly (keyof HlsPipelineSettings)[];
const ICECAST_DIFFERENCE_FIELDS = ["codec", "lowBitrateKbps", "highBitrateKbps"] as const satisfies readonly (keyof IcecastPipelineSettings)[];

/**
 * Which fields of one saved output the running one does not have -- empty = nothing to apply for it. `running` is
 * the pipeline settings the encoder reports for that output, or null when it does not run it.
 *  - saved on, not running (or the reverse): `["enabled"]`;
 *  - both off: `[]` (the kept settings of a disabled output change nothing that runs);
 *  - both on: the pipeline fields that differ.
 * Deliberately not based on `updatedAt`: an output the encoder refused (Icecast without its source password) runs
 * nothing while the timestamps match.
 */
export function outputPipelineDifferences<K extends StreamOutputKey>(
  output: K,
  wanted: StreamPipelineSettingsByOutput[K] & { enabled: boolean },
  running: StreamPipelineSettingsByOutput[K] | null,
): string[] {
  if (wanted.enabled !== (running !== null)) return ["enabled"];
  if (!running) return [];
  const fields: readonly string[] = output === "hls" ? HLS_DIFFERENCE_FIELDS : ICECAST_DIFFERENCE_FIELDS;
  const w = wanted as unknown as Record<string, unknown>;
  const r = running as unknown as Record<string, unknown>;
  return fields.filter((field) => w[field] !== r[field]);
}

/** outputPipelineDifferences for both outputs: what "Apply and Restart" would start, stop or restart. */
export function streamPipelineDifferences(
  wanted: StreamOutputsSettings,
  running: { hls: HlsPipelineSettings | null; icecast: IcecastPipelineSettings | null },
): Record<StreamOutputKey, string[]> {
  return {
    hls: outputPipelineDifferences("hls", wanted.hls, running.hls),
    icecast: outputPipelineDifferences("icecast", wanted.icecast, running.icecast),
  };
}

/**
 * Whether the saved stream settings are what the encoder runs (part of `GET`/`PATCH /settings/stream`):
 *  - `applied`: the running pipeline matches the saved one;
 *  - `notApplied`: it differs (`differences` names the fields) -- "Apply and Restart" (or an encoder restart) applies them;
 *  - `encoderOffline`: no fresh heartbeat; the saved settings apply when the encoder starts.
 */
export const StreamApplyStateSchema = z.enum(["applied", "notApplied", "encoderOffline"]);
export type StreamApplyState = z.infer<typeof StreamApplyStateSchema>;

function outputApplyStatusSchema<T extends z.ZodTypeAny>(pipeline: T) {
  return z.object({
    /** This output alone: `applied` when it runs as saved (or is off and saved off). */
    state: StreamApplyStateSchema,
    /** What the encoder runs for this output; null when it does not run it, or the encoder is offline. */
    running: pipeline.nullable(),
    /** The saved fields the running output does not have (outputPipelineDifferences); `enabled` = start or stop. */
    differences: z.array(z.string()),
    /**
     * Why this output is not running as asked, or why it is unhealthy, as the encoder reports it: e.g. it refused
     * Icecast (no ICECAST_SOURCE_PASSWORD) or the Icecast push keeps failing. Null when fine.
     */
    error: z.string().nullable(),
  });
}

export const HlsApplyStatusSchema = outputApplyStatusSchema(HlsPipelineSettingsSchema);
export type HlsApplyStatusDTO = z.infer<typeof HlsApplyStatusSchema>;
export const IcecastApplyStatusSchema = outputApplyStatusSchema(IcecastPipelineSettingsSchema);
export type IcecastApplyStatusDTO = z.infer<typeof IcecastApplyStatusSchema>;

/**
 * Per output and overall: `state` is `notApplied` when either output differs, `encoderOffline` without a fresh
 * heartbeat (then both outputs are `encoderOffline` too, with no running settings).
 */
export const StreamApplyStatusSchema = z.object({
  state: StreamApplyStateSchema,
  hls: HlsApplyStatusSchema,
  icecast: IcecastApplyStatusSchema,
});
export type StreamApplyStatusDTO = z.infer<typeof StreamApplyStatusSchema>;

/**
 * `POST /settings/stream/apply`: the outcome of asking the encoder to apply the saved settings now.
 *  - `applied`: the encoder runs them (HTTP 200);
 *  - `pending`: the encoder is not running; they apply when it starts (HTTP 202);
 *  - `failed`: the encoder refused an output or one did not come up, or it did not answer in time (HTTP 502/504);
 *    `message` says why and what runs now.
 * `outputs` is the encoder's per-output outcome (OutputReloadResult in the reload ack) when it answered; absent for
 * `pending`, a timeout, or an encoder that predates the per-output ack.
 */
export const ApplyStreamSettingsResultSchema = z.enum(["applied", "pending", "failed"]);
export type ApplyStreamSettingsResult = z.infer<typeof ApplyStreamSettingsResultSchema>;

/**
 * What the reload did to one output: `unchanged` (it already ran as saved, or is off and stays off), `started`,
 * `stopped` or `restarted` (its settings changed). `ok` is false when the output could not be brought to the saved
 * state (`error` says why); the other output's outcome is independent.
 */
export const OutputReloadActionSchema = z.enum(["unchanged", "started", "stopped", "restarted"]);
export type OutputReloadAction = z.infer<typeof OutputReloadActionSchema>;

export const OutputReloadResultSchema = z.object({
  action: OutputReloadActionSchema,
  ok: z.boolean(),
  error: z.string().nullable(),
});
export type OutputReloadResult = z.infer<typeof OutputReloadResultSchema>;

/** One OutputReloadResult per output. */
export const OutputReloadResultsSchema = z.object({ hls: OutputReloadResultSchema, icecast: OutputReloadResultSchema });
export type OutputReloadResults = z.infer<typeof OutputReloadResultsSchema>;

export const ApplyStreamSettingsResponseSchema = z.object({
  result: ApplyStreamSettingsResultSchema,
  message: z.string(),
  outputs: OutputReloadResultsSchema.optional(),
});
export type ApplyStreamSettingsResponseDTO = z.infer<typeof ApplyStreamSettingsResponseSchema>;

/**
 * What `GET`/`PATCH /settings/stream` answer: the settings plus whether the Icecast output can be enabled at all
 * (the api has the Icecast admin password; the encoder separately needs the source password) and the public base
 * URL. Read-only -- never part of a request. The encoder's `/internal/stream-settings` answer is the plain
 * StreamSettingsSchema. A 0.6 answer is upgraded the same way as StreamSettingsSchema (its 0.6 `apply` block no
 * longer matches and is dropped, so the panel shows the apply state as unknown until the api is upgraded).
 */
export const StreamSettingsResponseSchema = z.preprocess(
  (value) => {
    const upgraded = upgradeLegacyStreamSettings(value);
    if (upgraded !== value && isRecord(upgraded)) {
      const { apply: _apply, ...rest } = upgraded;
      return rest;
    }
    return upgraded;
  },
  StreamSettingsObjectSchema.extend({
    icecastAvailable: z.boolean(),
    // The station's public address (PUBLIC_BASE_URL, no trailing slash), so the panel can show the absolute
    // listener URLs of the enabled outputs (buildPublicStream() in public-stream.ts). Optional: a pre-0.6 api does
    // not send it.
    publicBaseUrl: z.string().optional(),
    // Whether the saved settings are running, per output. Optional: a pre-0.6 api does not send it.
    apply: StreamApplyStatusSchema.optional(),
  }),
);
export type StreamSettingsResponseDTO = z.infer<typeof StreamSettingsResponseSchema>;

// --- validation and the update request ---

/** One reason a combination of output settings cannot be saved; `path` as in a Zod issue (e.g. `["hls", "lowLatencyEnabled"]`). */
export interface StreamSettingsIssue {
  path: (string | number)[];
  message: string;
}

/**
 * The cross-field rules of the saved settings, checked on the merged result of an update (the api merges a request
 * into the saved row first, so a partial request is checked against what will be stored):
 *  - per output, highBitrateKbps >= lowBitrateKbps (always, so a disabled output can be switched on as it is);
 *  - HLS with Low-Latency needs AAC -- only while HLS is enabled. Low-latency mode packages audio as fragmented MP4
 *    (CMAF) for real EXT-X-PART/PRELOAD-HINT support (see llHlsEncoder.ts); MP3-in-fMP4 isn't part of Apple's HLS
 *    authoring spec and isn't a combination any mainstream player reliably supports, unlike AAC-in-fMP4. A disabled
 *    HLS output may keep MP3 + the LL flag: a 0.6 Icecast-mode row migrates to exactly that.
 * Whether Icecast may be enabled at all (its secrets) is the api's check, not part of this.
 * Both outputs off is valid: the programme keeps running and nothing is sent out.
 */
export function streamSettingsIssues(settings: StreamOutputsSettings): StreamSettingsIssue[] {
  const issues: StreamSettingsIssue[] = [];
  for (const key of STREAM_OUTPUT_KEYS) {
    if (settings[key].highBitrateKbps < settings[key].lowBitrateKbps) {
      issues.push({
        path: [key, "highBitrateKbps"],
        message: "highBitrateKbps must be greater than or equal to lowBitrateKbps",
      });
    }
  }
  if (settings.hls.enabled && settings.hls.lowLatencyEnabled && settings.hls.codec === "MP3") {
    issues.push({
      path: ["hls", "lowLatencyEnabled"],
      message: "Low Latency HLS requires the AAC codec (MP3-in-fMP4 isn't a supported HLS combination)",
    });
  }
  return issues;
}

const BitrateSchema = z.number().int().min(32).max(320);

/**
 * `PATCH /settings/stream` body (v0.7.0): `{ hls?: {...}, icecast?: {...} }`, each group and each field optional --
 * an absent group or field keeps its saved value. The panel sends both groups in full. Ranges are checked here; the
 * cross-field rules (streamSettingsIssues) on the merged result, by the api (mergeStreamSettingsUpdate).
 *
 * A 0.6 body (flat fields with an optional `outputMode`, from a panel tab left open during an upgrade) is upgraded
 * first: without `outputMode` (a pre-0.6 client) the flat fields are HLS's and both Enabled flags stay as saved;
 * `HLS` also switches HLS on and Icecast off; `ICECAST` switches Icecast on with the flat codec/bitrates and HLS
 * off (keeping HLS's codec/bitrates, taking its segment/LL fields).
 */
export const UpdateStreamSettingsRequestSchema = z.preprocess(
  (value) => {
    if (!isRecord(value) || "hls" in value || "icecast" in value || !("codec" in value)) return value;
    if (value.outputMode === "ICECAST") {
      return {
        hls: { enabled: false, ...pick(value, ["segmentSeconds", "segmentCount", "lowLatencyEnabled"]) },
        icecast: { enabled: true, ...pick(value, LEGACY_SHARED_FIELDS) },
      };
    }
    const hls = pick(value, LEGACY_HLS_FIELDS);
    if (value.outputMode === "HLS") return { hls: { ...hls, enabled: true }, icecast: { enabled: false } };
    return { hls };
  },
  z
    .object({
      hls: z
        .object({
          enabled: z.boolean(),
          codec: StreamCodecSchema,
          lowBitrateKbps: BitrateSchema,
          highBitrateKbps: BitrateSchema,
          segmentSeconds: z.number().int().min(1).max(30),
          segmentCount: z.number().int().min(3).max(30),
          lowLatencyEnabled: z.boolean(),
        })
        .partial()
        .optional(),
      icecast: z
        .object({
          enabled: z.boolean(),
          codec: StreamCodecSchema,
          lowBitrateKbps: BitrateSchema,
          highBitrateKbps: BitrateSchema,
        })
        .partial()
        .optional(),
    }),
);
export type UpdateStreamSettingsRequestDTO = z.infer<typeof UpdateStreamSettingsRequestSchema>;

/** The saved settings with an update request applied (absent groups/fields keep their saved value). */
export function mergeStreamSettingsUpdate(
  saved: StreamOutputsSettings,
  update: UpdateStreamSettingsRequestDTO,
): StreamOutputsSettings {
  return {
    hls: { ...saved.hls, ...stripUndefined(update.hls) },
    icecast: { ...saved.icecast, ...stripUndefined(update.icecast) },
  };
}

function stripUndefined<T extends object>(value: T | undefined): Partial<T> {
  if (!value) return {};
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
