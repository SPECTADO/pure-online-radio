#!/bin/sh
set -e

# Step 1 of moving off root (docs/briefs/v0.8.5-non-root-containers.md). The container still starts as
# root so it can repair what an older image left behind: /run/encoder and the hls_output volume were
# written by root before 0.8.5 (and are again whenever the dev stack's root `builder` stage ran on the
# same volume). Hand them to `node` and start over as that user; from there on nothing runs as root.
# If the hand-over fails (read-only mount, a volume driver that refuses chown) the encoder keeps running
# as root, as it did before 0.8.5, and says so. Started as another user already (`user:` in compose, or
# the USER line that 0.9.0 adds): nothing to do here.
RUN_AS=1000:1000
if [ "$(id -u)" = "0" ] && [ "${ENCODER_DROPPED:-}" != "1" ]; then
  mkdir -p /run/encoder/pcm /data/hls
  if volume-owner "$RUN_AS" /run/encoder /data/hls; then
    export ENCODER_DROPPED=1 HOME=/home/node
    exec setpriv --reuid="${RUN_AS%%:*}" --regid="${RUN_AS##*:}" --init-groups "$0" "$@"
  fi
  echo "WARNING: could not hand /run/encoder and /data/hls over to $RUN_AS; the encoder keeps running as root." >&2
fi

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
