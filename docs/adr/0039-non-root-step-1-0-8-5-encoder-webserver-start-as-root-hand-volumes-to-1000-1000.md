---
spoor_id: 55b7e3e2-a295-46b3-828d-46d9352dff6a
adr: 39
title: "Non-root step 1 (0.8.5): encoder/webserver start as root, hand volumes to 1000:1000 and drop; garage via compose user + volume-owner one-shot"
status: proposed
date: 2026-12-10
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m120]
tags: [docker, security, release]
anchors: [infra/docker/common/volume-owner.sh, apps/encoder/docker/entrypoint.sh, apps/webserver/docker-entrypoint.sh, deploy/docker-compose.yml, docker-compose.yml]
---
# Non-root step 1 (0.8.5): encoder/webserver start as root, hand volumes to 1000:1000 and drop; garage via compose user + volume-owner one-shot

## Context
Services currently run as root, and the move to non-root must not break upgrades. All services share one uid/gid, 1000:1000, which is stored in volumes and must never change. Docker copies a new volume's owner from whichever container is created first, so that cannot be relied on: while building, `static_assets` ended up root-owned. Verification was done locally only.

## Decision
We will move to non-root in two releases. In 0.8.5, the encoder and webserver entrypoints start as root, chown their volumes to 1000:1000, and drop privileges. If the chown is refused, they log a warning and stay root; refusal becomes fatal only in 0.9.0. Garage gets `user: "1000:1000"` in both compose files, and a root one-shot `volume-owner` (`infra/docker/common/volume-owner.sh`) hands its volumes over.

## Consequences
- Existing volumes are re-owned in place, so upgrades need no volume rename or re-creation.
- Garage keeps its current image; it is not rebuilt.
- Trade-off: until 0.9.0, a failed chown leaves the containers running as root, so the hardening is incomplete.
- Trade-off: `volume-owner` is find-based and changes only foreign-owned files, but it has no marker recording that it ran.
- Follow-up: 0.9.0 adds `USER` lines and makes the refusal fatal.

## Alternatives considered
- Bare `USER` lines, rejected because they break upgrades.
- Renaming the `static_assets` volume, rejected.
- An Alpine-based garage image, rejected.
