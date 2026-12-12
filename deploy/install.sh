#!/bin/sh
# SPECTADO Pure Online Radio -- deployment helper.
#
# Prepares a ready-to-run deployment directory:
#   docker-compose.yml   the self-contained stack (published images, no bind mounts of config files)
#   .env                 every secret generated for you + your answers (chmod 600) -- or, if you choose so,
#                        no .env at all: every value is written into docker-compose.yml itself
#
#   curl -fsSL https://raw.githubusercontent.com/SPECTADO/pure-online-radio/main/deploy/install.sh | sh
#   sh install.sh --dir /opt/radio --domain radio.example.com --email me@example.com --start
#
# Re-running it in the same directory is the upgrade path: the compose file is refreshed and every
# value already recorded (in .env, or in the settings block of docker-compose.yml) is KEPT (secrets are
# applied to the data on first start -- generating new ones would lock the stack out of its own
# database/storage).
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
SETTINGS=""      # env | compose  (where the values live; "" = ask, or what the existing install uses)
DATA_DIR=""
DATA_DIR_SET=0
CREATE_DATA_DIR=""   # yes | no  (no = the Docker host is another machine: do not touch DIR here)
PROXY=""         # yes | no  (plain HTTP behind someone else's TLS proxy)
CLOUDFLARE=""    # yes | no  ("" = detect / ask)
TRUSTED=""       # TRUSTED_PROXIES: addresses of that proxy (comma-separated IPs/CIDRs or private_ranges)
TRUSTED_SET=0
START=""
ASSUME_YES=0

usage() {
  cat <<'EOF'
Usage: install.sh [options]

  --dir DIR             target directory (default: ./spectado-radio)
  --domain NAME         public domain -> automatic Let's Encrypt HTTPS (needs DNS + ports 80/443)
                        pass --domain "" for plain HTTP (LAN, or behind your own TLS proxy)
  --email ADDR          Let's Encrypt contact email (only with --domain)
  --behind-proxy        plain HTTP only: TLS ends at your own proxy in front (SSL offload: Cloudflare,
                        Traefik, nginx, ...). Implies --domain ""; give the proxy's address as --public-url
  --cloudflare / --no-cloudflare
                        that proxy is / is not Cloudflare (default: detected from the public address)
  --trusted-proxies LIST
                        addresses your proxy connects from (comma-separated IPs/CIDRs, or private_ranges):
                        the station then takes the real client address from X-Forwarded-For. Default behind
                        a proxy: private_ranges (plus Cloudflare's ranges for Cloudflare); "" = none
  --public-url URL      origin users will open when no --domain is set
                        (default: http://localhost[:port]; e.g. http://192.168.1.10:8080,
                        or https://radio.example.com behind a proxy)
  --http-port N         host HTTP port (default 80)
  --https-port N        host HTTPS port (default 443; only opened with --domain)
  --data-dir DIR        keep the database and the media storage in this host directory (DIR/postgres,
                        DIR/garage-meta, DIR/garage-data) instead of Docker volumes, e.g. for your backups.
                        New installs only. --data-dir "" = Docker volumes (the default)
  --no-create-data-dir  do not create or check --data-dir on THIS machine: Docker runs on another one
                        (the path must then be absolute; Docker creates the folders there on first start)
  --admin-user NAME     first admin's username (default: admin)
  --admin-password PW   first admin's password (default: generated)
  --tag TAG             image tag (default: latest; `edge` = newest main build, or a release like 0.1.0)
  --settings env|compose
                        where the settings and secrets are kept:
                          env      a .env file next to docker-compose.yml (default for new installs)
                          compose  inside docker-compose.yml: one file is everything, no .env
                                   (handy for Portainer & co., or when a hidden .env gets lost)
                        Default on a re-run: what the install already uses.
  --single-file         same as --settings compose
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
    --behind-proxy) PROXY=yes; DOMAIN=""; DOMAIN_SET=1; shift ;;
    --cloudflare) CLOUDFLARE=yes; shift ;;
    --no-cloudflare) CLOUDFLARE=no; shift ;;
    --trusted-proxies) need_arg "$@"; TRUSTED=$2; TRUSTED_SET=1; shift 2 ;;
    --public-url) need_arg "$@"; BASE_URL=$2; shift 2 ;;
    --http-port) need_arg "$@"; HTTP_PORT=$2; shift 2 ;;
    --https-port) need_arg "$@"; HTTPS_PORT=$2; shift 2 ;;
    --data-dir) need_arg "$@"; DATA_DIR=$2; DATA_DIR_SET=1; shift 2 ;;
    --no-create-data-dir) CREATE_DATA_DIR=no; shift ;;
    --admin-user) need_arg "$@"; ADMIN_USER=$2; shift 2 ;;
    --admin-password) need_arg "$@"; ADMIN_PASSWORD=$2; shift 2 ;;
    --tag) need_arg "$@"; TAG=$2; shift 2 ;;
    --settings) need_arg "$@"; SETTINGS=$2; shift 2 ;;
    --single-file) SETTINGS=compose; shift ;;
    --start) START=yes; shift ;;
    --no-start) START=no; shift ;;
    -y|--yes) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done
