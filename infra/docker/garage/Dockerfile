# One-shot init image for the `garage-init` service (docker-compose.yml). The official
# dxflrs/garage image is `scratch`-based (no shell), so the init script runs from a small
# alpine image instead and talks to the garage admin API over HTTP -- no garage binary needed.
FROM alpine:3.23

RUN apk add --no-cache curl jq

COPY init.sh /init.sh
RUN chmod +x /init.sh

# Unprivileged: the script only calls the Garage admin API and writes one temp file.
USER nobody

ENTRYPOINT ["/init.sh"]
