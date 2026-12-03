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

---

## Deployments Workspace & Security Overview Separation (`ui-deployments`)

### Verified Outputs
- **A1 (`npm run build` in `apps/security-dashboard`):** Passed (`✓ 2583 modules transformed`, `dist/index.html 0.47 kB`, `dist/assets/index-C5geZEtz.css 16.83 kB`, `dist/assets/index-zvVxNa2D.js 666.25 kB`, built in `8.12s`).
- **A2 (Overview screenshots & preservation):**
  - Before: `docs/evidence/overview-before-1440.png`, `docs/evidence/overview-before-390.png`
  - After: `docs/evidence/overview-after-1440.png`, `docs/evidence/overview-after-390.png`
  - Overview extracted verbatim into `apps/security-dashboard/src/components/SecurityOverview.jsx` (only imports/props added; markup, CSS, and behavior preserved).
- **A3 (Sidebar & hash routing):** 5 items in order (`Overview`, `Deployments`, `Security alerts`, `Threat analytics`, `Evaluation`) with active highlight via `#overview`, `#deployments`, `#alerts`, `#analytics`, `#evaluation`.
- **A7 (Unavailable state):** `DeploymentsView.jsx` shows explicit `"Runtime logs unavailable"` when no Dashboard API Key is set or `GET /runtime-logs` fails (no mock rows).
- **A8 (`390px` layout):** `docs/evidence/deployments-390.png` captured at `390x844`; panels stack below `1024px`.
- **A9 (`GET /runtime-logs` pytest):** `.\.venv\Scripts\python.exe -m pytest tests/test_runtime_logs.py -v` -> **3 passed** (`test_runtime_logs_401_without_key`, `test_runtime_logs_503_when_redis_unavailable`, `test_runtime_logs_returns_mapped_entries_and_filters_by_site`).
- **Section 7 Cleanup:** Removed tracked `App.jsx.backup_20261202_000912`, `App.jsx.backup_20261202_001012`, and `App.jsx.backup_20261202_001553` via `git rm --cached` + file deletion.

### Not Run (Requires Live Stack / Cloud)
- **A4 (Deploy demo repo -> Queued -> Building -> Successful):** **NOT RUN** — requires live Supabase Auth, Cloud Redis, AWS ECS Fargate, and running host `apps/api`.
- **A5 (Deploy bad repo -> Failed with reason):** **NOT RUN** — requires live host `apps/api` and ECS build runner.
- **A6 (5 proxy requests -> runtime panel within 5s):** **NOT RUN** — requires running Docker Compose stack (`redis`, `edge-proxy`, `detector-api`).

### Follow-Up (Deferred per Section 2)
- Header `"Connected"` pill in `SecurityOverview.jsx` currently displays `"Connected"` even when no `X-Dashboard-Key` has been entered (`!dashboardKey`); left untouched per Section 2 preservation rule.

---

## Phase 1 Verification (`feat/p1-dynamic-static`)

- **Decisions Confirmed:** Option B (Phase 3 internal watchman credential), `<slug>.localhost:8080`, SSR out of scope until Phase 5, Demo UI = `apps/security-dashboard` Deployments page.
- **`apps/build` (`npm test` -> `node --test`):** **7 passed, 0 failed** (`C-05`, `C-01/02/03`, lockfile detection `npm`/`pnpm`/`yarn` + no-lockfile fallback warning, plain HTML static repo, Next.js `output: 'export'` vs SSR rejection, output dir order `override -> dist -> build -> out`, `--ignore-scripts` allowlist + per-step timeout).
- **`apps/edge-proxy` (`npm test` -> `node --test`):** **6 passed, 0 failed** (includes clean URLs `/about` -> `/about.html` and `/docs` -> `/docs/index.html` -> `200`, missing -> `404`).
- **Docs:** Added [docs/BUILD_SECURITY.md](BUILD_SECURITY.md).
- **Live AWS ECS/S3 Demo Repo Deploys (plain HTML, Vite React, Vite Vue, Next.js static export, invalid repo):** **NOT RUN** — requires Docker Desktop, ECR push, AWS ECS Fargate, and S3 bucket.

---

## Phase 2 Verification (`feat/p2-live-logs`)