case "$SETTINGS" in ""|env|compose) ;; *) die "--settings takes env or compose, got: $SETTINGS" ;; esac
if [ "$PROXY" = yes ] && [ -n "$DOMAIN" ]; then die "--behind-proxy and --domain exclude each other"; fi

# --- prompting --------------------------------------------------------------------------------
# `curl ... | sh` leaves stdin as the script itself, so questions go through the terminal directly.
TTY=""
if [ "$ASSUME_YES" -eq 0 ]; then
  if [ -t 0 ]; then TTY=/dev/stdin
  elif (: </dev/tty) 2>/dev/null; then TTY=/dev/tty
  fi
fi

say() { printf '%s\n' "$*" >&2; }
# tell ... -- explanation printed only when questions are asked
tell() { [ -z "$TTY" ] || say "$@"; }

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

# ask_yn VAR "question" y|n -- sets VAR to yes/no unless already set.
ask_yn() {
  eval "_cur=\${$1}"
  [ -z "$_cur" ] || return 0
  if [ "$3" = y ]; then _hint="Y/n"; else _hint="y/N"; fi
  _a=""
  ask _a "$2 ($_hint)" "$3"
  case "$_a" in y|Y|yes|YES|Yes) eval "$1=yes" ;; n|N|no|NO|No) eval "$1=no" ;; *) die "please answer y or n, got: $_a" ;; esac
}

rand_hex() { # rand_hex BYTES -> 2*BYTES lowercase hex chars
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'
  fi
}

# --- Cloudflare detection (only used to pick a default answer and to warn) ---------------------
# Cloudflare's published ranges (https://www.cloudflare.com/ips-v4/ and /ips-v6/). A proxied ("orange cloud")
# record and a Cloudflare Tunnel both resolve to these.
CLOUDFLARE_V6="2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32"
CLOUDFLARE_V4="173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22"

ip2int() { # a.b.c.d -> integer
  _oifs=$IFS; IFS=.
  # shellcheck disable=SC2086  # splitting on dots is the point
  set -- $1
  IFS=$_oifs
  echo $(( ($1 << 24) + ($2 << 16) + ($3 << 8) + $4 ))
}

