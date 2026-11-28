#!/usr/bin/env bash
set -euo pipefail

REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
REDIS_PORT="${REDIS_PORT:-6379}"
REDIS_PROXY_PASSWORD="${REDIS_PROXY_PASSWORD:-change_me_redis_proxy}"
REDIS_WATCHMAN_PASSWORD="${REDIS_WATCHMAN_PASSWORD:-change_me_redis_watchman}"

echo "Checking nidams_proxy..."
redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" --user nidams_proxy --pass "$REDIS_PROXY_PASSWORD" PING
echo "Checking nidams_watchman..."
redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" --user nidams_watchman --pass "$REDIS_WATCHMAN_PASSWORD" PING
echo "ACL check passed."
