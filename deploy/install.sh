#!/bin/sh
# SPECTADO Pure Online Radio -- deployment helper.
#
# Prepares a ready-to-run deployment directory:
#   docker-compose.yml   the self-contained stack (published images, no bind mounts)
#   .env                 every secret generated for you + your answers (chmod 600)
#
#   curl -fsSL https://raw.githubusercontent.com/SPECTADO/pure-online-radio/main/deploy/install.sh | sh
#   sh install.sh --dir /opt/radio --domain radio.example.com --email me@example.com --start
#
# Re-running it in the same directory is the upgrade path: the compose file is refreshed and every
# value already in .env is KEPT (secrets are applied to the data volumes on first start -- generating
# new ones would lock the stack out of its own database/storage).
#
# POSIX sh; needs curl or wget (only when not run from a repo checkout) and openssl or /dev/urandom.
set -eu

REPO="SPECTADO/pure-online-radio"
REF="${SPECTADO_REF:-main}"

DIR=""
DOMAIN=""
DOMAIN_SET=0
EMAIL=""
BASE_URL=""
HTTP_PORT=""
HTTPS_PORT=""
ADMIN_USER=""
ADMIN_PASSWORD=""
TAG=""
SINGLE_FILE=0
START=""
ASSUME_YES=0

usage() {
  cat <<'EOF'
Usage: install.sh [options]

  --dir DIR             target directory (default: ./spectado-radio)
  --domain NAME         public domain -> automatic Let's Encrypt HTTPS (needs DNS + ports 80/443)
                        pass --domain "" for plain HTTP (LAN, or behind your own TLS proxy)
  --email ADDR          Let's Encrypt contact email (only with --domain)
  --public-url URL      origin users will open when no --domain is set
                        (default: http://localhost[:port]; e.g. http://192.168.1.10:8080)
  --http-port N         host HTTP port (default 80)
  --https-port N        host HTTPS port (default 443)
  --admin-user NAME     first admin's username (default: admin)
  --admin-password PW   first admin's password (default: generated)
  --tag TAG             image tag (default: latest; `edge` = newest main build, or a release like 0.1.0)
  --single-file         write the values INTO docker-compose.yml, so that one file is all you paste
                        into Portainer & co. (.env is still written, as the record the next run reuses)
  --start / --no-start  run `docker compose up -d` afterwards / don't (default: ask)
  -y, --yes             no questions: defaults for everything not given as an option
  -h, --help            this help

Environment: SPECTADO_REF (git ref the compose file is downloaded from, default: main)
EOF
}

die() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }
need_arg() { [ $# -ge 2 ] || die "option $1 needs a value"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) need_arg "$@"; DIR=$2; shift 2 ;;
    --domain) need_arg "$@"; DOMAIN=$2; DOMAIN_SET=1; shift 2 ;;
    --email) need_arg "$@"; EMAIL=$2; shift 2 ;;
    --public-url) need_arg "$@"; BASE_URL=$2; shift 2 ;;
    --http-port) need_arg "$@"; HTTP_PORT=$2; shift 2 ;;
    --https-port) need_arg "$@"; HTTPS_PORT=$2; shift 2 ;;
    --admin-user) need_arg "$@"; ADMIN_USER=$2; shift 2 ;;
    --admin-password) need_arg "$@"; ADMIN_PASSWORD=$2; shift 2 ;;
    --tag) need_arg "$@"; TAG=$2; shift 2 ;;
    --single-file) SINGLE_FILE=1; shift ;;
    --start) START=yes; shift ;;
    --no-start) START=no; shift ;;
    -y|--yes) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

# --- prompting --------------------------------------------------------------------------------
# `curl ... | sh` leaves stdin as the script itself, so questions go through the terminal directly.
TTY=""
if [ "$ASSUME_YES" -eq 0 ]; then
  if [ -t 0 ]; then TTY=/dev/stdin
  elif (: </dev/tty) 2>/dev/null; then TTY=/dev/tty
  fi
fi