is_cloudflare_ip() {
  _ip=$(ip2int "$1")
  for _cidr in $CLOUDFLARE_V4; do
    _net=$(ip2int "${_cidr%/*}"); _bits=${_cidr#*/}
    _mask=$(( (0xFFFFFFFF << (32 - _bits)) & 0xFFFFFFFF ))
    [ $(( _ip & _mask )) -eq $(( _net & _mask )) ] && return 0
  done
  return 1
}

resolve_v4() { # host -> its IPv4 addresses, one per line (empty if it cannot be resolved here)
  {
    if command -v getent >/dev/null 2>&1; then getent ahostsv4 "$1" 2>/dev/null | awk '{print $1}'
    elif command -v dig >/dev/null 2>&1; then dig +short A "$1" 2>/dev/null
    elif command -v host >/dev/null 2>&1; then host -t A "$1" 2>/dev/null | awk '{print $NF}'
    elif command -v nslookup >/dev/null 2>&1; then nslookup "$1" 2>/dev/null | awk '/^Name:/{n=1} n && /^Address/{print $NF}'
    fi
  } | grep -E '^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$' | sort -u || true
}

url_host() { # scheme://host[:port][/path] -> host
  _h=${1#*://}; _h=${_h%%/*}; _h=${_h%%:*}; printf '%s' "$_h"
}

# --- target directory + existing values -------------------------------------------------------
ask DIR "Install directory" "./spectado-radio"
mkdir -p "$DIR"
DIR=$(cd "$DIR" && pwd)
ENV_FILE="$DIR/.env"
COMPOSE_FILE="$DIR/docker-compose.yml"

# Where an earlier run recorded its values:
#   compose  "# setting: KEY=value" lines in docker-compose.yml (--settings compose)
#   env      .env (also an install made with the old --single-file, which still wrote .env)
RECORD_PREFIX="# setting: "
PREV=""
SRC=""
SRC_PREFIX=""
if [ -f "$COMPOSE_FILE" ] && grep -q "^$RECORD_PREFIX" "$COMPOSE_FILE"; then
  PREV=compose; SRC=$COMPOSE_FILE; SRC_PREFIX=$RECORD_PREFIX
elif [ -f "$ENV_FILE" ]; then
  SRC=$ENV_FILE
  if grep -q 'GENERATED by deploy/install.sh --single-file' "$COMPOSE_FILE" 2>/dev/null; then PREV="compose"; else PREV="env"; fi
elif [ -f "$COMPOSE_FILE" ]; then
  die "$COMPOSE_FILE exists but there is no $ENV_FILE and no settings block in it. The secrets of that install
  would be regenerated and no longer match its data. Restore the .env (it is a hidden file: ls -a), or move the
  old compose file away for a fresh install."
fi

# existing KEY -> value already recorded (empty if none)
existing() {
  [ -n "$SRC" ] || return 0
  sed -n "s/^$SRC_PREFIX$1=//p" "$SRC" | tail -n 1
}
# keep VAR KEY -- fill VAR from the record unless an option already set it
keep() {
  eval "_cur=\${$1}"
  [ -n "$_cur" ] || eval "$1=\$(existing $2)"
}

UPGRADE=0
PG_DATA_DIR=""; GARAGE_META_DIR=""; GARAGE_DATA_DIR=""
if [ -n "$PREV" ]; then
  UPGRADE=1
  say "Found an existing install in $DIR -- keeping its values (upgrade)."
  if [ "$DOMAIN_SET" -eq 0 ]; then DOMAIN=$(existing SITE_ADDRESS); DOMAIN_SET=1; fi
  keep EMAIL ACME_EMAIL
  keep BASE_URL PUBLIC_BASE_URL
  keep HTTP_PORT WEBSERVER_HOST_PORT
  keep HTTPS_PORT WEBSERVER_HTTPS_PORT
  keep ADMIN_USER SEED_ADMIN_USERNAME
  keep ADMIN_PASSWORD SEED_ADMIN_PASSWORD
  keep TAG IMAGE_TAG
  [ "$TRUSTED_SET" -eq 1 ] || TRUSTED=$(existing TRUSTED_PROXIES)
  PG_DATA_DIR=$(existing PG_DATA_DIR)
  GARAGE_META_DIR=$(existing GARAGE_META_DIR)
  GARAGE_DATA_DIR=$(existing GARAGE_DATA_DIR)
  # --domain given on an upgrade changes the origin too.
  if [ -n "$DOMAIN" ] && [ "$DOMAIN" != "$(existing SITE_ADDRESS)" ]; then BASE_URL="https://$DOMAIN"; fi
fi

# --- where the settings live --------------------------------------------------------------------
if [ -z "$SETTINGS" ]; then
  if [ -n "$PREV" ]; then
    SETTINGS=$PREV
  else
    tell ""
    tell "Where should the settings and generated secrets be kept?"
    tell "  1) in a .env file next to docker-compose.yml -- docker compose reads it on its own. Note: .env is"
    tell "     a hidden file (macOS Finder and 'ls' do not show it), so copy and back it up together with the folder."
    tell "  2) inside docker-compose.yml -- one file holds everything, no .env. Handy for Portainer & co.;"
    tell "     treat that file like a password file."
    _s=""
    ask _s "Choose 1 or 2" "1"
    case "$_s" in 1|env) SETTINGS="env" ;; 2|compose) SETTINGS="compose" ;; *) die "please answer 1 or 2, got: $_s" ;; esac
  fi
