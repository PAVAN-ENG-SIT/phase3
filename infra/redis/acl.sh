#!/usr/bin/env bash
set -euo pipefail

REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
REDIS_PORT="${REDIS_PORT:-6379}"
REDIS_ADMIN_PASSWORD="${REDIS_ADMIN_PASSWORD:?REDIS_ADMIN_PASSWORD must be set}"
REDIS_PROXY_PASSWORD="${REDIS_PROXY_PASSWORD:?REDIS_PROXY_PASSWORD must be set}"
REDIS_WATCHMAN_PASSWORD="${REDIS_WATCHMAN_PASSWORD:?REDIS_WATCHMAN_PASSWORD must be set}"
REDIS_BUILD_PASSWORD="${REDIS_BUILD_PASSWORD:?REDIS_BUILD_PASSWORD must be set}"

rcli() {
  REDISCLI_AUTH="$REDIS_ADMIN_PASSWORD" redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" --no-auth-warning "$@"
}

if [[ "${1:-}" == "--write-aclfile" ]]; then
  OUT_FILE="${2:?Specify output aclfile path}"
  cat > "$OUT_FILE" <<EOF
user default on >${REDIS_ADMIN_PASSWORD} ~* &* +@all
user nidams_proxy on >${REDIS_PROXY_PASSWORD} ~security:* -@all +ping +eval +evalsha +get +set +del +exists +expire +pexpire +pttl +ttl +incr +zadd +zcard +zcount +zrange +zrangebyscore +zremrangebyscore +xadd +publish
user nidams_watchman on >${REDIS_WATCHMAN_PASSWORD} ~security:requests ~security:incidents -@all +ping +xreadgroup +xack +xgroup +xpending +xinfo +xlen +xrange
user build on >${REDIS_BUILD_PASSWORD} ~logs:* -@all +ping +publish
EOF
  echo "Wrote Redis aclfile to $OUT_FILE"
  exit 0
fi

rcli ACL SETUSER nidams_proxy reset on ">${REDIS_PROXY_PASSWORD}" "~security:*" "-@all" \
  +ping +eval +evalsha +get +set +del +exists +expire +pexpire +pttl +ttl +incr \
  +zadd +zcard +zcount +zrange +zrangebyscore +zremrangebyscore +xadd +publish

rcli ACL SETUSER nidams_watchman reset on ">${REDIS_WATCHMAN_PASSWORD}" "~security:requests" "~security:incidents" "-@all" \
  +ping +xreadgroup +xack +xgroup +xpending +xinfo +xlen +xrange

rcli ACL SETUSER build reset on ">${REDIS_BUILD_PASSWORD}" "~logs:*" "-@all" +ping +publish

echo "Redis ACL users configured (runtime; use --write-aclfile for restart persistence)."
