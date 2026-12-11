/**
 * How the webserver (Caddy) routes public requests to the stack's modules -- the System Status page's
 * "Web server routing" diagram.
 *
 * KEEP IN SYNC WITH apps/webserver/Caddyfile. This is a hand-written mirror of the main site block's
 * `handle`/`handle_path`/`redir` directives (webRouting.test.ts parses the Caddyfile and fails when a matcher is
 * missing here or listed here but gone there). Notes are what each block does to the request/response; read the
 * Caddyfile's comments for why.
 */

/** Where a route ends up. `healthKey` is the ComponentStatusDTO.key from GET /status whose health colours it. */
export type RoutingTargetKey =
  "webserver" | "blocked" | "api" | "nats" | "encoder" | "hls" | "icecast" | "control-panel" | "player";

export interface RoutingTarget {
  key: RoutingTargetKey;
  label: string;
  /** Upstream address or path the requests reach. */
  detail: string;
  /** GET /status component key, or null when there's nothing live to colour it by. */
  healthKey: string | null;
  /** Internal-only dependencies drawn under the target (GET /status component keys + labels). */
  internal?: { healthKey: string; label: string }[];
  /** Extra one-line remark under the target. */
  remark?: string;
}

export interface WebRoute {
  /** The Caddyfile directive: a `handle` block (or `handle_path`) or a site-level `redir`. */
  directive: "handle" | "handle_path" | "redir";
  /** The matcher token exactly as written after the directive ("/api/*", "@m3u8"); "" for the bare catch-all `handle`. */
  matcher: string;
  /** What the matcher matches, for display. */
  pattern: string;
  target: RoutingTargetKey;
  notes: string[];
}

/** Diagram rows, top to bottom. */
export const ROUTING_TARGETS: readonly RoutingTarget[] = [
  {
    key: "webserver",
    label: "Runtime config",
    detail: "/etc/caddy/generated (written at container start)",
    healthKey: "webserver",
  },
  {
    key: "blocked",
    label: "Blocked (404)",
    detail: "the encoder calls api:3000/internal directly",
    healthKey: null,
  },
  {
    key: "api",
    label: "API",
    detail: "api:3000",
    healthKey: "api",
    internal: [
      { healthKey: "database", label: "Postgres" },
      { healthKey: "redis", label: "Redis" },
      { healthKey: "storage", label: "Garage S3" },
    ],
  },
  {
    key: "nats",
    label: "NATS",
    detail: "nats:9222 (websocket listener)",
    healthKey: "nats",
  },
  {
    key: "encoder",
    label: "Encoder live mic",
    detail: "encoder:8080 (websocket ingest)",
    healthKey: "encoder",
  },
  {
    key: "hls",
    label: "HLS stream files",
    detail: "/var/www/hls (hls_output volume, written by the encoder)",
    healthKey: "encoder",
    remark: ".m3u8 hits are logged to the listener_log_v2 volume, which the api tails to count HLS listeners",
  },
  {
    key: "icecast",
    label: "Icecast streams",
    detail: "icecast:8000 (bundled Icecast, mounts /low and /high)",
    healthKey: "icecast",
    remark:
      "only these two mounts are public; Icecast's admin, stats and source endpoints answer 404 here (the api reads /admin/stats directly to count Icecast listeners)",
  },
  {
    key: "control-panel",
    label: "Control panel SPA",
    detail: "/srv/control-panel",
    healthKey: "control-panel",
  },
  {
    key: "player",
    label: "Web player",
    detail: "/srv/player",
    healthKey: "player",
  },
];