# ask VAR "question" "default" -- keeps VAR if already set (by an option), else asks or takes the default.
ask() {
  _var=$1; _q=$2; _def=$3
  eval "_cur=\${$_var}"
  if [ -n "$_cur" ]; then return 0; fi
  if [ -n "$TTY" ]; then
    if [ -n "$_def" ]; then printf '%s [%s]: ' "$_q" "$_def" >&2; else printf '%s: ' "$_q" >&2; fi
    IFS= read -r _ans <"$TTY" || _ans=""
    [ -n "$_ans" ] || _ans=$_def
  else
    _ans=$_def
  fi
  eval "$_var=\$_ans"
}

rand_hex() { # rand_hex BYTES -> 2*BYTES lowercase hex chars
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'
  fi
}

# --- target directory + existing values -------------------------------------------------------
ask DIR "Install directory" "./spectado-radio"
mkdir -p "$DIR"
ENV_FILE="$DIR/.env"
COMPOSE_FILE="$DIR/docker-compose.yml"

if [ ! -f "$ENV_FILE" ] && [ -f "$COMPOSE_FILE" ]; then
  die "$COMPOSE_FILE exists but $ENV_FILE does not. The secrets of that install would be regenerated and
  no longer match its data volumes. Restore the .env (or move the old compose file away for a fresh install)."
fi

# existing KEY -> value already recorded in .env (empty if none)
existing() {
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}
# keep VAR KEY -- fill VAR from .env unless an option already set it
keep() {
  eval "_cur=\${$1}"
  [ -n "$_cur" ] || eval "$1=\$(existing $2)"
}

UPGRADE=0
if [ -f "$ENV_FILE" ]; then
  UPGRADE=1
  printf 'Found %s -- keeping its values (upgrade).\n' "$ENV_FILE" >&2
  [ "$DOMAIN_SET" -eq 1 ] || { DOMAIN=$(existing SITE_ADDRESS); DOMAIN_SET=1; }
  keep EMAIL ACME_EMAIL
  keep BASE_URL PUBLIC_BASE_URL
  keep HTTP_PORT WEBSERVER_HOST_PORT
  keep HTTPS_PORT WEBSERVER_HTTPS_PORT
  keep ADMIN_USER SEED_ADMIN_USERNAME
  keep ADMIN_PASSWORD SEED_ADMIN_PASSWORD
  keep TAG IMAGE_TAG
  # --domain given on an upgrade changes the origin too.
  if [ -n "$DOMAIN" ] && [ "$DOMAIN" != "$(existing SITE_ADDRESS)" ]; then BASE_URL="https://$DOMAIN"; fi
fi

# --- questions --------------------------------------------------------------------------------
if [ "$DOMAIN_SET" -eq 0 ]; then
  ask DOMAIN "Public domain for automatic HTTPS (empty = plain HTTP: LAN or behind your own proxy)" ""
fi
case "$DOMAIN" in
  *://*|*/*|*" "*) die "--domain takes a bare host name (radio.example.com), got: $DOMAIN" ;;
esac

ask HTTP_PORT "Host HTTP port" "80"
ask HTTPS_PORT "Host HTTPS port" "443"
case "$HTTP_PORT$HTTPS_PORT" in *[!0-9]*) die "ports must be numbers" ;; esac

if [ -n "$DOMAIN" ]; then
  [ -n "$EMAIL" ] || ask EMAIL "Let's Encrypt contact email (optional)" ""
  [ -n "$BASE_URL" ] || BASE_URL="https://$DOMAIN"
else
  if [ "$HTTP_PORT" = "80" ]; then _def_url="http://localhost"; else _def_url="http://localhost:$HTTP_PORT"; fi
  ask BASE_URL "Address users will open (scheme://host[:port])" "$_def_url"
fi
BASE_URL=${BASE_URL%/}
case "$BASE_URL" in
  http://?*|https://?*) ;;
  *) die "the public address must start with http:// or https://, got: $BASE_URL" ;;
esac

