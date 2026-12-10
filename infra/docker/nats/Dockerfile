FROM nats:2.15.3-alpine

RUN apk add --no-cache gettext

COPY nats-server.conf.template /etc/nats/nats-server.conf.template
COPY docker-entrypoint.sh /docker-entrypoint.sh
# Unprivileged: the entrypoint renders /etc/nats/nats-server.conf at start, so that user must own
# the directory and the copy of the file the base image ships. No volume, ports above 1024.
RUN chmod +x /docker-entrypoint.sh \
  && addgroup -S nats \
  && adduser -S -D -H -G nats nats \
  && chown -R nats:nats /etc/nats

USER nats

ENTRYPOINT ["/docker-entrypoint.sh"]