| Check / Suite | Command | Output Summary | Pass / Fail |
|---|---|---|---|
| `apps/build` | `npm test` (`node --test`) | Plain-static `.env`/`package.json` exclusion + fake-Redis stream order, 3-retry, & status-line failure | **9 passed, 0 failed** |
| `apps/api` | `npm test` (`node --test`) | `XRANGE`->`XREAD` backlog-then-live, `lastId` reconnect (no dupes/gaps), `stream_id` dedupe, `/projects/:slug/runtime-logs` 401/403/200 | **11 passed, 0 failed** |
| `apps/edge-proxy` | `npm test` (`node --test`) | Clean URLs & `security:requests` emission | **6 passed, 0 failed** |
| `apps/security-dashboard` | `npm run build` | `vite build` (`dist/index.html` + assets, `lastId` reconnect + `/projects/:slug/runtime-logs`) | **Passed** |
| `services/watchman` | `pytest tests -v` | All ML fallback, circuit breaker, heartbeat, and stream tests | **15 passed, 0 failed** |
| `services/detector-api` | `pytest tests/test_runtime_logs.py -v` | `GET /runtime-logs` 401, 503, 200 mapped & filtered | **3 passed, 0 failed** |
| `docker-compose config` | `docker-compose config --quiet` | Validated with placeholder env vars | **Passed (exit 0)** |
| `infra/redis/acl-check.sh` | `bash infra/redis/acl-check.sh` | 15 ACL checks (incl. `build` `XADD`/`XREAD`/`GET` & `nidams_api` `XRANGE`/`XREAD`/`XADD`) | **NOT RUN** (`redis-cli` / WSL `bash` / Docker Desktop unavailable on host) |
| `scripts/test-stream-reconnect.js` | `node scripts/test-stream-reconnect.js` | 200-line Redis Stream reconnect integration test | **NOT RUN** (requires running Redis server) |
| Live E2E (`A1`–`A5`) | — | Live browser + Redis stop/restart + proxy runtime panel | **NOT RUN** (requires Docker Desktop, Supabase migration `002_deployment_logs_stream_id.sql`, and Cloud Redis) |

### Phase 2 Notes & Known Limitations
- **Phase 1 evidence:** Saved to `docs/evidence/phase1-tests-2026-12-02.txt`.
- **Cloud Redis ACLs:** Hosted cloud Redis providers may not support per-user ACLs (`build` / `nidams_api`); if unsupported, build log isolation is not enforced by Redis.
- **Runtime logs ownership:** Until Phase 3 registers sites with `owner_id` in `detector-api`, `apps/api` (`GET /projects/:slug/runtime-logs`) is the sole ownership check for runtime logs.
- **SQL Migration:** `db/migrations/002_deployment_logs_stream_id.sql` created (not executed; user to run in Supabase SQL Editor).

---

## Phase 3 Verification (`feat/p3-monitoring`)

| Check / Suite | Command | Output Summary | Pass / Fail |
|---|---|---|---|
| `apps/build` | `npm test` (`node --test`) | Serial write queue preserves order across 3 interleaved chunks + Phase 1/2 suite | **10 passed, 0 failed** |
| `apps/api` | `npm test` (`node --test`) | Headless background `consumeStreamOnce` + `(slug, stream_id)` dedupe, 503 detector outage, RunTask rollback `DELETE /internal/sites`, `GET /projects/:slug/alerts` 401/403/200 | **13 passed, 0 failed** |
| `apps/edge-proxy` | `npm test` (`node --test`) | Clean URLs & `security:requests` emission | **6 passed, 0 failed** |
| `services/watchman` | `pytest tests -v` | `X-Watchman-Key`, `security:unregistered` quarantine + ack, dynamic site without restart, pending replay, fallback/circuit-breaker | **17 passed, 0 failed** |
| `services/detector-api` | `pytest tests/test_runtime_logs.py tests/test_p3_monitoring.py -v` | `WATCHMAN_SERVICE_KEY` (503/401/201), `INTERNAL_API_KEY` (401), `GET /runtime-logs` (401/503/200) | **8 passed, 0 failed** |
| `docker-compose config` | `docker-compose config --quiet` | Validated with `WATCHMAN_SERVICE_KEY` & `INTERNAL_API_KEY` | **Passed (exit 0)** |
| `services/detector-api` (`test_detector_api.py`) | `pytest tests/test_detector_api.py` | Full Postgres DB integration tests | **NOT RUN** (`DATABASE_URL` not configured for local PostgreSQL 18) |
| `acl-check.sh` & `test-stream-reconnect.js` | — | Live Redis ACL & 200-line reconnect test | **NOT RUN** (no local Redis / WSL bash running) |
| Step 5 (5-run detection timing & live E2E `A1`–`A7`) | — | Median & p95 attack-to-alert latency over 5 runs | **NOT RUN** (requires running Docker Compose stack, Supabase migration `003`, & AWS ECS/S3) |

