#!/bin/sh
set -e

# The PCM FIFOs (one per output: HLS and Icecast, see src/core/pcmFanOut.ts) live on a private
# container path, NOT on the shared HLS volume - only this process and the ffmpeg it spawns ever touch
# them. Created here (once, at container start) rather than baked into the image so they're always fresh
# named pipes with no stale fd holders. The encoder also creates a missing one itself (FifoWriter.open).
mkdir -p /run/encoder/pcm
[ -p /run/encoder/pcm/hls.fifo ] || mkfifo /run/encoder/pcm/hls.fifo
[ -p /run/encoder/pcm/icecast.fifo ] || mkfifo /run/encoder/pcm/icecast.fifo

# The health file (src/health/healthFile.ts) is what the container healthcheck reads. One left by a
# process that was killed must not vouch for this start.
rm -f /run/encoder/healthy

# Run via tsx rather than plain `node`: @spectado/shared-types ships as raw
# TypeScript source with no build step of its own (its package.json points
# straight at ./src/index.ts, using .js-suffixed relative imports that assume
# a TS-aware resolver). Plain `node` cannot resolve those .js specifiers to
# their sibling .ts files even with its native type-stripping support - tsx
# (esbuild-based, already used for "dev") handles that resolution correctly,
# so this app's own compiled dist/index.js still runs through it in
# production. See Dockerfile for the same note.
exec ./node_modules/.bin/tsx --env-file-if-exists=../../.env dist/index.js
