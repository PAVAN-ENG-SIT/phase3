#!/usr/bin/env bash
set -euo pipefail

REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
REDIS_PORT="${REDIS_PORT:-6379}"
REDIS_PROXY_PASSWORD="${REDIS_PROXY_PASSWORD:-change_me_redis_proxy}"
REDIS_WATCHMAN_PASSWORD="${REDIS_WATCHMAN_PASSWORD:-change_me_redis_watchman}"
REDIS_BUILD_PASSWORD="${REDIS_BUILD_PASSWORD:-change_me_redis_build}"

redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" ACL SETUSER nidams_proxy on ">${REDIS_PROXY_PASSWORD}" "~security:requests" "~security:incidents" "-@all" "+xadd" "+ping"
redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" ACL SETUSER nidams_watchman on ">${REDIS_WATCHMAN_PASSWORD}" "~security:requests" "~security:incidents" "-@all" "+xreadgroup" "+xack" "+xgroup" "+xpending" "+xinfo" "+ping"
redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" ACL SETUSER build on ">${REDIS_BUILD_PASSWORD}" "~logs:*" "-@all" "+publish" "+ping"
echo "Redis ACL users configured."
