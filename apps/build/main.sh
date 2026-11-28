#!/usr/bin/env bash
set -euo pipefail

exec timeout --kill-after=30 "${BUILD_TIMEOUT_SECONDS:-900}" node /home/app/script.js