fi

# --- how the site is served -----------------------------------------------------------------------
if [ "$DOMAIN_SET" -eq 0 ]; then
  tell ""
  tell "How will people reach the station?"
  tell "  1) HTTPS from this server: Caddy gets a Let's Encrypt certificate (needs a public domain, DNS"
  tell "     pointing here and ports 80/443 open to the internet)"
  tell "  2) plain HTTP only, behind your own TLS proxy (SSL offload: Cloudflare, Traefik, nginx, ...)"
  tell "  3) plain HTTP only, on a LAN or a test machine"
  _m=""
  ask _m "Choose 1, 2 or 3" "1"
  case "$_m" in
    1) ask DOMAIN "Public domain (e.g. radio.example.com)" ""
       [ -n "$DOMAIN" ] || die "HTTPS from this server needs a domain" ;;
    2) PROXY=yes ;;
    3) PROXY=no ;;
    *) die "please answer 1, 2 or 3, got: $_m" ;;
  esac
fi
case "$DOMAIN" in
  *://*|*/*|*" "*) die "--domain takes a bare host name (radio.example.com), got: $DOMAIN" ;;
esac

ask HTTP_PORT "Host HTTP port" "80"
if [ -n "$DOMAIN" ]; then ask HTTPS_PORT "Host HTTPS port" "443"; else [ -n "$HTTPS_PORT" ] || HTTPS_PORT=443; fi
case "$HTTP_PORT$HTTPS_PORT" in *[!0-9]*) die "ports must be numbers" ;; esac

if [ -n "$DOMAIN" ]; then
  [ -n "$EMAIL" ] || ask EMAIL "Let's Encrypt contact email (optional)" ""
  [ -n "$BASE_URL" ] || BASE_URL="https://$DOMAIN"
elif [ "$PROXY" = yes ]; then
  ask BASE_URL "Address users open at your proxy (e.g. https://radio.example.com)" ""
  [ -n "$BASE_URL" ] || die "behind a proxy, give the address users open (--public-url https://...)"
else
  if [ "$HTTP_PORT" = "80" ]; then _def_url="http://localhost"; else _def_url="http://localhost:$HTTP_PORT"; fi
  ask BASE_URL "Address users will open (scheme://host[:port])" "$_def_url"
fi
BASE_URL=${BASE_URL%/}
case "$BASE_URL" in
  http://?*|https://?*) ;;
  *) die "the public address must start with http:// or https://, got: $BASE_URL" ;;
esac

# Cloudflare: asked only when this run is choosing how the site is served (not on a plain upgrade).
if [ "$PROXY" = yes ] || [ -n "$CLOUDFLARE" ]; then
  if [ -z "$CLOUDFLARE" ]; then
    _host=$(url_host "$BASE_URL")
    _cf=n
    for _ip in $(resolve_v4 "$_host"); do
      if is_cloudflare_ip "$_ip"; then _cf=y; break; fi
    done
    if [ "$_cf" = y ]; then say "$_host resolves to Cloudflare addresses."; fi
    ask_yn CLOUDFLARE "Is the proxy in front Cloudflare (proxied record or Cloudflare Tunnel)?" "$_cf"
  fi
fi

