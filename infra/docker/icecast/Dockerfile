# Icecast streaming server for the Icecast output mode (v0.6.0). Alpine's own package, so no third-party
# base image; the config is rendered from a template at start (same pattern as ../nats), which keeps
# deploy/docker-compose.yml free of bind mounts.
FROM alpine:3.24.4

# `~2.5`: any 2.5.x package revision. An exact `=2.5.0-r0` pin breaks the build as soon as Alpine
# publishes -r1 (old revisions leave the repository); the Alpine tag above bounds what can arrive.
RUN apk add --no-cache "icecast~2.5" gettext \
  && mkdir -p /run/icecast \
  && chown icecast:icecast /run/icecast \
  # Icecast always opens an access log and has no switch for it. Its lines hold client addresses and
  # User-Agents, so it goes nowhere (the error log goes to stderr, see the template).
  && ln -s /dev/null /var/log/icecast/access.log

COPY icecast.xml.template /etc/icecast/icecast.xml.template
COPY docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

# Never root: Icecast refuses to run as root without <changeowner>, and nothing here needs it
# (port 8000, config rendered into /run/icecast).
USER icecast
EXPOSE 8000

ENTRYPOINT ["/docker-entrypoint.sh"]