ask ADMIN_USER "Admin username" "admin"
GENERATED_ADMIN_PW=0
if [ -z "$ADMIN_PASSWORD" ]; then
  ask ADMIN_PASSWORD "Admin password (empty = generate one)" ""
  if [ -z "$ADMIN_PASSWORD" ]; then ADMIN_PASSWORD=$(rand_hex 10); GENERATED_ADMIN_PW=1; fi
fi
ask TAG "Image tag" "latest"

# Values are written unquoted into .env (and, with --single-file, into YAML): keep them to one plain token.
for _v in "$DOMAIN" "$EMAIL" "$BASE_URL" "$ADMIN_USER" "$ADMIN_PASSWORD" "$TAG"; do
  case "$_v" in
    *[[:space:]\"\'\$\#\\\`\{\}]*) die "values may not contain whitespace or any of \" ' \$ # \\ \` { } -- got: $_v" ;;
  esac
done

# --- secrets: reuse what .env already has, generate the rest ----------------------------------
secret() { # secret KEY BYTES [PREFIX]
  _old=$(existing "$1")
  if [ -n "$_old" ]; then printf '%s' "$_old"; else printf '%s%s' "${3:-}" "$(rand_hex "$2")"; fi
}
POSTGRES_PASSWORD=$(secret POSTGRES_PASSWORD 24)
REDIS_PASSWORD=$(secret REDIS_PASSWORD 24)
S3_ACCESS_KEY_ID=$(secret S3_ACCESS_KEY_ID 12 GK)
S3_SECRET_ACCESS_KEY=$(secret S3_SECRET_ACCESS_KEY 32)
GARAGE_RPC_SECRET=$(secret GARAGE_RPC_SECRET 32)
GARAGE_ADMIN_TOKEN=$(secret GARAGE_ADMIN_TOKEN 32)
API_NATS_PASSWORD=$(secret API_NATS_PASSWORD 24)
ENCODER_NATS_PASSWORD=$(secret ENCODER_NATS_PASSWORD 24)
CONTROL_PANEL_NATS_PASSWORD=$(secret CONTROL_PANEL_NATS_PASSWORD 24)
JWT_SECRET=$(secret JWT_SECRET 48)
ENCODER_CALLBACK_TOKEN=$(secret ENCODER_CALLBACK_TOKEN 32)
ICECAST_SOURCE_PASSWORD=$(secret ICECAST_SOURCE_PASSWORD 24)
ICECAST_ADMIN_PASSWORD=$(secret ICECAST_ADMIN_PASSWORD 24)
[ ${#S3_SECRET_ACCESS_KEY} -eq 64 ] || die "could not generate random secrets (no openssl and no usable /dev/urandom)"

# --- compose file -----------------------------------------------------------------------------
SCRIPT_DIR=""
case "$0" in */*) SCRIPT_DIR=$(cd "$(dirname "$0")" 2>/dev/null && pwd || true) ;; esac
TMP_COMPOSE="$COMPOSE_FILE.tmp.$$"
trap 'rm -f "$TMP_COMPOSE" "$TMP_COMPOSE.sed" "$TMP_COMPOSE.inlined"' EXIT
if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/docker-compose.yml" ] && grep -q 'pure-online-radio' "$SCRIPT_DIR/docker-compose.yml"; then
  cat "$SCRIPT_DIR/docker-compose.yml" >"$TMP_COMPOSE"   # run from a checkout: use the file next to this script
else
  URL="https://raw.githubusercontent.com/$REPO/$REF/deploy/docker-compose.yml"
  # HTTPS only, redirects included. BusyBox wget knows neither --https-only nor --max-redirect,
  # so those flags are passed only to a wget that lists them.
  if command -v curl >/dev/null 2>&1; then curl --proto '=https' --proto-redir '=https' -fsSL "$URL" -o "$TMP_COMPOSE"
  elif command -v wget >/dev/null 2>&1; then
    if wget --help 2>&1 | grep -q -- '--https-only'; then wget --https-only --max-redirect=5 -qO "$TMP_COMPOSE" "$URL"
    else wget -qO "$TMP_COMPOSE" "$URL"
    fi
  else die "need curl or wget to download $URL"
  fi
  grep -q '^services:' "$TMP_COMPOSE" || die "downloaded compose file looks wrong ($URL)"
fi

# --- .env -------------------------------------------------------------------------------------
# Variables this script does not manage (anything else already in .env) are carried over untouched.
MANAGED="PUBLIC_BASE_URL SITE_ADDRESS ACME_EMAIL WEBSERVER_HOST_PORT WEBSERVER_HTTPS_PORT IMAGE_TAG SEED_ADMIN_USERNAME SEED_ADMIN_PASSWORD POSTGRES_PASSWORD REDIS_PASSWORD S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY GARAGE_RPC_SECRET GARAGE_ADMIN_TOKEN API_NATS_PASSWORD ENCODER_NATS_PASSWORD CONTROL_PANEL_NATS_PASSWORD JWT_SECRET ENCODER_CALLBACK_TOKEN ICECAST_SOURCE_PASSWORD ICECAST_ADMIN_PASSWORD"
EXTRA=""
if [ -f "$ENV_FILE" ]; then
  _pat=$(printf '%s' "$MANAGED" | tr ' ' '|')
  EXTRA=$(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$ENV_FILE" | grep -Ev "^($_pat)=" || true)
fi

umask 077
{
  echo "# SPECTADO Pure Online Radio -- generated by deploy/install.sh. KEEP THIS FILE SAFE AND BACKED UP:"
  echo "# the secrets below are applied to the data volumes on first start and cannot simply be regenerated."
  echo "# Re-run install.sh in this directory to upgrade (values here are kept)."
  echo
  echo "# --- Public address ---"
  echo "PUBLIC_BASE_URL=$BASE_URL"
  if [ -n "$DOMAIN" ]; then echo "SITE_ADDRESS=$DOMAIN"; else echo "# SITE_ADDRESS=radio.example.com   # a real domain = automatic Let's Encrypt HTTPS"; fi
  if [ -n "$EMAIL" ]; then echo "ACME_EMAIL=$EMAIL"; else echo "# ACME_EMAIL="; fi
  echo "WEBSERVER_HOST_PORT=$HTTP_PORT"
  echo "WEBSERVER_HTTPS_PORT=$HTTPS_PORT"
  echo
  echo "# --- Images ---"
  echo "IMAGE_TAG=$TAG"
  echo
  echo "# --- First admin (control panel login). Changing the password here later has no effect unless"
  echo "# you also set SEED_ADMIN_RESET_PASSWORD=true for one start (lockout recovery: it also re-activates"
  echo "# the admin, restores role ADMIN and logs it out everywhere). Set it back to false afterwards --"
  echo "# the seed runs on every start and would reset the password each time. ---"
  echo "SEED_ADMIN_USERNAME=$ADMIN_USER"
  echo "SEED_ADMIN_PASSWORD=$ADMIN_PASSWORD"
  echo
  echo "# --- Generated secrets ---"
  echo "POSTGRES_PASSWORD=$POSTGRES_PASSWORD"
  echo "REDIS_PASSWORD=$REDIS_PASSWORD"
  echo "S3_ACCESS_KEY_ID=$S3_ACCESS_KEY_ID"
  echo "S3_SECRET_ACCESS_KEY=$S3_SECRET_ACCESS_KEY"
  echo "GARAGE_RPC_SECRET=$GARAGE_RPC_SECRET"
  echo "GARAGE_ADMIN_TOKEN=$GARAGE_ADMIN_TOKEN"
  echo "API_NATS_PASSWORD=$API_NATS_PASSWORD"
  echo "ENCODER_NATS_PASSWORD=$ENCODER_NATS_PASSWORD"
  echo "CONTROL_PANEL_NATS_PASSWORD=$CONTROL_PANEL_NATS_PASSWORD"
  echo "JWT_SECRET=$JWT_SECRET"
  echo "ENCODER_CALLBACK_TOKEN=$ENCODER_CALLBACK_TOKEN"
  echo "ICECAST_SOURCE_PASSWORD=$ICECAST_SOURCE_PASSWORD"
  echo "ICECAST_ADMIN_PASSWORD=$ICECAST_ADMIN_PASSWORD"
  if [ -n "$EXTRA" ]; then
    echo
    echo "# --- Your own additions (carried over) ---"
    printf '%s\n' "$EXTRA"
  fi
} >"$ENV_FILE.tmp.$$"
mv "$ENV_FILE.tmp.$$" "$ENV_FILE"
chmod 600 "$ENV_FILE"

# --- optional: inline every value into the compose file ---------------------------------------
if [ "$SINGLE_FILE" -eq 1 ]; then
  # For each KEY=VALUE in .env replace ${KEY}, ${KEY:-default} and ${KEY:?message} with the value.
  # Variables not in .env keep their ${VAR:-default} form, which Compose resolves on its own.
  : >"$TMP_COMPOSE.sed"
  grep -E '^[A-Za-z_][A-Za-z0-9_]*=.' "$ENV_FILE" | while IFS= read -r _line; do
    _k=${_line%%=*}
    _val=$(printf '%s' "${_line#*=}" | sed -e 's/[\\&|]/\\&/g')
    # shellcheck disable=SC2016  # literal ${...}: these are sed patterns, not shell expansions
    printf 's|\\${%s}|%s|g\ns|\\${%s:[-?][^}]*}|%s|g\n' "$_k" "$_val" "$_k" "$_val" >>"$TMP_COMPOSE.sed"
  done
  {
    echo "# GENERATED by deploy/install.sh --single-file: every setting and SECRET is inlined below."
    echo "# Paste this one file into Portainer (Stacks > Add stack > Web editor); no environment variables needed."
    echo "# Treat it like a password file. To upgrade, re-run install.sh --single-file (it reuses the .env next to it)."
    echo "#"
    sed -f "$TMP_COMPOSE.sed" "$TMP_COMPOSE"
  } >"$TMP_COMPOSE.inlined"
  mv "$TMP_COMPOSE.inlined" "$TMP_COMPOSE"
fi
mv "$TMP_COMPOSE" "$COMPOSE_FILE"
if [ "$SINGLE_FILE" -eq 1 ]; then chmod 600 "$COMPOSE_FILE"; else chmod 644 "$COMPOSE_FILE"; fi

# --- summary ----------------------------------------------------------------------------------
cat >&2 <<EOF

Done. Deployment prepared in: $DIR
  docker-compose.yml   $( [ "$SINGLE_FILE" -eq 1 ] && echo "self-contained, secrets inlined" || echo "the stack" )
  .env                 settings + generated secrets -- back it up

  Player:         $BASE_URL/
  Control panel:  $BASE_URL/manage/
  Admin login:    $ADMIN_USER / $( [ "$UPGRADE" -eq 1 ] && [ "$GENERATED_ADMIN_PW" -eq 0 ] && echo "(as recorded in .env)" || echo "$ADMIN_PASSWORD" )

Start / upgrade:  cd $DIR && docker compose pull && docker compose up -d
Portainer:        Stacks > Add stack > Web editor: paste docker-compose.yml, then
                  $( [ "$SINGLE_FILE" -eq 1 ] && echo "deploy (nothing else to load)." || echo "\"Load variables from .env file\" and pick $ENV_FILE." )
EOF

if [ -z "$START" ]; then
  START=no
  if [ -n "$TTY" ] && command -v docker >/dev/null 2>&1; then
    _yn=""
    ask _yn "Start the stack now? (y/N)" "n"
    case "$_yn" in y|Y|yes|YES) START=yes ;; esac
  fi
fi
if [ "$START" = yes ]; then
  command -v docker >/dev/null 2>&1 || die "docker not found -- install Docker (with the compose plugin) and run: cd $DIR && docker compose up -d"
  (cd "$DIR" && docker compose pull && docker compose up -d)
  printf '\nStarted. First start takes a minute (migrations, storage bootstrap). Status: cd %s && docker compose ps\n' "$DIR" >&2
fi