# Trusted proxies: asked with the proxy question. The default covers a proxy on this host or the LAN
# (private addresses: Docker hands a same-host connection over from a private gateway address) and, for
# Cloudflare, its edge (a Tunnel connects from cloudflared, which is private again).
if [ "$PROXY" = yes ] && [ "$TRUSTED_SET" -eq 0 ]; then
  if [ "$CLOUDFLARE" = yes ]; then _def_trusted="$(printf '%s' "$CLOUDFLARE_V4 $CLOUDFLARE_V6" | tr ' ' ','),private_ranges"
  else _def_trusted="private_ranges"; fi
  tell ""
  tell "The station takes a visitor's real address from the proxy's X-Forwarded-For header, but only from"
  tell "addresses you trust: list the ones your proxy connects from (comma-separated IPs/CIDRs;"
  tell "private_ranges = any private address, e.g. a proxy on this host or the LAN). Anything that can connect"
  tell "from a trusted address can claim any client address. \"none\" = do not trust any."
  ask TRUSTED "Trusted proxy addresses" "$_def_trusted"
  [ "$TRUSTED" != none ] || TRUSTED=""
fi
case "$TRUSTED" in *[!0-9A-Fa-z:./,_]*) die "--trusted-proxies takes comma-separated IPs/CIDRs or private_ranges, got: $TRUSTED" ;; esac

# --- data directory -----------------------------------------------------------------------------
if [ "$UPGRADE" -eq 1 ]; then
  if [ "$DATA_DIR_SET" -eq 1 ]; then
    if [ -n "$DATA_DIR" ]; then _want="$(cd "$DATA_DIR" 2>/dev/null && pwd || echo "${DATA_DIR%/}")/postgres"; else _want=""; fi
    if [ "$_want" != "$PG_DATA_DIR" ]; then
      die "--data-dir cannot change where an existing install keeps its data: nothing would be moved, and the
  stack would start with an empty database and library. Keep it as it is ($( [ -n "$PG_DATA_DIR" ] && dirname "$PG_DATA_DIR" || echo "Docker volumes" )), or
  move the data yourself (README \"Deployment\" > \"Data in a host directory\")."
    fi
  fi
else
  if [ "$DATA_DIR_SET" -eq 0 ]; then
    tell ""
    tell "The database and the media library live in Docker volumes by default. You can keep them in a"
    tell "host directory instead, e.g. one your backups already cover (subfolders postgres, garage-meta, garage-data)."
    ask DATA_DIR "Data directory (empty = Docker volumes)" ""
  fi
  if [ -n "$DATA_DIR" ]; then
    case "$DATA_DIR" in *[[:space:]\"\'\$\#\\\`\{\}:]*) die "the data directory may not contain whitespace, a colon or any of \" ' \$ # \\ \` { }" ;; esac
    ask_yn CREATE_DATA_DIR "Create it on this machine? Answer n when Docker runs on another machine" y
    if [ "$CREATE_DATA_DIR" = yes ]; then
      mkdir -p "$DATA_DIR"
      DATA_DIR=$(cd "$DATA_DIR" && pwd)
    else
      DATA_DIR=${DATA_DIR%/}
      case "$DATA_DIR" in /?*) ;; *) die "a data directory on another machine must be an absolute path (/srv/radio-data), got: $DATA_DIR" ;; esac
    fi
    PG_DATA_DIR="$DATA_DIR/postgres"
    GARAGE_META_DIR="$DATA_DIR/garage-meta"
    GARAGE_DATA_DIR="$DATA_DIR/garage-data"
    if [ "$CREATE_DATA_DIR" = yes ]; then
      for _d in "$PG_DATA_DIR" "$GARAGE_META_DIR" "$GARAGE_DATA_DIR"; do
        if [ -d "$_d" ] && [ -n "$(ls -A "$_d" 2>/dev/null)" ]; then
          die "$_d is not empty. Its data was made with other secrets and would not open with new ones. Choose
  an empty directory, or re-run install.sh in the old install directory (where its .env or compose file is)."
        fi
        mkdir -p "$_d"
      done
    else
      say "Not creating $DATA_DIR here. On the Docker host it must be empty or missing (Docker creates the"
      say "folders on the first start) and allow chown."
    fi
  fi
fi

