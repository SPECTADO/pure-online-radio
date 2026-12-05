---
spoor_id: add77be7-38a6-41a1-b9dd-d1468a8c1c86
adr: 3
title: Replace MinIO with Garage as the S3 object store
status: proposed
date: 2026-12-05
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m7]
tags: [infra, storage]
anchors: [docker-compose.yml, apps/api/src/lib/storage.ts]
---
# Replace MinIO with Garage as the S3 object store

## Context
The `minio/minio` images (pinned to RELEASE.2025-04-08 and latest) and the `minio/mc` image can no longer be pulled from Docker Hub, so the stack could not start on a clean Docker install. The API uses the standard AWS S3 SDK, so the object store can change without changing application code.

## Decision
We will replace MinIO with Garage as the S3-compatible object store.

## Consequences
- The change is limited to compose, init scripts, environment configuration, and docs, because the API talks to storage through the standard S3 SDK.
- The stack can start again on a clean Docker install without depending on the removed MinIO images.
- Trade-off: data in an existing MinIO volume is not migrated automatically. It must be re-uploaded or copied with an S3 client.

## Alternatives considered
- A community-maintained MinIO build
- SeaweedFS
- Deferring the decision
