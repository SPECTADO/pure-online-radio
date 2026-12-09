---
spoor_id: 5d5f0de9-766b-4e9b-8e6e-081f2296fefd
adr: 35
title: "Relays are decoded only by ffmpeg-relay: image ffmpeg + relay-network-guard.so (DT_NEEDED via patchelf) refusing private connect()"
status: proposed
date: 2026-12-09
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m109]
tags: [security, encoder, ssrf]
anchors: [apps/encoder/docker/relay-network-guard.c, apps/encoder/src/sources/relaySource.ts, apps/encoder/Dockerfile]
---
# Relays are decoded only by ffmpeg-relay: image ffmpeg + relay-network-guard.so (DT_NEEDED via patchelf) refusing private connect()

## Context
Relay URLs were checked at admission in `relayUrl.ts`, but ffmpeg then re-resolved hostnames and followed redirects, which left a residual SSRF from 0.8.0. Admission checks alone did not cover connections made during decoding. Legitimate Docker service names still need to resolve through the internal DNS at 127.0.0.11.

## Decision
We use a preloaded `connect()` shim, `relay-network-guard.so`, in the ffmpeg-relay image. It refuses connections to private address ranges, and those ranges mirror the API's safe-fetch helper. Relays are decoded only in this image, and proxy environment variables are cleared for the relay process.

## Consequences
- Private-network connects made during relay decoding are refused, which closes the re-resolution and redirect path.
- Docker service names still resolve, because glibc's resolver uses its internal `connect`. This was checked by hand, not by an automated test.
- The Dockerfile base stage self-tests that a loopback connect fails with EACCES, so a broken shim is caught at build time.
- Trade-off: reaching private-network hosts from the encoder requires the opt-in `RELAY_ALLOW_PRIVATE_NETWORKS=true`.
- Trade-off: the guard depends on glibc and on the `DT_NEEDED` entry added with patchelf, so base image changes need re-verification.
