import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Shown at the bottom of the side menu (NavSidebar). Read from this app's package.json, which the release
// process bumps together with the root one.
const appVersion = (JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string })
  .version;

// Local dev target for the API. Override by exporting VITE_DEV_API_PROXY_TARGET
// before running `pnpm dev` if the API is running somewhere other than :3000.
const devApiProxyTarget = process.env.VITE_DEV_API_PROXY_TARGET ?? "http://localhost:3000";
// The encoder's live-mic ingest websocket (published on :8080 by docker-compose.override.yml).
// The browser derives the socket URL from its own page origin (see liveMicBroadcast.ts's
// liveMicSocketUrl), so on this dev server it connects to :5173/live-mic/<sessionId> -- without this
// proxy that request has nowhere to go.
const devLiveMicProxyTarget = process.env.VITE_DEV_LIVE_MIC_PROXY_TARGET ?? "http://localhost:8080";
// The header Monitor's Stream mode plays the public HLS (/master.m3u8 + high/ and low/), which only the webserver
// serves. Without this proxy Vite's SPA fallback answers with index.html and hls.js fails with
// manifestParsingError (same as apps/player/vite.config.ts). Override via VITE_DEV_HLS_PROXY_TARGET if
// WEBSERVER_HOST_PORT isn't the default 8000.
const devHlsProxyTarget = process.env.VITE_DEV_HLS_PROXY_TARGET ?? "http://localhost:8000";

export default defineConfig({
  base: "/manage/",
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  plugins: [react(), tailwindcss()],
  server: {
    // The help pages are bundled from the repo root's docs/help (src/help/content.ts), outside this app. Listed
    // explicitly so the dev server may read them even where the workspace root is not detected (Vite's default).
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd()), fileURLToPath(new URL("../../docs/help", import.meta.url))],
    },
    proxy: {
      "/api": {
        target: devApiProxyTarget,
        changeOrigin: true,
        // Append the real peer to X-Forwarded-For (the api trusts one hop; see apps/api/src/app.ts).
        xfwd: true,
        // The api app itself mounts routes at the bare path (/auth, /queue,
        // etc, no /api prefix) -- Caddy strips the /api prefix in production
        // (see apps/webserver/Caddyfile), so the dev proxy
        // needs to do the same or every /api/* call 404s against the api.
        rewrite: (path) => path.replace(/^\/api/, ""),
        // Caddy answers 404 for /api/internal* (the encoder-only routes are never public); this dev server is
        // published on the LAN, so it must not be a way around that.
        // (`false` from bypass = Vite answers 404 itself.) Tested on the path as the api will see it: dot
        // segments, %2e, backslashes and "/apiinternal" all end up at /internal after the rewrite.
        bypass: (req) => {
          const path = new URL(req.url ?? "/", "https://x").pathname.replace(/^\/api/i, "");
          return /^\/*internal(?:\/|$)/i.test(path) ? false : undefined;
        },
      },
      "/realtime": {
        target: devApiProxyTarget,
        ws: true,
        changeOrigin: true,
        // Append the real peer to X-Forwarded-For (the api trusts one hop; see apps/api/src/app.ts).
        xfwd: true,
      },
      // Mirrors Caddy's `handle /live-mic/*` + `uri strip_prefix /live-mic`.
      "/live-mic": {
        target: devLiveMicProxyTarget,
        ws: true,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/live-mic/, ""),
      },
      "^/(master\\.m3u8$|high/|low/)": {
        target: devHlsProxyTarget,
        changeOrigin: true,
      },
      // The Icecast mounts (/stream/low, /stream/high) are likewise only served through Caddy's allowlist (which
      // also 404s every other /stream/* path), so this goes to the same webserver target as the HLS paths.
      "/stream/": {
        target: devHlsProxyTarget,
        changeOrigin: true,
      },
    },
  },
});
