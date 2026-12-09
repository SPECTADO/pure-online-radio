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
  return problems;
}
