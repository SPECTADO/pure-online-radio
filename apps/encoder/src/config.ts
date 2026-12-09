import { z } from "zod";

/**
 * zod-validated process environment. Fails fast (throws) at boot if a
 * required var is missing, rather than limping along with `undefined` and
 * failing confusingly later inside an ffmpeg spawn or a NATS auth handshake.
 */
const EnvSchema = z.object({
  NODE_ENV: z.string().default("development"),
  LOG_LEVEL: z.string().default("info"),

  // --- NATS ---
  NATS_URL: z.string().min(1).default("nats://nats:4222"),
  NATS_USER: z.string().min(1).default("encoder"),
  NATS_PASSWORD: z.string().min(1, "NATS_PASSWORD is required"),

  // --- API callback (GET /internal/playback/next) ---
  API_CALLBACK_URL: z.string().url().default("http://api:3000/internal"),
  API_CALLBACK_TOKEN: z.string().min(1, "API_CALLBACK_TOKEN is required"),
  API_TIMEOUT_MS: z.coerce.number().int().positive().default(3_000),

  // --- HLS output ---
  HLS_OUTPUT_DIR: z.string().min(1).default("/data/hls"),

  // --- PCM bus FIFOs: one per output (v0.7.0), each read by that output's ffmpeg only ---
  PCM_HLS_FIFO_PATH: z.string().min(1).default("/run/encoder/pcm/hls.fifo"),
  PCM_ICECAST_FIFO_PATH: z.string().min(1).default("/run/encoder/pcm/icecast.fifo"),

  // --- container healthcheck: touched while the encoder is healthy (health/healthFile.ts) ---
  HEALTH_FILE: z.string().min(1).default("/run/encoder/healthy"),

  // --- status ---
  HEARTBEAT_INTERVAL_MS: z.coerce.number().int().positive().default(5_000),

  // --- live mic websocket ---
  LIVE_MIC_WS_PORT: z.coerce.number().int().positive().default(8080),

  // --- Icecast output (v0.6.0, README "Icecast output") ---
  // The bundled Icecast on the `edge` network; the source user is fixed (`source`) by its config template.
  ICECAST_HOST: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(1).default("icecast")),
  ICECAST_PORT: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().positive().default(8000)),
  // Optional: without it the encoder refuses the Icecast output (reports why) and runs the other output only.
  ICECAST_SOURCE_PASSWORD: z.preprocess((v) => (v === "" ? undefined : v), z.string().optional()),
});

export interface EncoderConfig {
  nodeEnv: string;
  logLevel: string;
  natsUrl: string;
  natsUser: string;
  natsPassword: string;
  apiCallbackUrl: string;
  apiCallbackToken: string;
  apiTimeoutMs: number;
  hlsOutputDir: string;
  /**
   * The mixer writes every PCM frame to one FIFO per output (core/pcmFanOut.ts), so each output's ffmpeg has its own
   * reader end and stopping, restarting or stalling one output never touches the other.
   */
  pcmFifoPaths: { hls: string; icecast: string };
  healthFile: string;
  heartbeatIntervalMs: number;
  liveMicWsPort: number;
  icecast: {
    host: string;
    port: number;
    /** null = not configured: the Icecast output is refused. Never logged (see ffmpegProcess.ts redactArgs). */
    sourcePassword: string | null;
  };
}

/**
 * Parses and validates `process.env` (or an injected object, handy for
 * tests). Throws a readable error listing every invalid/missing var.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): EncoderConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`).join("\n");
    throw new Error(`Invalid encoder environment configuration:\n${issues}`);
  }

  const data = parsed.data;
  // The values .env.example ships are public: with the callback token anyone who reaches the api's /internal
  // routes can act as the encoder. Never run a production encoder with them.
  const placeholders = (["NATS_PASSWORD", "API_CALLBACK_TOKEN", "ICECAST_SOURCE_PASSWORD"] as const).filter((name) =>
    /^change-?me/i.test((data[name] ?? "").trim()),
  );
  if (placeholders.length > 0 && data.NODE_ENV === "production") {
    throw new Error(
      `Refusing to start with insecure secrets: ${placeholders.join(", ")} still ${placeholders.length > 1 ? "are" : "is"} the placeholder from .env.example (set random values in .env)`,
    );
  }
  return {
    nodeEnv: data.NODE_ENV,
    logLevel: data.LOG_LEVEL,
    natsUrl: data.NATS_URL,
    natsUser: data.NATS_USER,
    natsPassword: data.NATS_PASSWORD,
    apiCallbackUrl: data.API_CALLBACK_URL,
    apiCallbackToken: data.API_CALLBACK_TOKEN,
    apiTimeoutMs: data.API_TIMEOUT_MS,
    hlsOutputDir: data.HLS_OUTPUT_DIR,
    pcmFifoPaths: { hls: data.PCM_HLS_FIFO_PATH, icecast: data.PCM_ICECAST_FIFO_PATH },
    healthFile: data.HEALTH_FILE,
    heartbeatIntervalMs: data.HEARTBEAT_INTERVAL_MS,
    liveMicWsPort: data.LIVE_MIC_WS_PORT,
    icecast: {
      host: data.ICECAST_HOST,
      port: data.ICECAST_PORT,
      sourcePassword: data.ICECAST_SOURCE_PASSWORD ?? null,
    },
  };
}
