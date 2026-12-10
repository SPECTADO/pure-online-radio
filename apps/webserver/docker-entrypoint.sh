#!/bin/sh
set -e

# Step 1 of moving off root (docs/briefs/v0.8.5-non-root-containers.md). The container still starts as
# root so it can repair what an older image left behind: caddy_data (certificates), caddy_config and the
# generated env-config were written by root before 0.8.5, and the listener_log tmpfs is root-owned on
# every mount (its volume options say so until 0.9.0). Hand them to `caddy` and start over as that user;
# Caddy itself then never runs as root. Ports 80/443 need no root in a container.
# If the hand-over fails (read-only mount, a volume driver that refuses chown) Caddy keeps running as
# root, as it did before 0.8.5, and says so: a station without its web server is worse. Started as
# another user already (`user:` in compose, or the USER line that 0.9.0 adds): nothing to do here.
RUN_AS=1000:1000
if [ "$(id -u)" = "0" ] && [ "${WEBSERVER_DROPPED:-}" != "1" ]; then
  mkdir -p /etc/caddy/generated
  if volume-owner "$RUN_AS" /etc/caddy/generated /data /config /var/log/listeners; then
    export WEBSERVER_DROPPED=1
    exec su-exec "$RUN_AS" "$0" "$@"
  fi
  echo "WARNING: could not hand Caddy's volumes over to $RUN_AS; the web server keeps running as root." >&2
fi

mkdir -p /etc/caddy/generated
envsubst '${PUBLIC_BASE_URL}' < /etc/caddy/templates/env-config.js.template > /etc/caddy/generated/env-config.js

exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
