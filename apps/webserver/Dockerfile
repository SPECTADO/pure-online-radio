# syntax=docker/dockerfile:1
#
# Build context is the REPO ROOT (the release stage needs the pnpm workspace):
#   docker build -f apps/webserver/Dockerfile .
#
# Stages:
#   - `base`    — Caddy + the Caddyfile + the env-config entrypoint, no SPA files. docker-compose.yml
#     targets this one: there the control-panel-build/player-build one-shots fill the `static_assets`
#     volume mounted on /srv, and the Caddyfile is bind-mounted over the baked copy (edit + restart).
#   - `spa-build` — builds both SPAs from the lockfile.
#   - (default/last stage) — `base` with both SPA builds baked into /srv. This is the published
#     release image (ghcr.io/spectado/pure-online-radio/webserver): self-contained, so
#     deploy/docker-compose.yml needs no bind mounts, no build one-shots and no static_assets volume.

FROM caddy:2.11.9-alpine AS base

RUN apk add --no-cache gettext

COPY apps/webserver/env-config.js.template /etc/caddy/templates/env-config.js.template
COPY apps/webserver/Caddyfile /etc/caddy/Caddyfile
COPY apps/webserver/docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

ENTRYPOINT ["/docker-entrypoint.sh"]

FROM node:24.22.3-alpine AS spa-build
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
WORKDIR /app
# Same reasoning as apps/control-panel/Dockerfile: whole workspace in, install exactly the lockfile.
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @spectado/control-panel build && pnpm --filter @spectado/player build

FROM base AS release
COPY --from=spa-build /app/apps/control-panel/dist /srv/control-panel
COPY --from=spa-build /app/apps/player/dist /srv/player
