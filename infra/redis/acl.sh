#!/usr/bin/env bash
set -euo pipefail

REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
REDIS_PORT="${REDIS_PORT:-6379}"
REDIS_ADMIN_PASSWORD="${REDIS_ADMIN_PASSWORD:?REDIS_ADMIN_PASSWORD must be set}"
REDIS_PROXY_PASSWORD="${REDIS_PROXY_PASSWORD:?REDIS_PROXY_PASSWORD must be set}"
REDIS_WATCHMAN_PASSWORD="${REDIS_WATCHMAN_PASSWORD:?REDIS_WATCHMAN_PASSWORD must be set}"
REDIS_BUILD_PASSWORD="${REDIS_BUILD_PASSWORD:?REDIS_BUILD_PASSWORD must be set}"
REDIS_API_PASSWORD="${REDIS_API_PASSWORD:?REDIS_API_PASSWORD must be set}"

rcli() {
  local out
  if ! out=$(REDISCLI_AUTH="$REDIS_ADMIN_PASSWORD" redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" --no-auth-warning "$@" 2>&1); then
    echo "Redis command failed: $out" >&2
    exit 1
  fi
  if [[ "$out" == *"ERR"* || "$out" == *"WRONGPASS"* || "$out" == *"NOAUTH"* ]]; then
    echo "Redis ACL/AUTH error: $out" >&2
    exit 1
  fi
}

if [[ "${1:-}" == "--write-aclfile" ]]; then
  OUT_FILE="${2:?Specify output aclfile path}"
  cat > "$OUT_FILE" <<EOF
user default on >${REDIS_ADMIN_PASSWORD} ~* &* +@all
user nidams_proxy on >${REDIS_PROXY_PASSWORD} ~security:* -@all +ping +eval +evalsha +get +set +del +exists +expire +pexpire +pttl +ttl +incr +zadd +zcard +zcount +zrange +zrangebyscore +zremrangebyscore +xadd
user nidams_watchman on >${REDIS_WATCHMAN_PASSWORD} ~security:requests ~security:incidents -@all +ping +xreadgroup +xack +xgroup +xpending +xinfo +xlen +xrange (~security:unregistered -@all +xadd)
user build on >${REDIS_BUILD_PASSWORD} ~logs:* -@all +ping +xadd +expire
user nidams_api on >${REDIS_API_PASSWORD} ~deployments:owners ~logs:* -@all +ping +hget +hset +hexists +hsetnx +hdel +hkeys +xrange +xread +xlen +xgroup +xreadgroup +xack
EOF
  echo "Wrote Redis aclfile to $OUT_FILE"
  exit 0
fi

rcli ACL SETUSER default reset on ">${REDIS_ADMIN_PASSWORD}" "~*" "&*" "+@all"

rcli ACL SETUSER nidams_proxy reset on ">${REDIS_PROXY_PASSWORD}" "~security:*" "-@all" \
  +ping +eval +evalsha +get +set +del +exists +expire +pexpire +pttl +ttl +incr \
  +zadd +zcard +zcount +zrange +zrangebyscore +zremrangebyscore +xadd

rcli ACL SETUSER nidams_watchman reset on ">${REDIS_WATCHMAN_PASSWORD}" "~security:requests" "~security:incidents" "-@all" \
  +ping +xreadgroup +xack +xgroup +xpending +xinfo +xlen +xrange "(" "~security:unregistered" "-@all" "+xadd" ")"

rcli ACL SETUSER build reset on ">${REDIS_BUILD_PASSWORD}" "~logs:*" "-@all" +ping +xadd +expire

rcli ACL SETUSER nidams_api reset on ">${REDIS_API_PASSWORD}" "~deployments:owners" "~logs:*" "-@all" \
  +ping +hget +hset +hexists +hsetnx +hdel +hkeys +xrange +xread +xlen +xgroup +xreadgroup +xack

echo "Redis ACL users configured (default password set; use --write-aclfile for restart persistence)."
