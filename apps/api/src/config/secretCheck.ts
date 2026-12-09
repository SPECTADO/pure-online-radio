/**
 * Refuses the values `.env.example` ships ("change-me", "change-me-to-a-long-random-string"). They are public:
 * with the published JWT_SECRET anyone can sign a session token for the admin, with the published
 * ENCODER_CALLBACK_TOKEN anyone who reaches /internal can drive the encoder-only routes. deploy/install.sh
 * generates random values; this covers an install built from the repository with a copied `.env.example`.
 */
export const MIN_JWT_SECRET_LENGTH = 32;

export function isPlaceholderSecret(value: string): boolean {
  return /^change-?me/i.test(value.trim());
}

export interface SecretEnv {
  JWT_SECRET: string;
  ENCODER_CALLBACK_TOKEN: string;
  API_NATS_PASSWORD: string;
  CONTROL_PANEL_NATS_PASSWORD: string;
  /** The passwords of the services behind the api (0.8.1). Optional so an unset one is simply not checked. */
  DATABASE_URL?: string;
  REDIS_URL?: string;
  S3_SECRET_ACCESS_KEY?: string;
  ICECAST_ADMIN_PASSWORD?: string;
}

/** The password inside a connection URL (`scheme://user:password@host`), or null. Never throws. */
export function urlPassword(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const password = new URL(url).password;
    return password ? decodeURIComponent(password) : null;
  } catch {
    return null;
  }
}

/**
 * Whether PUBLIC_BASE_URL is a development address: localhost, a loopback or private address, a name without a dot, or a
 * `.local`/`.localhost`/`.test`/`.internal`/`.lan`/`.home.arpa` name. Anything else is treated as a real installation whatever NODE_ENV says (0.8.1):
 * the plain docker-compose.yml passes NODE_ENV from `.env`, whose example value is `development`, so a station
 * put on the internet from a copied `.env.example` used to start with the published secrets and only a warning.
 */
export function isLocalBaseUrl(publicBaseUrl: string): boolean {
  const raw = publicBaseUrl.trim();
  // Unset (compose passes an empty string) means the default, http://localhost.
  if (raw === "") return true;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`).hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
  } catch {
    return false;
  }
  // A name without a dot (a machine on the LAN, a compose service) cannot be a public address.
  if (host !== "" && !host.includes(".") && !host.includes(":")) return true;
  if (/\.(?:localhost|local|test|internal|lan|home\.arpa)$/.test(host)) return true;
  if (host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT range (Tailscale)
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

/** One line per secret that must not go to production as it is; empty when all are fine. */
export function weakSecretProblems(env: SecretEnv): string[] {
  const problems: string[] = [];
  for (const name of ["JWT_SECRET", "ENCODER_CALLBACK_TOKEN", "API_NATS_PASSWORD", "CONTROL_PANEL_NATS_PASSWORD"] as const) {
    if (isPlaceholderSecret(env[name])) problems.push(`${name} is still the placeholder from .env.example`);
  }
  if (!isPlaceholderSecret(env.JWT_SECRET) && env.JWT_SECRET.length < MIN_JWT_SECRET_LENGTH) {
    problems.push(`JWT_SECRET is shorter than ${MIN_JWT_SECRET_LENGTH} characters`);
  }
  const servicePasswords: Array<[string, string | null | undefined]> = [
    ["the Postgres password in DATABASE_URL (POSTGRES_PASSWORD)", urlPassword(env.DATABASE_URL)],
    ["the Redis password in REDIS_URL (REDIS_PASSWORD)", urlPassword(env.REDIS_URL)],
    ["S3_SECRET_ACCESS_KEY", env.S3_SECRET_ACCESS_KEY],
    ["ICECAST_ADMIN_PASSWORD", env.ICECAST_ADMIN_PASSWORD],
  ];
  for (const [name, value] of servicePasswords) {
    if (value && isPlaceholderSecret(value)) problems.push(`${name} is still the placeholder from .env.example`);
  }
  return problems;
}
