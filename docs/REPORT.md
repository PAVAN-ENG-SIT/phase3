# Phase 3 Hybrid Platform Report

**Branch:** `phase3-fixes` (uncommitted, unpushed)

## 1. Test & Build Suite Counts

| Suite / Check | Command | Result |
|---|---|---|
| `apps/api` (Node `v20.19.6`, Express `5.3.0`) | `npm test` (`node --test`) | **9 passed, 0 failed** (401 no token, 401 bad token, 400 gitURL, 400 slug, 200 queued, 409 dup, 502/failed RunTask, forbidden subscribe, `saveLog` -> `ready`/`failed`) |
| `apps/edge-proxy` (Node `v20.19.6`, Express `5.3.0`) | `npm test` (`node --test`) | **6 passed, 0 failed** (subdomain, sanitizePath, TRUST_PROXY, 404/502/XADD, real origin `/__outputs/shop1/index.html`, clean URL `/about` -> `/about.html` / `404`) |
| `apps/build` (Node `v20.19.6`) | `npm test` (`node --test`) | **2 passed, 0 failed** (`rediss://` TLS, `S3_BUCKET`/`AWS_REGION`/slug validation) |
| `apps/web` (Next `16.4.3`, React `19.3.0`) | `npm run build` | **Passed** (`9/9` static/partial/dynamic routes built, including `(auth)`, `/auth/callback`, `/dashboard`, `/dashboard/[slug]`, `src/proxy.ts`) |
| `demo-app` | `npm test` (`vite build` + `dist/index.html` check) | **Passed** (`dist/index.html` built and verified) |
| `services/watchman` | `.\.venv\Scripts\python.exe -m pytest tests -v` | **15 passed, 0 failed** (includes missing model fallback, corrupt model non-crash, rule preserved when ML=0, 5-error circuit breaker, 5m retry, 15s heartbeat, pending replay) |
| `services/detector-api` | `pytest tests` | **BLOCKED** — `DATABASE_URL` not configured for local PostgreSQL 18 |
| `docker-compose config` | `docker-compose config --quiet` | **DONE** (exit `0`) |
| `docker compose build` | `docker compose build` | **BLOCKED** — Docker Desktop daemon not running (`open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified`) |
| `infra/redis/acl-check.sh` | `bash infra/redis/acl-check.sh` | **BLOCKED** — `redis-cli` and WSL `bash` unavailable on Windows host |
| Node 22 run (`apps/api`, `apps/edge-proxy`) | `nvm` / `fnm` check | **BLOCKED** — Node 22 not installed on this Windows host (`v20.19.6` only) |

## 2. Cloud & E2E Steps

| Step | Status | Reason / Notes |
|---|---|---|
| `scripts/push-builder.ps1` / `.sh` | **NOT RUN** | Requires user AWS account/ECR & running Docker Desktop |
| `infra/aws/*.json` (`docs/AWS_SETUP.md`) | **NOT RUN** | Templates verified with placeholders only; cloud resources not created |
| `scripts/s3-smoke.ps1` | **NOT RUN** | Requires user S3 bucket & running local Compose stack |
| `scripts/e2e-hybrid.ps1` | **NOT RUN** | Requires Supabase project, `CLOUD_REDIS_URL`, AWS ECS/S3, and Docker Desktop |

## 3. Secret Scan (`G-1`)

- `git grep -nE "AKIA[0-9A-Z]{16}" -- .`: **0 matches**
- `git grep -nE "secretAccessKey\s*:\s*['\"][^'\"]+['\"]"`: **0 matches**
- `git grep -nE "PASSWORD=[^R\s]"`: **0 literal passwords** in tracked files (only `REPLACE_WITH_*` placeholders in `.env.example` files and historical baseline snapshot in `docs/evidence/baseline.txt`)

## 4. Known Limitations (`G-7`)

1. Supabase RLS policies (`db/migrations/001_deployments.sql`) are only as strong as their live integration tests.
2. Shared `build` Redis user (`&logs:*`) if the hosted Redis provider does not support per-deployment ACLs.
3. No deployment timeout reconciler beyond the build container's `BUILD_TIMEOUT_SECONDS` (`900s`).
4. Edge proxy records security events (`security:requests`) only; it does not block or rate-limit at the edge.
5. Watchman ML model is evaluated on simulated traffic only (`logs_labeled.csv`).
6. Single local demo domain pattern (`<slug>.localhost:8080`).
