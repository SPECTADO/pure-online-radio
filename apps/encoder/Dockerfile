# syntax=docker/dockerfile:1
#
# Build context MUST be the repo root (needs the pnpm workspace so
# @spectado/shared-types resolves) - e.g. from docker-compose.yml:
#   build:
#     context: .
#     dockerfile: apps/encoder/Dockerfile
#
# Two stages:
#   1. builder - node:24.22.3-bookworm-slim, installs the (small) slice of the
#      pnpm workspace this app needs and compiles TypeScript to dist/.
#   2. runtime - also debian-slim (NOT alpine) so the base OS/libc matches
#      the builder exactly (avoids any glibc/musl node_modules ABI mismatch
#      if a native addon ever gets added), with ffmpeg installed via apt.
#      Alpine's ffmpeg package trails Debian's in codec/feature support, per
#      the architecture note this Dockerfile follows.
#
# NOTE on @spectado/shared-types: that package ships raw TypeScript source
# with no build step of its own (its package.json "main"/exports point
# straight at ./src/index.ts, whose own relative imports use .js-suffixed
# specifiers like "./dto/common.js" for a sibling file actually named
# common.ts - the standard TS NodeNext convention, correct for a build step
# that never happens here). Verified empirically: plain `node` (even 22.19,
# which does strip TS syntax by default now) does NOT remap those .js
# specifiers to the .ts files that actually exist on disk, so
# `node dist/index.js` fails with ERR_MODULE_NOT_FOUND the moment it imports
# @spectado/shared-types. tsx's resolver (esbuild-based) does implement that
# fallback correctly - the same reason "dev" already runs through
# `tsx watch`. So this app's compiled dist/index.js is executed via tsx in
# production too (see docker/entrypoint.sh) rather than plain node; tsx is a
# regular ("dependencies", not "devDependencies") dependency of this package
# for exactly that reason. If shared-types ever grows an actual build step,
# this can revert to plain `node dist/index.js`.

# Builds the `gpac` CLI from source for the Low Latency HLS pipeline
# (llHlsEncoder.ts) -- there's no Debian/Ubuntu apt package for it, and
# ffmpeg's own HLS muxer has no real partial-segment/EXT-X-PART support at
# all (verified directly against the installed ffmpeg build before reaching
# for GPAC, not just assumed). FROM the same base image as `base` below,
# rather than FROM base itself, to avoid a circular stage dependency (`base`
# copies the compiled binary from here) while still guaranteeing the same
# glibc. Only needed to build: --static-bin produces a single, fully static
# binary (confirmed via `ldd` -- "not a dynamic executable"), so nothing
# from this stage's build toolchain needs to survive into `base`/runtime,
# just the one COPY below.
FROM node:24.22.3-bookworm-slim AS gpac-builder
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential pkg-config git zlib1g-dev ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Pinned to the newest GPAC release tag (v26.07.0, 2026-07-24) instead of HEAD for reproducible builds.
ARG GPAC_REF=v26.07.0
RUN git clone --depth 1 --branch ${GPAC_REF} https://github.com/gpac/gpac.git /gpac_public
WORKDIR /gpac_public
RUN ./configure --static-bin && make -j"$(nproc)" && make install

FROM node:24.22.3-bookworm-slim AS media-base
# ffmpeg lives on this shared base (not just the final runtime stage) so the
# docker-compose.override.yml dev service — which targets "builder" directly
# for hot reload, skipping "runtime" entirely — can still actually spawn it.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
COPY --from=gpac-builder /usr/local/bin/gpac /usr/local/bin/gpac

