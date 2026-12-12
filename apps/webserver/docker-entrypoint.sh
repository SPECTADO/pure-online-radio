#!/bin/sh
set -e

# Runs as `caddy` (1000:1000, the image's USER); nothing here is root. Caddy's volumes are handed to that
# id by the compose files' `volume-owner` one-shot (docs/briefs/v0.9.0-non-root-step2.md). What is left
# to do here is to say clearly what is wrong when a compose file older than 0.9.0 started this image.

# Certificates and Caddy's state. Root-owned only on an install that never ran 0.8.5 and has no
# `volume-owner` service. Caddy cannot serve HTTPS without them, so stop with the reason.
for dir in /data /config; do
  if ! { [ -d "$dir" ] && [ -w "$dir" ]; }; then
    {
      echo "ERROR: the web server (uid $(id -u)) cannot write to $dir (owner: $(stat -c '%u:%g' "$dir" 2>/dev/null || echo missing))."
      echo "Since 0.9.0 the web server runs as uid 1000 and no longer repairs volumes itself. Either:"
      echo "  - take the current deploy/docker-compose.yml (re-run install.sh) and run 'docker compose up -d':"
      echo "    its volume-owner service hands the volumes over; or"
      echo "  - hand them over by hand, for each of <project>_caddy_data and <project>_caddy_config:"
      echo "    docker run --rm -u 0 -v <volume>:/v alpine chown -R 1000:1000 /v"
    } >&2
    exit 1
  fi
done

# The listener log (HLS listener counting, ADR-0020) is a tmpfs shared with the api. A compose file older
# than 0.9.0 mounts it root-owned, every time. The panel and the player matter more than the count, so
# Caddy starts anyway and writes that log to a private tmpfs path the api does not see: the api then
# reports HLS listeners as not available (not as zero).
if [ -d /var/log/listeners ] && [ -w /var/log/listeners ]; then
  export LISTENER_LOG_FILE=/var/log/listeners/playlists.log
else
  mkdir -p /dev/shm/listeners
  export LISTENER_LOG_FILE=/dev/shm/listeners/playlists.log
  {
    echo "WARNING: HLS listeners are NOT counted: /var/log/listeners belongs to $(stat -c '%u:%g' /var/log/listeners 2>/dev/null || echo nobody), not to uid $(id -u)."
    echo "WARNING: this compose file is older than 0.9.0. Take the current deploy/docker-compose.yml (re-run"
    echo "WARNING: install.sh) and run 'docker compose up -d'. Everything else keeps working."
  } >&2
fi

mkdir -p /etc/caddy/generated

# Trusted proxies (README "Behind a proxy: the real client address"): the addresses of your own proxy in front
# of this server, comma- or space-separated IPs/CIDRs, or `private_ranges`. The Caddyfile imports the file
# written here. Anything else is refused, since the Caddyfile substitutes no text from it unchecked.
TRUSTED_PROXIES_FILE=/etc/caddy/generated/trusted-proxies.caddy
_ranges=""
for _r in $(printf '%s' "${TRUSTED_PROXIES:-}" | tr ',' ' '); do
  if [ "$_r" = private_ranges ] || printf '%s' "$_r" | grep -Eq '^[0-9A-Fa-f:.]+(/[0-9]{1,3})?$'; then
    _ranges="$_ranges $_r"
  else
    echo "ERROR: TRUSTED_PROXIES: '$_r' is not an IP address, a CIDR range or private_ranges." >&2
    exit 1
  fi
done
if [ -n "$_ranges" ]; then
  printf 'trusted_proxies static%s\ntrusted_proxies_strict\n' "$_ranges" > "$TRUSTED_PROXIES_FILE"
  echo "Trusting X-Forwarded-For from:$_ranges" >&2
else
  : > "$TRUSTED_PROXIES_FILE"
fi
envsubst '${PUBLIC_BASE_URL}' < /etc/caddy/templates/env-config.js.template > /etc/caddy/generated/env-config.js

exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
