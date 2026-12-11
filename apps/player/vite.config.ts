import { defineConfig } from "vite";

// Local dev target for the API. Override by exporting VITE_DEV_API_PROXY_TARGET
// before running `pnpm dev` if the API is running somewhere other than :3000.
const devApiProxyTarget = process.env.VITE_DEV_API_PROXY_TARGET ?? "http://localhost:3000";

// The HLS output (master.m3u8 + high/low variant playlists and segments) is
// written by the encoder but only ever served by the webserver container's
// nginx (see apps/webserver/nginx/conf.d/default.conf) -- there's no app
// behind it to proxy to directly. Without this, hitting the player through
// this dev server 404s straight through Vite's SPA history fallback instead
// (index.html, 200 text/html), which hls.js then fails to parse as a
// playlist -- manifestParsingError, stream never starts. Override via
// VITE_DEV_HLS_PROXY_TARGET if WEBSERVER_HOST_PORT isn't the default 8000.
const devHlsProxyTarget = process.env.VITE_DEV_HLS_PROXY_TARGET ?? "http://localhost:8000";

export default defineConfig({
  base: "/",
  build: {
    // The player is ONE script with a stable address, /embed/player.js: the station's own page and every embed on
    // another website load it by that name (so it cannot carry a content hash; Caddy serves it with a short
    // max-age). hls.js is its only other chunk, fetched on demand, hashed and cached for good. `modulePreload` is
    // off so the page does not fetch hls.js up front, and the styles live inside the script (a shadow root).
    modulePreload: false,
    rollupOptions: {
      output: {
        entryFileNames: "embed/player.js",
        chunkFileNames: "embed/[name]-[hash].js",
        assetFileNames: "embed/[name]-[hash][extname]",
      },
    },
  },
  server: {
    // Fixed at 5174 (not Vite's 5173 default) to match the port docker-compose
    // maps for the player-dev service (5174:5174) — the compose `command` only
    // passes `--host`, not `--port`, so this has to live in config.
    port: 5174,
    strictPort: true,
    proxy: {
      "/api": {
        target: devApiProxyTarget,
        changeOrigin: true,
        // Append the real peer to X-Forwarded-For (the api trusts one hop; see apps/api/src/app.ts).
        xfwd: true,
        // The api app itself mounts routes at the bare path (/public, etc,
        // no /api prefix) -- nginx strips the /api prefix in production
        // (see apps/webserver/nginx/conf.d/default.conf), so the dev proxy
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