ask ADMIN_USER "Admin username" "admin"
GENERATED_ADMIN_PW=0
if [ -z "$ADMIN_PASSWORD" ]; then
  ask ADMIN_PASSWORD "Admin password (empty = generate one)" ""
  if [ -z "$ADMIN_PASSWORD" ]; then ADMIN_PASSWORD=$(rand_hex 10); GENERATED_ADMIN_PW=1; fi
fi
ask TAG "Image tag" "latest"

# Values are written unquoted into .env (and into YAML with --settings compose): keep them to one plain token.
for _v in "$DOMAIN" "$EMAIL" "$BASE_URL" "$ADMIN_USER" "$ADMIN_PASSWORD" "$TAG" "$PG_DATA_DIR" "$GARAGE_META_DIR" "$GARAGE_DATA_DIR"; do
  case "$_v" in
    *[[:space:]\"\'\$\#\\\`\{\}]*) die "values may not contain whitespace or any of \" ' \$ # \\ \` { } -- got: $_v" ;;
  esac
done

# --- secrets: reuse what is already recorded, generate the rest --------------------------------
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
TMP_VALUES="$DIR/.values.tmp.$$"
trap 'rm -f "$TMP_COMPOSE" "$TMP_COMPOSE.sed" "$TMP_COMPOSE.inlined" "$TMP_VALUES"' EXIT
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

# --- the values ---------------------------------------------------------------------------------
# Variables this script does not manage (anything else already recorded) are carried over untouched.
MANAGED="TRUSTED_PROXIES PUBLIC_BASE_URL SITE_ADDRESS ACME_EMAIL WEBSERVER_HOST_PORT WEBSERVER_HTTPS_PORT WEBSERVER_HTTPS_PUBLISH IMAGE_TAG PG_DATA_DIR GARAGE_META_DIR GARAGE_DATA_DIR SEED_ADMIN_USERNAME SEED_ADMIN_PASSWORD POSTGRES_PASSWORD REDIS_PASSWORD S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY GARAGE_RPC_SECRET GARAGE_ADMIN_TOKEN API_NATS_PASSWORD ENCODER_NATS_PASSWORD CONTROL_PANEL_NATS_PASSWORD JWT_SECRET ENCODER_CALLBACK_TOKEN ICECAST_SOURCE_PASSWORD ICECAST_ADMIN_PASSWORD"
EXTRA=""
if [ -n "$SRC" ]; then
  _pat=$(printf '%s' "$MANAGED" | tr ' ' '|')
  EXTRA=$(sed -n "s/^$SRC_PREFIX\([A-Za-z_][A-Za-z0-9_]*=\)/\1/p" "$SRC" | grep -Ev "^($_pat)=" || true)
fi

umask 077
{
  echo "# --- Public address ---"
  echo "PUBLIC_BASE_URL=$BASE_URL"
  if [ -n "$DOMAIN" ]; then echo "SITE_ADDRESS=$DOMAIN"; else echo "# SITE_ADDRESS=radio.example.com   # a real domain = automatic Let's Encrypt HTTPS"; fi
  if [ -n "$EMAIL" ]; then echo "ACME_EMAIL=$EMAIL"; else echo "# ACME_EMAIL="; fi
  echo "WEBSERVER_HOST_PORT=$HTTP_PORT"
  echo "WEBSERVER_HTTPS_PORT=$HTTPS_PORT"
  if [ -z "$DOMAIN" ]; then
    echo "# Plain HTTP: nothing serves HTTPS, so the HTTPS port is not opened on the host (a random port on"
    echo "# 127.0.0.1 instead; it leaves 443 free for a proxy on this machine). Remove this line with a domain."
    echo "WEBSERVER_HTTPS_PUBLISH=127.0.0.1::443"
  fi
  echo "# Your own proxy in front: the addresses it connects from (IPs/CIDRs, comma-separated, or private_ranges)."
  echo "# The real client address is then taken from its X-Forwarded-For header."
  if [ -n "$TRUSTED" ]; then echo "TRUSTED_PROXIES=$TRUSTED"; else echo "# TRUSTED_PROXIES="; fi
  echo
  echo "# --- Data: database and media storage in host directories (unset = Docker volumes) ---"
  if [ -n "$PG_DATA_DIR" ]; then echo "PG_DATA_DIR=$PG_DATA_DIR"; else echo "# PG_DATA_DIR="; fi
  if [ -n "$GARAGE_META_DIR" ]; then echo "GARAGE_META_DIR=$GARAGE_META_DIR"; else echo "# GARAGE_META_DIR="; fi
  if [ -n "$GARAGE_DATA_DIR" ]; then echo "GARAGE_DATA_DIR=$GARAGE_DATA_DIR"; else echo "# GARAGE_DATA_DIR="; fi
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
} >"$TMP_VALUES"

if [ "$SETTINGS" = env ]; then
  {
    echo "# SPECTADO Pure Online Radio -- generated by deploy/install.sh. KEEP THIS FILE SAFE AND BACKED UP:"
    echo "# the secrets below are applied to the data on first start and cannot simply be regenerated."
    echo "# It is a hidden file: copy it together with docker-compose.yml. Re-run install.sh in this"
    echo "# directory to upgrade (values here are kept)."
    echo
    cat "$TMP_VALUES"
  } >"$ENV_FILE.tmp.$$"
  mv "$ENV_FILE.tmp.$$" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  mv "$TMP_COMPOSE" "$COMPOSE_FILE"
  chmod 644 "$COMPOSE_FILE"
else
  # Every value goes INTO the compose file: for each KEY=VALUE replace ${KEY}, ${KEY:-default} and
  # ${KEY:?message} with the value. Variables not recorded keep their ${VAR:-default} form, which
  # Compose resolves on its own. `[^}$]`: a default that holds another ${...} (one level of nesting)
  # is left for the second pass, after the inner one was replaced.
  : >"$TMP_COMPOSE.sed"
  grep -E '^[A-Za-z_][A-Za-z0-9_]*=.' "$TMP_VALUES" | while IFS= read -r _line; do
    _k=${_line%%=*}
    _val=$(printf '%s' "${_line#*=}" | sed -e 's/[\\&|]/\\&/g')
    # shellcheck disable=SC2016  # literal ${...}: these are sed patterns, not shell expansions
    printf 's|\\${%s}|%s|g\ns|\\${%s:[-?][^}$]*}|%s|g\n' "$_k" "$_val" "$_k" "$_val" >>"$TMP_COMPOSE.sed"
  done
  {
    echo "# GENERATED by deploy/install.sh --settings compose: every setting and SECRET is inlined below,"
    echo "# there is no .env. Paste this one file into Portainer (Stacks > Add stack > Web editor), or run"
    echo "# 'docker compose up -d' next to it. Treat it like a password file and back it up."
    echo "#"
    echo "# The settings block right below is what install.sh reads back on its next run (upgrade): to change"
    echo "# a value for good, edit it HERE and re-run install.sh in this directory -- edits anywhere else in"
    echo "# this file are overwritten by the next run. Add your own variables the same way (# setting: KEY=value)."
    echo "#"
    grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$TMP_VALUES" | sed "s/^/$RECORD_PREFIX/"
    echo "#"
    sed -f "$TMP_COMPOSE.sed" "$TMP_COMPOSE" | sed -f "$TMP_COMPOSE.sed"
  } >"$TMP_COMPOSE.inlined"
  mv "$TMP_COMPOSE.inlined" "$COMPOSE_FILE"
  chmod 600 "$COMPOSE_FILE"
  rm -f "$TMP_COMPOSE"
  # A .env from before is no longer read by this script. Docker compose would still read it, which is
  # harmless (every value is inlined) but confusing: move it out of the way, visibly, without deleting it.
  if [ -f "$ENV_FILE" ]; then
    _old="$DIR/old-env-$(date +%Y%m%d-%H%M%S).txt"
    mv "$ENV_FILE" "$_old"
    say "Moved the old .env to $_old: everything is in docker-compose.yml now. Delete it once you"
    say "have checked the new install."
  fi
fi

# --- summary ----------------------------------------------------------------------------------
if [ "$SETTINGS" = env ]; then
  _files="  docker-compose.yml   the stack
  .env                 settings + generated secrets -- a HIDDEN file (ls -a): back it up and copy it
                       together with docker-compose.yml; without it the stack does not start"
  _portainer="\"Load variables from .env file\" and pick $ENV_FILE."
else
  _files="  docker-compose.yml   the stack with every setting and secret inlined (no .env) -- back it up"
  _portainer="deploy (nothing else to load)."
fi
if [ -n "$PG_DATA_DIR" ]; then
  _data="  Data:           ${DATA_DIR:-$(dirname "$PG_DATA_DIR")} (postgres, garage-meta, garage-data)
                  Back it up with the stack stopped, or use pg_dump for the database."
else
  _data="  Data:           Docker volumes (pg_data, garage_meta, garage_data)"
fi
cat >&2 <<EOF

Done. Deployment prepared in: $DIR
$_files

  Player:         $BASE_URL/
  Control panel:  $BASE_URL/manage/
  Admin login:    $ADMIN_USER / $( [ "$UPGRADE" -eq 1 ] && [ "$GENERATED_ADMIN_PW" -eq 0 ] && echo "(as recorded before)" || echo "$ADMIN_PASSWORD" )
$_data

Start / upgrade:  cd $DIR && docker compose pull && docker compose up -d
Portainer:        Stacks > Add stack > Web editor: paste docker-compose.yml, then
                  $_portainer
EOF

if [ "$PROXY" = yes ]; then
  cat >&2 <<EOF

Behind your proxy:
  - Point it at http://<this host>:$HTTP_PORT, with WebSockets allowed (live mic, live panel updates).
    This server serves plain HTTP only; port 443 is not opened here.
$( if [ -n "$TRUSTED" ]; then
  echo "  - Real client addresses are taken from X-Forwarded-For when the request comes from: $TRUSTED"
  echo "    Your proxy must set or append that header (Traefik, nginx and Cloudflare do). If the web server's"
  echo "    log shows the proxy's address as the client, add the address it connects from."
else
  echo "  - No trusted proxy: the station sees the proxy's address, not the listener's (HLS listener counts"
  echo "    come out low, login rate limits are shared). Set TRUSTED_PROXIES to fix that."
fi )
EOF
fi
if [ "$CLOUDFLARE" = yes ]; then
  _cfport=""
  case "$HTTP_PORT" in 80|8080|8880|2052|2082|2086|2095) ;; *)
    _cfport="
  - Port $HTTP_PORT: Cloudflare's proxy only reaches an HTTP origin on 80, 8080, 8880, 2052, 2082, 2086
    or 2095. Use one of those, or a Cloudflare Tunnel (which can use any port)." ;;
  esac
  cat >&2 <<EOF

