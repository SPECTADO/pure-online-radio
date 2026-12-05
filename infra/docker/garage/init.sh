#!/bin/sh
# Idempotent one-shot bootstrap for a single-node Garage, via its admin API (v2).
# Safe to run on every `docker compose up`: each step first checks whether it is already done.
#
#   1. layout  -- assign the (only) node a zone + capacity and apply it, unless it already has a role
#   2. key     -- import the S3 access key from .env (fixed id + secret), unless it already exists
#   3. bucket  -- create S3_BUCKET, unless it already exists
#   4. grant   -- give the key read/write/owner on the bucket (idempotent by nature)
set -eu

: "${GARAGE_ADMIN_URL:?}" "${GARAGE_ADMIN_TOKEN:?}" "${S3_ACCESS_KEY_ID:?}" "${S3_SECRET_ACCESS_KEY:?}" "${S3_BUCKET:?}"
CAPACITY="${GARAGE_CAPACITY_BYTES:-1000000000000}"   # only used for partition balancing; irrelevant on one node
ZONE="${GARAGE_ZONE:-dc1}"

# Garage rejects anything but this format at import time with a vague error -- fail early with a clear one.
case "$S3_ACCESS_KEY_ID" in
  GK[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
  *) echo "garage-init: S3_ACCESS_KEY_ID must be 'GK' followed by 24 lowercase hex characters (e.g. from: echo GK\$(openssl rand -hex 12))" >&2; exit 1 ;;
esac
if ! printf '%s' "$S3_SECRET_ACCESS_KEY" | grep -Eq '^[0-9a-f]{64}$'; then
  echo "garage-init: S3_SECRET_ACCESS_KEY must be 64 lowercase hex characters (e.g. from: openssl rand -hex 32)" >&2
  exit 1
fi

# api METHOD PATH [JSON_BODY] -> prints the response body; sets HTTP_CODE via a temp file (POSIX sh has no subshell-safe globals).
BODY_FILE=$(mktemp)
api() {
  method=$1; path=$2; data=${3:-}
  if [ -n "$data" ]; then
    HTTP_CODE=$(curl -sS -o "$BODY_FILE" -w '%{http_code}' -X "$method" \
      -H "Authorization: Bearer $GARAGE_ADMIN_TOKEN" -H 'Content-Type: application/json' \
      --data "$data" "$GARAGE_ADMIN_URL$path")
  else
    HTTP_CODE=$(curl -sS -o "$BODY_FILE" -w '%{http_code}' -X "$method" \
      -H "Authorization: Bearer $GARAGE_ADMIN_TOKEN" "$GARAGE_ADMIN_URL$path")
  fi
}
must() { # must <expected-code-regex> <what>
  if ! printf '%s' "$HTTP_CODE" | grep -Eq "^($1)$"; then
    echo "garage-init: $2 failed (HTTP $HTTP_CODE): $(cat "$BODY_FILE")" >&2
    exit 1
  fi
}

# --- 1. layout -------------------------------------------------------------
api GET /v2/GetClusterStatus; must 200 "GetClusterStatus"
NODE_ID=$(jq -r '.nodes[0].id' "$BODY_FILE")
HAS_ROLE=$(jq -r '.nodes[0].role != null' "$BODY_FILE")
if [ "$HAS_ROLE" = "true" ]; then
  echo "garage-init: layout already applied for node ${NODE_ID%"${NODE_ID#????????????}"}"
else
  api GET /v2/GetClusterLayout; must 200 "GetClusterLayout"
  NEXT=$(( $(jq -r '.version' "$BODY_FILE") + 1 ))
  api POST /v2/UpdateClusterLayout \
    "$(jq -nc --arg id "$NODE_ID" --arg zone "$ZONE" --argjson cap "$CAPACITY" '{roles:[{id:$id,zone:$zone,capacity:$cap,tags:[]}]}')"
  must 200 "UpdateClusterLayout"
  api POST /v2/ApplyClusterLayout "$(jq -nc --argjson v "$NEXT" '{version:$v}')"; must 200 "ApplyClusterLayout"
  echo "garage-init: applied single-node layout (version $NEXT)"
fi

# A fresh layout needs a moment before the cluster reports quorum; S3 calls fail until then.
i=0
until [ "$(curl -s -o /dev/null -w '%{http_code}' "$GARAGE_ADMIN_URL/health")" = "200" ]; do
  i=$((i + 1))
  if [ "$i" -gt 30 ]; then echo "garage-init: cluster did not become healthy within 30s" >&2; exit 1; fi
  sleep 1
done

# --- 2. access key ---------------------------------------------------------
api GET "/v2/GetKeyInfo?id=$S3_ACCESS_KEY_ID&showSecretKey=true"
if [ "$HTTP_CODE" = "200" ]; then
  if [ "$(jq -r '.secretAccessKey' "$BODY_FILE")" != "$S3_SECRET_ACCESS_KEY" ]; then
    echo "garage-init: key $S3_ACCESS_KEY_ID already exists in Garage with a DIFFERENT secret than S3_SECRET_ACCESS_KEY." >&2
    echo "garage-init: .env changes do not update an initialized Garage -- see README 'Rotated a password'." >&2
    exit 1
  fi
  echo "garage-init: access key already present"
else
  must 404 "GetKeyInfo"
  api POST /v2/ImportKey \
    "$(jq -nc --arg id "$S3_ACCESS_KEY_ID" --arg s "$S3_SECRET_ACCESS_KEY" '{accessKeyId:$id,secretAccessKey:$s,name:"spectado-api"}')"
  must 200 "ImportKey"
  echo "garage-init: imported access key"
fi

# --- 3. bucket -------------------------------------------------------------
api GET "/v2/GetBucketInfo?globalAlias=$S3_BUCKET"
if [ "$HTTP_CODE" = "200" ]; then
  echo "garage-init: bucket already present"
else
  must 404 "GetBucketInfo"
  api POST /v2/CreateBucket "$(jq -nc --arg a "$S3_BUCKET" '{globalAlias:$a}')"; must 200 "CreateBucket"
  echo "garage-init: created bucket $S3_BUCKET"
fi
BUCKET_ID=$(jq -r '.id' "$BODY_FILE")

# --- 4. grant --------------------------------------------------------------
api POST /v2/AllowBucketKey \
  "$(jq -nc --arg b "$BUCKET_ID" --arg k "$S3_ACCESS_KEY_ID" '{bucketId:$b,accessKeyId:$k,permissions:{read:true,write:true,owner:true}}')"
must 200 "AllowBucketKey"
echo "garage-init: key granted read/write/owner on $S3_BUCKET -- done"
