---
spoor_id: 78f9e73b-c395-401e-a66a-cbb27878a0bb
adr: 38
title: api, nats and garage-init images run non-root from 0.8.4; encoder, webserver and garage stay root until their volumes get a migration
status: proposed
date: 2026-12-10
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m118]
tags: [docker, security, sonar]
anchors: [apps/api/Dockerfile, infra/docker/nats/Dockerfile, infra/docker/garage/Dockerfile, apps/encoder/Dockerfile, apps/webserver/Dockerfile]
---
# api, nats and garage-init images run non-root from 0.8.4; encoder, webserver and garage stay root until their volumes get a migration

## Context
SonarCloud rule docker:S6471 flagged the images running as root, and the owner asked for the score to be raised as far as possible. The api, nats and garage-init images own no volume, so an in-place upgrade is unaffected, and each was built and started as its new user. The encoder, webserver and garage images cannot switch users yet: their existing volumes and tmpfs mounts are root-owned, so the change fails at startup, and an image-only upgrade would take output or the whole public surface down.

## Decision
We will run the api, nats and garage-init images as non-root users from 0.8.4. We will keep encoder, webserver and garage as root and accept their SonarCloud findings until their volumes are migrated.

## Consequences
- The api, nats and garage-init containers run with less privilege, and the upgrade needs no volume migration.
- Trade-off: encoder, webserver and garage keep running as root, so their docker:S6471 findings stay open.
- Follow-up: a volume migration (rename or one-shot chown) and a compose change are needed before encoder, webserver or garage can drop root.
- Follow-up: cap_drop ALL and no-new-privileges could be added to webserver and garage now, without a migration.

## Alternatives considered
- Add a USER line to encoder: rejected, because the root-owned hls_output volume on existing installs causes EACCES and HLS does not start.
- Add a USER line to webserver: rejected, because the root-owned caddy_data, caddy_config and listener_log tmpfs make Caddy exit at start.
- Add a USER line to garage: rejected, because LMDB fails with permission denied on garage_meta.
- Upgrade those images without a migration: rejected, because it would take the output or the whole public surface down.
