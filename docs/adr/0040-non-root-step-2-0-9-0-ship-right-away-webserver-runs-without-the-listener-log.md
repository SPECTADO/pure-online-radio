---
spoor_id: dc98827e-2444-47c3-8adf-c54ed3d89f85
adr: 40
title: "Non-root step 2 (0.9.0): ship right away; webserver runs without the listener log when it cannot write it; garage image gets USER 1000"
status: proposed
date: 2026-12-10
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m122]
tags: [docker, security, release]
anchors: [docs/briefs/v0.9.0-non-root-step2.md, apps/webserver/docker-entrypoint.sh, infra/docker/garage/Dockerfile.server, deploy/docker-compose.yml]
---
# Non-root step 2 (0.9.0): ship right away; webserver runs without the listener log when it cannot write it; garage image gets USER 1000

## Context
Compose files up to 0.8.6 mount `/var/log/listeners` as a root-owned tmpfs, so the non-root web server cannot write its listener log. The garage image must also run as USER 1000, but its volumes are root-owned, and the shell-less image cannot print a hint about this. The owner decided not to delay 0.9.0 and not to publish a compose-only release in between. The SonarCloud finding on the garage image's root user stays open until this lands.

## Decision
We will ship 0.9.0 now. The web server keeps serving with HLS listener counting off and a loud warning when it cannot write `/var/log/listeners`, instead of exiting. Unwritable certificates or HLS volume still produce a clear error and exit. The garage image runs as USER 1000 (`infra/docker/garage/Dockerfile.server`).

## Consequences
- Trade-off: a pull-only upgrade with a compose file older than 0.8.5 stops at Garage, because USER 1000 cannot write the root-owned volumes and no hint can be shown.
- Trade-off: HLS listener counting stays off until the user takes the new `deploy/docker-compose.yml`.
- The web server stays up when only the listener log is unwritable, so a stale compose file does not cause a full outage.
- Follow-up: the full rationale and rollout details are in `docs/briefs/v0.9.0-non-root-step2.md`.

## Alternatives considered
- A 0.8.7 release that only prepares the compose files, rejected.
- Waiting a few weeks before releasing, rejected.
- Keeping the garage image as root and setting only `user:` in compose, rejected because it keeps the SonarCloud finding.