export const WEB_ROUTES: readonly WebRoute[] = [
  {
    directive: "handle",
    matcher: "/env-config.js",
    pattern: "/env-config.js",
    target: "webserver",
    notes: ["no-store"],
  },
  {
    directive: "handle",
    matcher: "/api/internal*",
    pattern: "/api/internal*",
    target: "blocked",
    notes: ["404", "never public"],
  },
  {
    directive: "handle",
    matcher: "/api/*",
    pattern: "/api/*",
    target: "api",
    notes: ["/api stripped", "gzip"],
  },
  {
    directive: "handle",
    matcher: "/realtime/*",
    pattern: "/realtime/*",
    target: "nats",
    notes: ["/realtime stripped", "websocket", "session checked by the api first"],
  },
  {
    directive: "handle",
    matcher: "/live-mic/*",
    pattern: "/live-mic/*",
    target: "encoder",
    notes: ["/live-mic stripped", "websocket"],
  },
  {
    directive: "handle",
    matcher: "@m3u8",
    pattern: "*.m3u8",
    target: "hls",
    notes: ["no-store", "CORS *", "listener log"],
  },
  {
    directive: "handle",
    matcher: "@tsFile",
    pattern: "*.ts",
    target: "hls",
    notes: ["public, 30 s", "CORS *"],
  },
  {
    directive: "handle",
    matcher: "@m4sFileNoRange",
    pattern: "*.m4s without Range",
    target: "hls",
    notes: ["503, retry with Range"],
  },
  {
    directive: "handle",
    matcher: "@m4sFile",
    pattern: "*.m4s",
    target: "hls",
    notes: ["Range", "via 127.0.0.1:9991", "416 → 503", "public, 30 s"],
  },
  {
    directive: "handle",
    matcher: "@mp4File",
    pattern: "*.mp4",
    target: "hls",
    notes: ["public, 30 s", "CORS *"],
  },
  // One site-level block: the GET/HEAD allowlist for the two mounts and the 404 for the rest are nested inside it
  // (the Caddyfile comment says why), so it is one row here.
  {
    directive: "handle",
    matcher: "/stream/*",
    pattern: "GET/HEAD /stream/low, /stream/high",
    target: "icecast",
    notes: ["rewritten to /low, /high", "no-store", "no gzip", "unbuffered", "any other /stream/* path or method: 404"],
  },
  {
    directive: "redir",
    matcher: "/manage",
    pattern: "/manage",
    target: "control-panel",
    notes: ["301 → /manage/"],
  },
  {
    directive: "handle",
    matcher: "/manage/assets/*",
    pattern: "/manage/assets/*",
    target: "control-panel",
    notes: ["/manage stripped", "immutable, 1 year", "gzip"],
  },
  {
    directive: "handle",
    matcher: "/manage/*",
    pattern: "/manage/*",
    target: "control-panel",
    notes: ["/manage stripped", "SPA fallback", "gzip"],
  },
  {
    directive: "handle",
    matcher: "/embed/*",
    pattern: "/embed/*",
    target: "player",
    notes: ["player.js: 1 hour", "chunks: immutable", "CORS *", "gzip"],
  },
  {
    directive: "handle",
    matcher: "",
    pattern: "everything else",
    target: "player",
    notes: ["SPA fallback", "gzip"],
  },
];

export function routesFor(target: RoutingTargetKey): WebRoute[] {
  return WEB_ROUTES.filter((r) => r.target === target);
}

/**
 * The `handle`/`handle_path`/`redir` directives directly inside the Caddyfile's main site block (the one
 * addressed by `{$SITE_ADDRESS...}`), as "directive matcher" keys (matcher "" for a bare `handle {`). Nested
 * blocks (`handle_response`, `route`, ...) and the internal loopback server are skipped. Exported for the sync test.
 */
export function caddyfileSiteRoutes(caddyfile: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  let inSite = false;
  for (const raw of caddyfile.split("\n")) {
    // Comments: `#` at line start or after whitespace (placeholders like {http.request.host} have none).
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (line === "") continue;
    if (depth === 0 && line.startsWith("{$SITE_ADDRESS")) inSite = true;
    if (inSite && depth === 1) {
      const m = /^(handle_path|handle|redir)(?:\s+([^\s{]+))?/.exec(line);
      if (m && (m[1] !== "handle" || /^handle(\s|\{|$)/.test(line))) keys.push(`${m[1]} ${m[2] ?? ""}`.trim());
    }
    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (inSite && depth === 0) inSite = false;
  }
  return keys;
}
