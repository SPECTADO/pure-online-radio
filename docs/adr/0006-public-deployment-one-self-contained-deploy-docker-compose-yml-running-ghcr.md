---
spoor_id: d9d32c82-589d-49f4-999b-c699b85a2dd8
adr: 6
title: Public deployment = one self-contained deploy/docker-compose.yml running GHCR images; all config files baked into images
status: proposed
date: 2026-12-06
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m17]
tags: [deployment, docker, ci]
anchors: [deploy/docker-compose.yml, deploy/install.sh, .github/workflows/docker-publish.yml, apps/webserver/Dockerfile]
---
# Public deployment = one self-contained deploy/docker-compose.yml running GHCR images; all config files baked into images

## Context
Public deployment had to work from Portainer and similar tools without any external files. The Caddyfile, both SPA builds, garage.toml, and the NATS config therefore need to live inside the images, not in bind mounts. Compose inline `configs: content:` was avoided because it depends on the Compose or Portainer version. Multi-arch builds through QEMU were too slow because the GPAC source build is long.

## Decision
We use a self-contained `deploy/docker-compose.yml` with no bind mounts and no `build:` sections, running prebuilt images from `ghcr.io/spectado/pure-online-radio/<name>`. CI builds six images for linux/amd64 and linux/arm64 on native runners and merges them into multi-arch manifests.

## Consequences
- Easier: users deploy from one file, and `deploy/install.sh` generates secrets and keeps existing `.env` values on re-run, which gives an upgrade path.
- Easier: the api image doubles as the migrate-and-seed one-shot. `SEED_ADMIN_RESET_PASSWORD` is set to false in the deploy stack, so restarts never overwrite a changed admin password.
- Trade-off: every new env var or service in `docker-compose.yml` must be mirrored in `deploy/docker-compose.yml`, and in `deploy/install.sh` if it is a secret.
- Trade-off: `docker-compose.prod.yml` remains as the build-from-source path, so two compose files must be kept in sync.

## Alternatives considered
- Compose inline `configs: content:` for garage.toml and the Caddyfile, rejected because it depends on the Compose or Portainer version.
- QEMU for multi-arch builds, rejected because the GPAC source build is too slow.
- Publishing the api builder stage as a separate migrate image.
- Keeping the control-panel-build and player-build one-shots and the `static_assets` volume in the deploy stack.
