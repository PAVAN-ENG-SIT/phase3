# Phase 3 Hybrid Integration Report

**Branch:** `phase3-fixes` (uncommitted, unpushed)

## Test & Verification Counts

| Suite / Check | Command | Result |
|---|---|---|
| `apps/build` (Node `v20.19.6`) | `npm test` (`node --test`) | **2 passed, 0 failed** (`rediss://` TLS, `S3_BUCKET`/`AWS_REGION`/slug validation) |
| `apps/api` (Node `v20.19.6`) | `npm test` (`node --test`) | **1 passed, 0 failed** (uses `CLOUD_REDIS_URL`, `HSETNX`, 401/400/409/502/200, socket subscribe) |
| `apps/edge-proxy` (Node `v20.19.6`) | `npm test` (`node --test`) | **5 passed, 0 failed** (includes real local origin `/__outputs/shop1/index.html` -> `200`) |
| `services/watchman` | `.\.venv\Scripts\python.exe -m pytest tests -v` | **9 passed, 0 failed** (including `test_restart_replays_pending_events`) |
| `services/detector-api` | `pytest tests` | **Not run** — `DATABASE_URL` not configured for local PostgreSQL 18 |
| `docker-compose config` | `docker-compose config --quiet` | **Passed** (exit `0`) |
| `scripts/push-builder.ps1` | — | **Not run** — Docker Desktop daemon not running & AWS ECR/account not yet configured |
| `scripts/s3-smoke.ps1` | — | **Not run** — Waiting for S3 bucket name & running local Docker Compose stack |
| `scripts/e2e-hybrid.ps1` | — | **Not run** — Waiting for `CLOUD_REDIS_URL`, AWS setup (`docs/AWS_SETUP.md`), and Docker Desktop |
| `infra/redis/acl-check.sh` | `bash infra/redis/acl-check.sh` | **Not run** — `redis-cli` and WSL `bash` unavailable on Windows host |

## Secret Scan

- `git grep -nE "AKIA[0-9A-Z]{16}"`: **0 matches**
- `git grep -nE "rediss://[^R]"`: **0 real URLs** (only `REPLACE_WITH_...` placeholders in `.env.example` and `cloud.example.com` in `apps/api/test/api.test.js`)

## Hybrid E2E Metrics (Pending Cloud Run)

- Deploy time: *Pending `scripts/e2e-hybrid.ps1`*
- Log lines received: *Pending `scripts/e2e-hybrid.ps1`*
- S3 object count: *Pending `scripts/e2e-hybrid.ps1`*
- Page check result: *Pending `scripts/e2e-hybrid.ps1`*
- Postgres alert count: *Pending `scripts/e2e-hybrid.ps1`*