Cloudflare -- check these:
  - Icecast (/stream/low, /stream/high) is an endless audio download through Cloudflare. Its terms for
    the self-serve plans restrict serving audio and video through the proxy, and long connections can
    be cut. Prefer the HLS output; if you turn the Icecast output on, test that listening is not cut off.
  - SSL/TLS mode: the origin speaks plain HTTP, so use "Flexible" (or a Cloudflare Tunnel to
    http://<this host>:$HTTP_PORT). "Full"/"Strict" will not connect.$_cfport
  - Network > WebSockets must stay on (live mic, live panel updates).
  - Uploads: Cloudflare accepts request bodies up to 100 MB (Free and Pro plans); the library accepts
    files up to 200 MB, so bigger files fail through Cloudflare.
  - Caching: do not "Cache Everything" for /hls/*: the playlists (.m3u8) change every few seconds.
EOF
fi

if [ -z "$START" ]; then
  START=no
  if [ -n "$TTY" ] && command -v docker >/dev/null 2>&1; then
    ask_yn START "Start the stack now?" n
  fi
fi
if [ "$START" = yes ]; then
  command -v docker >/dev/null 2>&1 || die "docker not found -- install Docker (with the compose plugin) and run: cd $DIR && docker compose up -d"
  (cd "$DIR" && docker compose pull && docker compose up -d)
  printf '\nStarted. First start takes a minute (migrations, storage bootstrap). Status: cd %s && docker compose ps\n' "$DIR" >&2
fi