### Phase 3 Limitations & Notes
- **Option B risk (`docs/architecture.md`):** `WATCHMAN_SERVICE_KEY` is a single internal credential; a compromised watchman could post alerts for any `site_id`.
- **Operator view & detector-level limitation:** `SecurityOverview` and `detector-api` `GET /alerts` still use `DASHBOARD_API_KEY` (single-operator view). User-facing owner isolation is enforced by `apps/api` (`GET /projects/:slug/alerts` and `GET /projects/:slug/runtime-logs`).
- **Deprecated `X-Site-Key`:** Retained on `POST /alerts` for legacy CLI compatibility only (deprecated in favor of `X-Watchman-Key`).
- **SQL Migration:** `db/migrations/003_deployment_logs_slug_stream_unique.sql` created (not executed).

---

## Phase 4 Verification (feat/p4-domains)

**Evidence file:** `docs/evidence/phase3-tests-2026-12-02.txt`

| Check / Suite | Command | Output Summary | Pass / Fail |
|---|---|---|---|
| `apps/api` | `npm test` (`node --test`) | Phase 3 blockers (retry without `XACK`, pending `0` replay, port `8081/8080` agreement) + `RESERVED_LABELS` & `APP_DOMAIN_SUFFIX` URL builder | **16 passed, 0 failed** |
| `apps/edge-proxy` | `npm test` (`node --test`) | `validateSubdomain`, `REDIS_HOST`/`PORT`/`USERNAME`/`PASSWORD` + `REDIS_TLS` builder, loud startup check, positive `200` `security:requests` `XADD` test | **10 passed, 0 failed** |
| `apps/build` | `npm test` (`node --test`) | Phase 1/2/3 build & stream logger suite | **10 passed, 0 failed** |
| `services/watchman` | `.venv\Scripts\python.exe -m pytest tests` | Rule/ML scoring, `security:unregistered` quarantine, pending replay, circuit breaker | **17 passed, 0 failed** |
| `services/detector-api` | `.venv\Scripts\python.exe -m pytest tests/test_runtime_logs.py tests/test_p3_monitoring.py` | `WATCHMAN_SERVICE_KEY`, `INTERNAL_API_KEY`, `GET /runtime-logs` | **8 passed, 0 failed** |
| `docker-compose config` | `docker-compose --env-file .env.example config --quiet` | Validated `127.0.0.1:8081:8080`, `APP_DOMAIN_SUFFIX`, `REDIS_URL`, and `nidams_api` consumer ACLs | **Passed (exit 0)** |
| `infra/redis/acl-check.sh` | `bash infra/redis/acl-check.sh` (live Compose Redis 7) | Selector-based `nidams_watchman` (`XREADGROUP`/`XACK` allowed, `XADD security:requests` denied, `XADD security:unregistered` allowed) + all 4 roles | **PASS (21/21)** (`docs/evidence/gate0-2026-12-02.txt`) |
| `services/detector-api/tests/test_detector_api.py` | `.\.venv\Scripts\python.exe -m pytest tests/test_detector_api.py -v` (Postgres 16) | Full Postgres 16 DB integration suite | **PASS (12/12)** (`docs/evidence/gate0-2026-12-02.txt`) |
| Live Compose & host spoof checks (`127.0.0.1:8081`) | `docker-compose up -d` + `curl.exe` host checks | All 6 containers up (`8081->8080`, `6379`, `5433`, `8000`, `5173`); `demo.evil.com` -> `404` (XLEN `66->66`); `www.localhost:8081` -> `404` | **PASS** (`docs/evidence/gate0-2026-12-02.txt`) |
| Live browser check (`http://<slug>.localhost:8081` in Chrome & Edge) | `aws sts get-caller-identity` | `InvalidClientTokenId`: The security token included in the request is invalid | **NOT RUN** (awaiting user AWS key rotation; Gate 0 remains open) |
| Step 3 AWS Deployment (Route 53, ACM, ALB/Fargate) | — | Wildcard DNS, ACM cert, HTTPS ALB -> `edge-proxy` | **NOT RUN** (awaiting explicit user approval after cost review) |

### Phase 4 Cost Estimate (AWS Step 3 — Awaiting Approval)
- **Route 53 Hosted Zone:** ~\$0.50/month (+ ~\$0.40 per million queries)
- **ACM Wildcard Certificate (`*.apps.<domain>`):** \$0.00 (free for ALB/CloudFront)
- **Application Load Balancer (ALB):** ~\$16.20/month base (+ LCU usage)
- **ECS Fargate (`edge-proxy`, 0.25 vCPU / 0.5 GB, 24/7):** ~\$8.90/month
- **Estimated Total (excluding optional CloudFront/hosted Redis):** ~\$25–\$30/month

- **2026-12-03:** Local edge proxy host port moved from 8080 to 8081 (Java service holds 8080 on the presenter PC).
