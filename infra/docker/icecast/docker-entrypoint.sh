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
# Leading zeros would be read as octal by the arithmetic below ("08" is an error, "0100" is 64), and a huge
# number would overflow it: drop the zeros, and fall back to the default for 0 or more than 7 digits.
ICECAST_MAX_LISTENERS=$(printf '%s' "$ICECAST_MAX_LISTENERS" | sed 's/^0*//')
case "$ICECAST_MAX_LISTENERS" in
  '' | ????????*) ICECAST_MAX_LISTENERS=1000 ;;
esac

ICECAST_SOURCE_PASSWORD=$(escape_xml "$ICECAST_SOURCE_PASSWORD")
ICECAST_ADMIN_PASSWORD=$(escape_xml "$ICECAST_ADMIN_PASSWORD")
# Relays are not used: a fresh random password on every start keeps that login closed.
ICECAST_RELAY_PASSWORD=$(rand_hex)
# Listeners are limited per mount (ICECAST_MAX_LISTENERS on each of the two); the global client limit sits above
# both together, with room for the sources and the stats polls (see the template).
ICECAST_MAX_CLIENTS=$((ICECAST_MAX_LISTENERS * 2 + 16))
export ICECAST_SOURCE_PASSWORD ICECAST_ADMIN_PASSWORD ICECAST_RELAY_PASSWORD ICECAST_MAX_LISTENERS ICECAST_MAX_CLIENTS

# Private before the secrets are written into it.
umask 077
envsubst '${ICECAST_SOURCE_PASSWORD} ${ICECAST_ADMIN_PASSWORD} ${ICECAST_RELAY_PASSWORD} ${ICECAST_MAX_LISTENERS} ${ICECAST_MAX_CLIENTS}' \
  < /etc/icecast/icecast.xml.template > /run/icecast/icecast.xml

exec icecast -c /run/icecast/icecast.xml
