---
spoor_id: 6d019270-8aee-4f6b-ad58-627f10317cec
adr: 44
title: "install.sh: settings in .env or inlined in docker-compose.yml (# setting: block read back); no HTTPS port without a domain; optional host data dirs"
status: proposed
date: 2026-12-12
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m133]
tags: [deploy, install]
anchors: [deploy/install.sh, deploy/docker-compose.yml]
---
# install.sh: settings in .env or inlined in docker-compose.yml (# setting: block read back); no HTTPS port without a domain; optional host data dirs

## Context
The hidden `.env` file was lost when the project was copied, so the install script now asks whether to keep settings in `.env` or inside `docker-compose.yml`. Inline settings are recorded as `# setting: KEY=value` lines at the top of the compose file and read back on the next run. Without `SITE_ADDRESS`, the HTTPS port mapping falls back to `127.0.0.1::443`. Behind a proxy, the script detects Cloudflare from DNS and only prints warnings.

## Decision
We use `docker-compose.yml` as the settings store when the user chooses it, recording values as `# setting:` comment lines and reading them back on each run. Data directories (`PG_DATA_DIR`, `GARAGE_META_DIR`, `GARAGE_DATA_DIR`) can be set to host paths in place of the named volumes, for new installs only.

## Consequences
- The install no longer depends on a hidden `.env` file that is easy to lose when copying the project.
- Re-runs cannot change the data directories; the script refuses to do so.
- Trade-off: the nested `${A:-${B:-443}:443}` defaults are duplicated in both compose files, and the inliner's `sed` runs twice with patterns that skip any default containing `$`.
- Trade-off: real client IP behind a proxy is not handled. Trusted-proxy configuration was offered but not chosen, so this remains open.

## Alternatives considered
- Keep settings in a `.env` file.
