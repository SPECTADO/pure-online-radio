#!/bin/sh
set -e

# Random hex, used for every password the environment does not supply. Icecast's stock passwords are
# the well-known "hackme": a server must never come up with those, even on a private network.
rand_hex() { od -An -tx1 -N24 /dev/urandom | tr -d ' \n'; }

# The values land inside XML elements -- escape the five XML special characters so a generated or
# hand-picked secret can neither break the document nor change its structure.
escape_xml() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g' -e "s/'/\&apos;/g"
}

if [ -z "${ICECAST_SOURCE_PASSWORD:-}" ]; then
  ICECAST_SOURCE_PASSWORD=$(rand_hex)
  echo "icecast: ICECAST_SOURCE_PASSWORD is not set -- using a random one; no source can connect until it is set in .env" >&2
fi
if [ -z "${ICECAST_ADMIN_PASSWORD:-}" ]; then
  ICECAST_ADMIN_PASSWORD=$(rand_hex)
  echo "icecast: ICECAST_ADMIN_PASSWORD is not set -- using a random one; stats are unreadable until it is set in .env" >&2
fi

case "${ICECAST_MAX_LISTENERS:-}" in
  '' | *[!0-9]*) ICECAST_MAX_LISTENERS=1000 ;;
esac

ICECAST_SOURCE_PASSWORD=$(escape_xml "$ICECAST_SOURCE_PASSWORD")
ICECAST_ADMIN_PASSWORD=$(escape_xml "$ICECAST_ADMIN_PASSWORD")
# Relays are not used: a fresh random password on every start keeps that login closed.
ICECAST_RELAY_PASSWORD=$(rand_hex)
export ICECAST_SOURCE_PASSWORD ICECAST_ADMIN_PASSWORD ICECAST_RELAY_PASSWORD ICECAST_MAX_LISTENERS

# Private before the secrets are written into it.
umask 077
envsubst '${ICECAST_SOURCE_PASSWORD} ${ICECAST_ADMIN_PASSWORD} ${ICECAST_RELAY_PASSWORD} ${ICECAST_MAX_LISTENERS}' \
  < /etc/icecast/icecast.xml.template > /run/icecast/icecast.xml

exec icecast -c /run/icecast/icecast.xml
