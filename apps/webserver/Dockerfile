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

# su-exec: the entrypoint drops from root to `caddy` (see below). The uid/gid is fixed at 1000:1000 (the
# same id every service of this stack runs as): it ends up in the caddy_data/caddy_config volumes and
# must not change with a base image update.
RUN apk add --no-cache gettext su-exec \
    && addgroup -g 1000 caddy \
    && adduser -u 1000 -G caddy -D -H -h /config caddy

COPY apps/webserver/env-config.js.template /etc/caddy/templates/env-config.js.template
COPY apps/webserver/Caddyfile /etc/caddy/Caddyfile
COPY apps/webserver/docker-entrypoint.sh /docker-entrypoint.sh
COPY infra/docker/common/volume-owner.sh /usr/local/bin/volume-owner
# No USER yet (docs/briefs/v0.8.5-non-root-containers.md, step 1): the entrypoint starts as root, hands
# Caddy's volumes (root-owned on installs older than 0.8.5) to `caddy` and drops to it. The directories
# are created here owned by `caddy`, so NEW volumes start right. The compose files' `volume-owner`
# one-shot runs this image's /usr/local/bin/volume-owner as root for the Garage volumes.
RUN chmod +x /docker-entrypoint.sh /usr/local/bin/volume-owner \
    && mkdir -p /etc/caddy/generated /data /config /var/log/listeners \
    && chown -R caddy:caddy /etc/caddy/generated /data /config /var/log/listeners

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
