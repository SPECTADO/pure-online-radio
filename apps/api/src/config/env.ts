import { trimTrailingSlashes } from "@spectado/shared-types";
import { z } from "zod";
import { parseAllowedOrigins } from "../middleware/cors.js";
import { isLocalBaseUrl, weakSecretProblems } from "./secretCheck.js";

/**
 * Zod-validated process.env -> typed config object. Fails fast (with a clear,
 * itemized error) if a required variable is missing, instead of surfacing a
 * confusing crash later at first use.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),

  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),

  REDIS_URL: z.string().min(1, "REDIS_URL is required"),
  REDIS_PASSWORD: z.string().optional(),

  S3_ENDPOINT: z.string().min(1, "S3_ENDPOINT is required"),
  S3_BUCKET: z.string().min(1, "S3_BUCKET is required"),
  // Garage's default region is "garage"; compose passes "" for an unset var, so fall back to it.
  S3_REGION: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(1).default("garage")),
  S3_ACCESS_KEY_ID: z.string().min(1, "S3_ACCESS_KEY_ID is required"),
  S3_SECRET_ACCESS_KEY: z.string().min(1, "S3_SECRET_ACCESS_KEY is required"),
  // Not z.coerce.boolean(): that's Boolean(string), so "false" would mean true. Empty (what
  // compose passes for an unset `${S3_FORCE_PATH_STYLE}`) falls back to the default.
  S3_FORCE_PATH_STYLE: z.preprocess((v) => (v === "" ? undefined : v), z.stringbool().default(true)),

  // MusicBrainz's API etiquette asks for a descriptive User-Agent identifying
  // the application (and ideally a contact URL) -- see
  // modules/library/metadataProviders/musicBrainzProvider.ts.
  MUSICBRAINZ_USER_AGENT: z.string().default("SpectadoRadio/0.1 (self-hosted; no contact url configured)"),

  // Not in .env.example; inside docker-compose the encoder/api reach NATS via
  // the service name on the compose network.
  NATS_URL: z.string().default("nats://nats:4222"),
  NATS_USER: z.string().default("api"),
  API_NATS_PASSWORD: z.string().min(1, "API_NATS_PASSWORD is required"),

  // v1 shared, static, subscribe-only credential handed to every authenticated
  // manager -- see modules/realtime/realtime.routes.ts for the full rationale.
  // Required like the other secrets (no built-in default: a default is a published password).
  CONTROL_PANEL_NATS_PASSWORD: z.string().min(1, "CONTROL_PANEL_NATS_PASSWORD is required"),

  JWT_SECRET: z.string().min(1, "JWT_SECRET is required"),
  JWT_ACCESS_TTL: z.string().default("15m"),
  JWT_REFRESH_TTL: z.string().default("7d"),

  ENCODER_CALLBACK_TOKEN: z.string().min(1, "ENCODER_CALLBACK_TOKEN is required"),

  PUBLIC_BASE_URL: z.string().default("http://localhost"),

  // Overrides the auth cookies' Secure flag, which otherwise follows PUBLIC_BASE_URL's scheme
  // (see `cookieSecure` below). Empty = unset.
  COOKIE_SECURE: z.preprocess((v) => (v === "" ? undefined : v), z.stringbool().optional()),

  // Other origins that may call the non-public api with the manager's cookies (middleware/cors.ts): exact
  // origins, comma-separated. Empty (the default) = none; the panel and the player are same-origin and need none.
  CORS_ALLOWED_ORIGINS: z.string().optional().transform((value, ctx) => {
    try {
      return parseAllowedOrigins(value);
    } catch (err) {
      ctx.addIssue({ code: "custom", message: (err as Error).message });
      return z.NEVER;
    }
  }),

  // Podcast feeds / cover images / the episode audio proxy are fetched by the api, which sits on the
  // internal `data` network (Postgres/Redis/Garage/NATS) -- so by default every URL that resolves to a
  // private/loopback/link-local address is refused (lib/safeFetch.ts). "true" allows feeds hosted on
  // the LAN. Not z.coerce.boolean() (see S3_FORCE_PATH_STYLE).
  PODCAST_ALLOW_PRIVATE_NETWORKS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  ),

  // The same for relay URLs, which the ENCODER opens (modules/externalStreams/relayUrl.ts): "true" allows a
  // relay source on the LAN. A switch of its own, so relaying a studio encoder on the LAN does not also let every
  // podcast feed reach the internal network.
  RELAY_ALLOW_PRIVATE_NETWORKS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  ),

  // This api's base URL as the ENCODER reaches it (Compose service name). Podcast episodes go on air
  // through the api's guarded stream proxy at <this>/internal/podcast-episodes/:id/stream (ADR-0010), so
  // the encoder never fetches a feed-supplied URL itself. Only change it if the api service is renamed.
  INTERNAL_API_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().default("http://api:3000")),

  // The bundled Icecast (v0.6.0, README "Icecast output"), as this api reaches it over the `edge` network. Compose
  // pins the URL to the service; an empty value falls back to the default like the other optional ones.
  ICECAST_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().default("http://icecast:8000")),
  // The Icecast admin password (user `admin`), for GET /admin/stats. Empty/unset = the Icecast output is not
  // configured: System Status says so and the api never calls Icecast.
  ICECAST_ADMIN_PASSWORD: z.preprocess((v) => (v === "" ? undefined : v), z.string().optional()),
});

function loadEnv() {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    // eslint-disable-next-line no-console
    console.error(`Invalid environment configuration:\n${issues}`);
    process.exit(1);
  }
  // The values .env.example ships are public (config/secretCheck.ts): never start a production api with them.
  const weak = weakSecretProblems(parsed.data);
  if (weak.length > 0) {
    const list = weak.map((line) => `  - ${line}`).join("\n");
    // Production, or any NODE_ENV on an address that is not a development one (secretCheck.isLocalBaseUrl).
    const realInstall = parsed.data.NODE_ENV !== "test" && !isLocalBaseUrl(parsed.data.PUBLIC_BASE_URL);
    if (parsed.data.NODE_ENV === "production" || realInstall) {
      // eslint-disable-next-line no-console
      console.error(
        `Refusing to start with insecure secrets (set random values in .env; this applies in production and whenever PUBLIC_BASE_URL, now "${parsed.data.PUBLIC_BASE_URL}", is not a development address):\n${list}`,
      );
      process.exit(1);
    }
    if (parsed.data.NODE_ENV !== "test") {
      // eslint-disable-next-line no-console
      console.warn(`WARNING: insecure secrets -- fine for local development only, refused in production and on a public PUBLIC_BASE_URL:\n${list}`);
    }
  }
  return parsed.data;
}

const env = loadEnv();

export const config = {
  nodeEnv: env.NODE_ENV,
  isProduction: env.NODE_ENV === "production",
  port: env.PORT,
  publicBaseUrl: env.PUBLIC_BASE_URL,
  corsAllowedOrigins: env.CORS_ALLOWED_ORIGINS,
  // Whether the site is actually served over TLS, not NODE_ENV: a Secure cookie over plain HTTP
  // (a LAN deploy) isn't stored at all by some browsers, and an HTTPS deploy left on
  // NODE_ENV=development must still get Secure cookies.
  cookieSecure: env.COOKIE_SECURE ?? env.PUBLIC_BASE_URL.startsWith("https://"),

  database: {
    url: env.DATABASE_URL,
  },

  redis: {
    url: env.REDIS_URL,
    password: env.REDIS_PASSWORD,
  },

  s3: {
    endpoint: env.S3_ENDPOINT,
    bucket: env.S3_BUCKET,
    region: env.S3_REGION,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
  },

  musicBrainzUserAgent: env.MUSICBRAINZ_USER_AGENT,

  nats: {
    url: env.NATS_URL,
    user: env.NATS_USER,
    password: env.API_NATS_PASSWORD,
  },

  controlPanelNats: {
    user: "control-panel",
    password: env.CONTROL_PANEL_NATS_PASSWORD,
  },

  jwt: {
    secret: env.JWT_SECRET,
    accessTtl: env.JWT_ACCESS_TTL,
    refreshTtl: env.JWT_REFRESH_TTL,
  },

  encoderCallbackToken: env.ENCODER_CALLBACK_TOKEN,

  podcastAllowPrivateNetworks: env.PODCAST_ALLOW_PRIVATE_NETWORKS,
  relayAllowPrivateNetworks: env.RELAY_ALLOW_PRIVATE_NETWORKS,
  internalApiUrl: trimTrailingSlashes(env.INTERNAL_API_URL),

  icecast: {
    url: trimTrailingSlashes(env.ICECAST_URL),
    // Fixed by infra/docker/icecast/'s config template; only the password is configurable.
    adminUser: "admin",
    adminPassword: env.ICECAST_ADMIN_PASSWORD,
  },
} as const;