FROM media-base AS relay-guard-builder
RUN apt-get update \
    && apt-get install -y --no-install-recommends gcc libc6-dev patchelf \
    && rm -rf /var/lib/apt/lists/*
COPY apps/encoder/docker/relay-network-guard.c /tmp/relay-network-guard.c
# Add a required ELF dependency rather than using LD_PRELOAD, which the loader
# can ignore if the library is missing. Only relay decoders use this executable.
RUN gcc -std=c11 -Wall -Wextra -Werror -O2 -fPIC -shared /tmp/relay-network-guard.c \
        -o /usr/local/lib/relay-network-guard.so -ldl \
    && cp /usr/bin/ffmpeg /usr/local/bin/ffmpeg-relay \
    && patchelf --add-needed /usr/local/lib/relay-network-guard.so /usr/local/bin/ffmpeg-relay

FROM media-base AS base
COPY --from=relay-guard-builder /usr/local/lib/relay-network-guard.so /usr/local/lib/
COPY --from=relay-guard-builder /usr/local/bin/ffmpeg-relay /usr/local/bin/
# Check the actual runtime binary's symbol binding. A loopback connect must fail
# with our EACCES, even if the installed FFmpeg or dynamic loader changes.
RUN if output="$(RELAY_ALLOW_PRIVATE_NETWORKS=false http_proxy= no_proxy= \
        /usr/local/bin/ffmpeg-relay -nostdin -loglevel error -i http://127.0.0.1:1 -f null - 2>&1)"; then \
        exit 1; \
    fi; printf '%s\n' "$output" | grep -F 'Connection to tcp://127.0.0.1:1 failed: Permission denied'

FROM base AS builder
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
WORKDIR /workspace

# Only copy the workspace slice apps/encoder actually depends on (root
# manifests + packages/config's tsconfig bases + shared-types + itself) -
# apps/api, apps/control-panel, apps/player, etc. are other engineers' work
# in progress and irrelevant to this build.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/config/typescript ./packages/config/typescript
COPY packages/shared-types ./packages/shared-types
COPY apps/encoder ./apps/encoder

# Installs from the committed root pnpm-lock.yaml, NOT a fresh resolve -- a
# fresh resolve silently picks up whatever a caret range (e.g. the catalog's
# `zod: ^4.4.3`) matches *today*. Hit for real: a clean image rebuild resolved
# zod@4.6.7 while the host's lockfile-installed node_modules (which the dev
# override bind-mounts in via ./packages, including
# packages/shared-types/node_modules/zod -> .pnpm/zod@4.4.3/...) still pointed
# at 4.4.3, a path that then didn't exist in the container -- the encoder
# crashed at startup with ERR_MODULE_NOT_FOUND for 'zod'. --frozen-lockfile, so
# a package.json out of step with the lockfile fails the build instead of
# re-resolving; pnpm tolerates the lockfile importers that this slice of the
# workspace leaves out.
RUN pnpm install --filter "@spectado/encoder..." --frozen-lockfile

RUN pnpm --filter "@spectado/encoder" build

# Produce a self-contained deploy directory (real files, not the usual pnpm
# symlinks-into-a-content-store layout) so the runtime stage below can copy
# one directory and have a working node_modules with no dangling symlinks
# back into a builder-stage-only path. `--legacy`: pnpm 10's `deploy` refuses
# to run (ERR_PNPM_DEPLOY_NONINJECTED_WORKSPACE) unless the workspace sets
# inject-workspace-packages=true; the legacy mode is the pnpm 9 behaviour this
# stage was written for.
RUN pnpm --filter "@spectado/encoder" deploy --legacy --prod /workspace/deploy

FROM base AS runtime

ENV NODE_ENV=production
WORKDIR /app

COPY --from=builder /workspace/deploy/dist ./dist
COPY --from=builder /workspace/deploy/node_modules ./node_modules
COPY --from=builder /workspace/deploy/package.json ./package.json
COPY apps/encoder/docker/entrypoint.sh /app/docker/entrypoint.sh
COPY infra/docker/common/volume-owner.sh /usr/local/bin/volume-owner
# No USER yet (docs/briefs/v0.8.5-non-root-containers.md, step 1): the entrypoint starts as root, hands
# /run/encoder and the hls_output volume (root-owned on installs older than 0.8.5) to `node` (1000:1000)
# and drops to it with setpriv. /data/hls is created here owned by `node`, so a NEW volume starts right.
RUN chmod +x /app/docker/entrypoint.sh /usr/local/bin/volume-owner \
    && mkdir -p /run/encoder/pcm /data/hls \
    && chown -R node:node /run/encoder /data/hls \
    && setpriv --version >/dev/null

ENTRYPOINT ["/app/docker/entrypoint.sh"]
