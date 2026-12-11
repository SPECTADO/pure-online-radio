import type { ComponentStatusDTO } from "@spectado/shared-types";
import { ApiError } from "./apiClient";

/** The components GET /status reports (apps/api/src/modules/status/status.routes.ts), in its order. */
const COMPONENTS: readonly { key: string; label: string }[] = [
  { key: "api", label: "API" },
  { key: "database", label: "Database (Postgres)" },
  { key: "redis", label: "Redis" },
  { key: "nats", label: "NATS" },
  { key: "storage", label: "Object storage (Garage S3)" },
  { key: "encoder", label: "Encoder" },
  { key: "icecast", label: "Icecast" },
  { key: "webserver", label: "Web server (Caddy)" },
  { key: "control-panel", label: "Control Panel" },
  { key: "player", label: "Web Player" },
];

export interface StatusOutage {
  /** One sentence for the banner above the components. */
  summary: string;
  components: ComponentStatusDTO[];
}

const CANNOT_CHECK = "Can't be checked while the API is not answering";

/**
 * What System Status shows when GET /status itself fails (the panel was already open): the api checks every other
 * component, so without its answer they are unknown, and what the failure tells is drawn instead of the last good
 * (stale, all green) answer.
 * - no HTTP answer at all (fetch threw): the web server, and with it the API, is not reachable from this browser;
 * - 502/503/504: something in front of the API answered for it (Caddy, the dev proxy), the API did not;
 * - any other 5xx: the API runs but fails. Every /status request first checks the login against Postgres and
 *   Redis, so one of them being down is the usual cause: both are shown as possibly down.
 * A 4xx (logged out, no permission) is no outage: null.
 */
export function statusOutage(error: unknown): StatusOutage | null {
  const set = (overrides: Record<string, Pick<ComponentStatusDTO, "health" | "message">>): ComponentStatusDTO[] =>
    COMPONENTS.map(({ key, label }) => ({
      key,
      label,
      uptimeSec: null,
      currentSegment: null,
      ...(overrides[key] ?? { health: "unknown", message: CANNOT_CHECK }),
    }));

  if (!(error instanceof ApiError)) {
    return {
      summary: "The web server does not answer: neither it nor the API can be reached from this browser.",
      components: set({
        webserver: { health: "error", message: "Not reachable from this browser" },
        api: { health: "error", message: "Not reachable: the web server in front of it does not answer" },
      }),
    };
  }
  if (error.status < 500) return null;
  if (error.status === 502 || error.status === 503 || error.status === 504) {
    return {
      summary: `The API does not answer (HTTP ${error.status} from the web server in front of it).`,
      components: set({ api: { health: "error", message: `Not answering (HTTP ${error.status})` } }),
    };
  }
  const possiblyDown = { health: "error" as const, message: "Possibly down: the API fails without it (it checks every login here)" };
  return {
    summary: `The API answers with an error (HTTP ${error.status}: ${error.message}). It checks every request's login against the database and Redis, so one of them is most likely down.`,
    components: set({
      api: { health: "error", message: `Fails every request (HTTP ${error.status})` },
      database: possiblyDown,
      redis: possiblyDown,
    }),
  };
}
