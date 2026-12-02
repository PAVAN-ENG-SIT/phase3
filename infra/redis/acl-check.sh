#!/usr/bin/env bash
set -euo pipefail

REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
REDIS_PORT="${REDIS_PORT:-6379}"
REDIS_PROXY_PASSWORD="${REDIS_PROXY_PASSWORD:?REDIS_PROXY_PASSWORD must be set}"
REDIS_WATCHMAN_PASSWORD="${REDIS_WATCHMAN_PASSWORD:?REDIS_WATCHMAN_PASSWORD must be set}"
REDIS_BUILD_PASSWORD="${REDIS_BUILD_PASSWORD:?REDIS_BUILD_PASSWORD must be set}"
REDIS_API_PASSWORD="${REDIS_API_PASSWORD:?REDIS_API_PASSWORD must be set}"

CHECKS=0

assert_allowed() {
  local user="$1" pass="$2" desc="$3"
  shift 3
  CHECKS=$((CHECKS + 1))
  local out
  if ! out=$(REDISCLI_AUTH="$pass" redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" --no-auth-warning --user "$user" "$@" 2>&1); then
    echo "FAIL [$CHECKS] $desc (expected allowed, got error: $out)"
    exit 1
  fi
  if [[ "$out" == *"NOPERM"* || "$out" == *"ERR"* ]]; then
    echo "FAIL [$CHECKS] $desc (expected allowed, got: $out)"
    exit 1
  fi
  echo "PASS [$CHECKS] $desc"
}

assert_denied() {
  local user="$1" pass="$2" desc="$3"
  shift 3
  CHECKS=$((CHECKS + 1))
  local out
  out=$(REDISCLI_AUTH="$pass" redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" --no-auth-warning --user "$user" "$@" 2>&1 || true)
  if [[ "$out" != *"NOPERM"* ]]; then
    echo "FAIL [$CHECKS] $desc (expected NOPERM, got: $out)"
    exit 1
  fi
  echo "PASS [$CHECKS] $desc"
}

# nidams_proxy (5 checks)
assert_allowed "nidams_proxy" "$REDIS_PROXY_PASSWORD" "proxy XADD security:requests" XADD security:requests "*" ts "0" site_id "acl-check" ip "127.0.0.1" method "GET" path "/" query_length "0" status "200" bytes "0" duration_ms "1" user_agent "acl-check"
assert_allowed "nidams_proxy" "$REDIS_PROXY_PASSWORD" "proxy INCR security:acl-check:counter" INCR security:acl-check:counter
assert_denied  "nidams_proxy" "$REDIS_PROXY_PASSWORD" "proxy FLUSHALL denied" FLUSHALL
assert_denied  "nidams_proxy" "$REDIS_PROXY_PASSWORD" "proxy CONFIG GET denied" CONFIG GET "*"
assert_denied  "nidams_proxy" "$REDIS_PROXY_PASSWORD" "proxy ACL LIST denied" ACL LIST

# nidams_watchman (6 checks)
assert_allowed "nidams_watchman" "$REDIS_WATCHMAN_PASSWORD" "watchman XREADGROUP security:requests" XREADGROUP GROUP acl-check-group acl-check-consumer COUNT 1 STREAMS security:requests ">"
assert_allowed "nidams_watchman" "$REDIS_WATCHMAN_PASSWORD" "watchman XACK security:requests" XACK security:requests acl-check-group 0-0
assert_denied  "nidams_watchman" "$REDIS_WATCHMAN_PASSWORD" "watchman XADD security:requests denied" XADD security:requests "*" ts "0"
assert_allowed "nidams_watchman" "$REDIS_WATCHMAN_PASSWORD" "watchman XADD security:unregistered" XADD security:unregistered "*" ts "0" site_id "unknown"
assert_denied  "nidams_watchman" "$REDIS_WATCHMAN_PASSWORD" "watchman SET denied" SET security:acl-check:forbidden 1
assert_denied  "nidams_watchman" "$REDIS_WATCHMAN_PASSWORD" "watchman PUBLISH denied" PUBLISH logs:test "forbidden"

# build (3 checks)
assert_allowed "build" "$REDIS_BUILD_PASSWORD" "build XADD logs:x" XADD logs:x "*" line "acl-check" stage "log" ts "0"
assert_denied  "build" "$REDIS_BUILD_PASSWORD" "build XREAD denied" XREAD STREAMS logs:x 0
assert_denied  "build" "$REDIS_BUILD_PASSWORD" "build GET denied" GET logs:x

# nidams_api (7 checks)
assert_allowed "nidams_api" "$REDIS_API_PASSWORD" "api XRANGE logs:x" XRANGE logs:x - + COUNT 1
assert_allowed "nidams_api" "$REDIS_API_PASSWORD" "api XREAD logs:x" XREAD COUNT 1 STREAMS logs:x 0
assert_allowed "nidams_api" "$REDIS_API_PASSWORD" "api HKEYS deployments:owners" HKEYS deployments:owners
assert_allowed "nidams_api" "$REDIS_API_PASSWORD" "api XGROUP CREATE logs:x" XGROUP CREATE logs:x acl-api-group 0 MKSTREAM
assert_allowed "nidams_api" "$REDIS_API_PASSWORD" "api XREADGROUP logs:x" XREADGROUP GROUP acl-api-group acl-api-1 COUNT 1 STREAMS logs:x ">"
assert_allowed "nidams_api" "$REDIS_API_PASSWORD" "api XACK logs:x" XACK logs:x acl-api-group 0-0
assert_denied  "nidams_api" "$REDIS_API_PASSWORD" "api XADD logs:x denied" XADD logs:x "*" line "forbidden"

echo "All $CHECKS Redis ACL checks passed."
