---
spoor_id: 28d758b2-6d4b-4ed4-8a58-613955913db8
adr: 45
title: "Real client IP behind a proxy: TRUSTED_PROXIES -> Caddy trusted_proxies + trusted_proxies_strict; Caddy sends X-Forwarded-For = {client_ip} to the api (trust proxy stays 1)"
status: proposed
date: 2026-12-12
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m135]
tags: [deploy, security, proxy]
anchors: [apps/webserver/Caddyfile, apps/webserver/docker-entrypoint.sh, deploy/install.sh, apps/api/src/app.ts]
---
# Real client IP behind a proxy: TRUSTED_PROXIES -> Caddy trusted_proxies + trusted_proxies_strict; Caddy sends X-Forwarded-For = {client_ip} to the api (trust proxy stays 1)

## Context
The API runs behind a reverse proxy, so the peer address it sees is the proxy, not the client. Audit records need the real client IP. Client-supplied `X-Forwarded-For` values must not be trusted, because a left-most value sent by the client could otherwise win. Installs behind Cloudflare Tunnel also need their proxy ranges to be trusted.

## Decision
We will trust the proxy addresses listed in `TRUSTED_PROXIES`, which accepts IPs, CIDRs, or `private_ranges`. The webserver will parse them with Caddy's `trusted_proxies` and `trusted_proxies_strict` in `apps/webserver/Caddyfile`, and the entrypoint in `apps/webserver/docker-entrypoint.sh` will validate the value. For `/api/*` and `/realtime`, Caddy will set `X-Forwarded-For` to `{client_ip}`, and the API keeps `trust proxy` at 1 (`apps/api/src/app.ts`).

## Consequences
- The API and its audit log record the resolved client IP instead of the Docker gateway.
- If `TRUSTED_PROXIES` is unset, the peer address is used as before, so existing installs keep their current behavior.
- `deploy/install.sh` asks about the proxy and defaults to `private_ranges`. For Cloudflare, it adds Cloudflare's IPv4 and IPv6 ranges.
- Trade-off: Cloudflare installs depend on those published ranges, which must be kept up to date.
- Trade-off: An invalid `TRUSTED_PROXIES` value stops the webserver container at startup. This fails loudly but blocks the service until the value is fixed.
- Follow-up: The change was verified only on the dev stack, so it still needs checking on other deployments.
