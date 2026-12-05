---
spoor_id: c086d69d-bc3e-462b-a33b-34f409e3764b
adr: 4
title: "Toolchain: Node 24 + pnpm 10.34.9 pinned everywhere, @nats-io v3 clients, 7-day minimumReleaseAge"
status: proposed
date: 2026-12-05
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m9]
tags: [dependencies, toolchain, infra]
anchors: [pnpm-workspace.yaml, package.json, apps/encoder/Dockerfile, apps/api/src/nats/client.ts, apps/control-panel/src/lib/natsClient.ts]
---
# Toolchain: Node 24 + pnpm 10.34.9 pinned everywhere, @nats-io v3 clients, 7-day minimumReleaseAge

## Context
The owner requested a dependency refresh on 2026-12-05. Agents executed it, and the result was integrated and verified end-to-end. The nats/nats.ws v2 client was replaced because v3 removed its codecs. Several major upgrades were held back for compatibility, licence, and data-volume reasons.

## Decision
We will pin Node 24 (`node:24.22.3-alpine` and `bookworm-slim`) and pnpm 10.34.9 in `packageManager` and in every Dockerfile. We use `@nats-io/transport-node` and `@nats-io/nats-core` v3 in place of nats/nats.ws v2. `pnpm-workspace.yaml` sets `minimumReleaseAge` to 10080 minutes (7 days).

## Consequences
- Builds use the same Node and pnpm versions in every image and in the workspace.
- NATS messages are serialized with `JSON.stringify` and read with `msg.json()`, since the v3 codecs are gone.
- Trade-off: the encoder runtime stage needs `--legacy` for pnpm 10 deploys.
- Trade-off: newly published releases reach the workspace only after a 7-day delay.
- Follow-up: the cross-spawn override stays pending until 7.1.1 matures (2026-12-05 23:10Z).

## Alternatives considered
- pnpm 12, held back because the owner asked for 10.x.
- @types/node 26 and prisma 8 prerelease, both held back.
- Redis above 7.2, held back for licence reasons.
- Postgres above 16, held back because of data volume.
