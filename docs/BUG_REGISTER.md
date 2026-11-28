# Phase 3 Bug & Repair Register

Branch: `phase3-fixes` (branched from `9fe778e`)

| ID | Priority | Summary | Status | Files Changed | Evidence |
|---|---|---|---|---|---|
| A-01 | P0 | Confirm backup folder `phase_3_backup_2026-11-28` | blocked (waived) | — | `Test-Path ..\phase_3_backup_2026-11-28` -> `False`; user confirmed backup exists in another folder |
| A-02 | P0 | Save baseline git & test output | fixed | `docs/evidence/baseline.txt` | Saved `git log -1 --oneline` (`9fe778e`), `git status`, tool versions, `docker-compose config`, `py_compile`, `node --check` |
| B-01 | P0 | `.gitignore` bare `build/` hides `apps/build/` | fixed | `.gitignore` | `git check-ignore -v apps/build/script.js` -> exit `1` (not ignored) |
| B-02 | P0 | `.gitignore` `*.sql` hides `infra/supabase` migrations | fixed | `.gitignore` | `git check-ignore -v infra/supabase/migrations/test.sql` -> exit `1` (not ignored) |
| B-03 | P0 | Remove default/fallback secrets & developer username | fixed | `services/detector-api/database.py`, `docker-compose.yml`, `infra/redis/acl.sh`, `.env.example` | `git grep -nE "change_me\|shashanksharma"` -> 0 matches in code/config (only in `docs/evidence/baseline.txt` historical snapshot) |
| B-04 | P0 | Remove static AWS keys; use ECS task role / local profile | blocked | `apps/build/script.js`, `apps/api/index.js`, `.env.example`, `docs/ENVIRONMENT.md` | Code/docs cleaned (`AKIA[0-9A-Z]{16}` -> 0 matches); blocked pending user confirmation that old IAM key is deactivated |
| B-05 | P0 | Keep one root `README.md`; keep `apps/web/AGENTS.md` | fixed | Deleted sub-READMEs | Only root `README.md` exists (`apps/web/AGENTS.md` not present in source `9fe778e`) |
| B-06 | P0 | Delete superseded `docs/plan-real-backend.md` | fixed | `docs/plan-real-backend.md` (deleted) | `Test-Path docs/plan-real-backend.md` -> `False` |
| B-07 | P0 | Remove dummy log generators & all references | fixed | Deleted `simulate_traffic.py`, `logs_to_csv.py`, `watchman_runner.py`, `import_alerts.py`; updated `detect.py` | Only `detect.py` and `logs_labeled.csv` remain in `services/watchman` |
| B-08 | P0 | Standardize Redis password env names | fixed | `.env.example`, `.env`, `docker-compose.yml`, `infra/redis/acl.sh`, `acl-check.sh` | Uses `REDIS_ADMIN_PASSWORD`, `REDIS_PROXY_PASSWORD`, `REDIS_WATCHMAN_PASSWORD`, `REDIS_BUILD_PASSWORD`, `REDIS_API_PASSWORD` |
| B-09 | P0 | Derive `.env.example` from code; verify `.env` ignored | fixed | `.env.example`, `.env`, `apps/*/.env.example`, `services/*/.env.example`, `docs/ENVIRONMENT.md` | `git check-ignore .env` -> `.env` |
| C-01 | P0 | `nidams_proxy` Redis ACLs with `reset` (no `+publish`) | fixed | `infra/redis/acl.sh`, `docker-compose.yml` | Configured `reset on >... ~security:* -@all` with exact security commands (no `+publish`) |
| C-02 | P0 | `nidams_watchman` Redis ACLs on `security:*` | fixed | `infra/redis/acl.sh`, `docker-compose.yml` | Configured `~security:requests ~security:incidents` with `xreadgroup, xack, xgroup, xpending, xinfo, xlen, xrange, ping` |
| C-03 | P0 | `build` Redis ACLs (`publish` on `&logs:*` only) | fixed | `infra/redis/acl.sh`, `docker-compose.yml` | Configured `&logs:* -@all +ping +publish` |
| C-04 | P0 | Rewrite `acl-check.sh` with 11 allow/deny assertions | blocked | `infra/redis/acl-check.sh` | Script written (11 assertions); blocked on Windows (`bash` / `redis-cli` / Docker daemon unavailable) |
| C-05 | P0 | Compose Redis with auth (`aclfile`) & per-service URLs | fixed | `docker-compose.yml` | `docker-compose config --quiet` -> exit `0`; `nidams_api` added so no service uses `default` |
| C-06 | P0 | Document ACL persistence via `aclfile` | fixed | `docs/REDIS_ACL.md` | Documents runtime `ACL SETUSER` volatility and `aclfile` persistence |
| D-01 | P0 | Replace hardcoded `BASE_PATH` with `S3_OUTPUT_BASE_URL` | fixed | `apps/edge-proxy/index.js`, `apps/edge-proxy/.env.example`, `docs/ENVIRONMENT.md` | `S3_OUTPUT_BASE_URL` required at startup |
| D-02 | P0 | Standardize `PROXY_PORT=8080` & `PREVIEW_URL_TEMPLATE` | fixed | `apps/edge-proxy/index.js`, `apps/api/index.js`, `docker-compose.yml` | Port `8080` used consistently |
| D-03 | P0 | Validate subdomain regex; reject localhost/IPs with 404 | fixed | `apps/edge-proxy/index.js`, `apps/edge-proxy/test/proxy.test.js` | `npm test` -> `ok 1 - D-03` |
| D-04 | P0 | Add `proxy.on('error')` (502) and timeouts | fixed | `apps/edge-proxy/index.js`, `apps/edge-proxy/test/proxy.test.js` | `npm test` -> `ok 4 - D-03/D-04/D-07` (`502` verified) |
| D-05 | P0 | Map trailing `/` to `index.html`, strip query, reject `..`/`%2e` | fixed | `apps/edge-proxy/index.js`, `apps/edge-proxy/test/proxy.test.js` | `npm test` -> `ok 2 - D-05` & `ok 5 - Item 1` (real origin `/__outputs/shop1/index.html` -> `200`) |
| D-06 | P0 | Client IP with `TRUST_PROXY` support | fixed | `apps/edge-proxy/index.js`, `apps/edge-proxy/test/proxy.test.js` | `npm test` -> `ok 3 - D-06` |
| D-07 | P0 | `XADD` to `security:requests` (`MAXLEN ~ 100000`), non-blocking | fixed | `apps/edge-proxy/index.js`, `apps/edge-proxy/test/proxy.test.js` | `npm test` -> `ok 4 - D-03/D-04/D-07` |
| D-08 | P0 | Commit `package-lock.json` & use `npm ci`; pin `http-proxy` | fixed | `apps/edge-proxy/package.json`, `package-lock.json`, `Dockerfile` | `http-proxy` pinned to `1.18.1`; `node --test` -> `5/5` passed on Node `v20.19.6` |
| E-01 | P0 | Require ECS/AWS config env vars at startup (exit 1 if missing) | fixed | `apps/api/index.js` | `validateEnv()` checks `REQUIRED_ENV` and exits `1` listing missing vars |
| E-02 | P0 | `REDIS_URL` with `nidams_api` user + error handler on every client | fixed | `apps/api/index.js`, `docker-compose.yml` | `.on('error')` attached to `redis` and `subscriber` |
| E-03 | P0 | Bind all Compose host ports to `127.0.0.1` | fixed | `docker-compose.yml` | All `ports:` entries prefixed with `127.0.0.1:` |
| E-04 | P0 | `POST /project` Bearer `PLATFORM_API_TOKEN` (constant-time) | fixed | `apps/api/index.js`, `apps/api/test/api.test.js` | `npm test` -> `ok 1 - E-12` (`401` without token) |
| E-05 | P0 | Socket.IO auth, creator-only slug subscription, `WEB_ORIGIN` CORS | fixed | `apps/api/index.js`, `apps/api/test/api.test.js` | `npm test` -> `ok 1 - E-12` (`Forbidden channel`) |
| E-06 | P0 | Validate `POST /project` (`gitURL`, `slug`, `HSETNX` 409, reject unknown) | fixed | `apps/api/index.js`, `apps/api/test/api.test.js` | `HSETNX` before `RunTask`; `hdel` cleanup on failure; `400`/`409` verified |
| E-07 | P0 | Catch ECS `RunTask` errors -> 502 generic message | fixed | `apps/api/index.js`, `apps/api/test/api.test.js` | `502` verified without leaking AWS error text |
| E-08 | P0 | Move `BUILD_REDIS_URL` out of `RunTask` overrides to Secrets Manager ref | fixed | `apps/api/index.js`, `docs/ENVIRONMENT.md` | `RunTask` passes only `GIT_REPOSITORY__URL` and `PROJECT_ID` |
| E-09 | P0 | Enforce build timeout & report failed `RunTask` | fixed | `apps/build/main.sh`, `apps/api/index.js` | `timeout --kill-after=30` in `main.sh`; `502` on `RunTask` failure |
| E-10 | P0 | `psubscribe` error handler + `try/catch` message parsing | fixed | `apps/api/index.js` | Implemented in `initRedisSubscribe()` |
| E-11 | P0 | Add `GET /health` to `apps/api` | fixed | `apps/api/index.js` | Returns `200 { status: 'ok' }` |
| E-12 | P0 | `node:test` suite for `apps/api` (mocked ECS & Redis) | fixed | `apps/api/test/api.test.js` | `npm test` (`node --test`) -> `1/1` passed on Node `v20.19.6` (Node 22 unavailable on host) |
| F-01 | P0 | `apps/build` Dockerfile (non-root, `npm ci`) & `main.sh` timeout | fixed | `apps/build/Dockerfile`, `apps/build/main.sh` | `USER node`, `npm ci --omit=dev`, `timeout --kill-after=30` |
| F-02 | P0 | `apps/build/script.js` safe `git clone`, `await` publishes, handle missing `dist/` | fixed | `apps/build/script.js` | Uses `execFileSync` array args, `await publishLog`, `fs.existsSync(distFolderPath)` |
| F-03 | P0 | Confirm old static AWS keys are gone from all files | fixed | `apps/build/script.js` | `git grep -nE "AKIA[0-9A-Z]{16}"` -> 0 matches |
| G-01 | P0 | `POST /alerts` `X-Site-Key` SHA-256 `site_keys` table auth | fixed | `services/detector-api/models.py`, `main.py` | Implemented `SiteKey` SHA-256 lookup + revocation check |
| G-02 | P0 | Dashboard endpoints `X-Dashboard-Key` constant-time auth (503 if unset) | fixed | `services/detector-api/main.py` | `hmac.compare_digest` + `503` when `DASHBOARD_API_KEY` unset |
| G-03 | P0 | Single schema path (`migrate_db.py`), startup checks connection only | fixed | `services/detector-api/main.py`, `migrate_db.py` | `startup()` calls `test_database_connection()` only |
| G-04 | P0 | Foreign keys `alerts.site_id -> sites` & `sites.owner_id -> owners` | fixed | `services/detector-api/models.py`, `main.py` | FKs added; unknown `site_id` returns `422` |
| G-05 | P0 | Validate `GET status` enum, 1MB body / 16KB features limit, `extra="forbid"` | fixed | `services/detector-api/main.py`, `schemas.py` | Implemented middleware + Pydantic validators |
| G-06 | P0 | Duplicate `alert_id` -> 409; document watchman 409=success | fixed | `services/detector-api/main.py` | `409` returned on duplicate `alert_id` |
| G-07 | P0 | `CORS_ORIGINS` from env | fixed | `services/detector-api/main.py` | `get_cors_origins()` reads `CORS_ORIGINS` |
| G-08 | P0 | `services/detector-api/Dockerfile`, pinned `requirements.txt`, `requirements-dev.txt` | fixed | `services/detector-api/Dockerfile`, `requirements.txt`, `requirements-dev.txt` | Non-root `appuser`, pinned deps |
| G-09 | P0 | `PATCH` records `acknowledged_at`, `resolved_at`, `changed_by` | fixed | `services/detector-api/models.py`, `schemas.py`, `migrate_db.py`, `main.py` | Updated model, migration, and endpoint |
| G-10 | P0 | `pytest` suite for `detector-api` (1 test per spec item) | blocked | `services/detector-api/tests/test_detector_api.py` | 10 granular tests written; blocked on Windows without `DATABASE_URL` configured for local Postgres |
| H-01 | P0 | Replace runner with `bridge.py` (`XREADGROUP` as `nidams_watchman`) | fixed | `services/watchman/bridge.py` | Reads `security:requests` via `XREADGROUP` |
| H-02 | P0 | Ack only after 201/409; replay pending on restart | fixed | `services/watchman/bridge.py`, `tests/test_watchman.py` | `test_restart_replays_pending_events` PASSED |
| H-03 | P0 | Score per `(site_id, ip, 60s window)` at runtime | fixed | `services/watchman/bridge.py` | Groups by `(site_id, int(ts // window))` and `detect()` groups by `ip` |
| H-04 | P0 | HTTP status handling & clip `ml_score` `[0,1]` | fixed | `services/watchman/bridge.py`, `detect.py`, `tests/test_watchman.py` | `test_409_*`, `test_422_*`, `test_5xx_*`, `test_timeout_*`, `test_ml_score_in_zero_one_range` PASSED |
| H-05 | P0 | `SITE_KEYS_FILE` JSON mapping `site_id -> key`; log missing key | fixed | `services/watchman/bridge.py` | Implemented `load_site_keys()` |
| H-06 | P0 | Single mapping function `map_proxy_event` + test; ack malformed | fixed | `services/watchman/bridge.py`, `tests/test_watchman.py` | `test_map_proxy_event` & `test_malformed_event_counted_and_acked` PASSED |
| H-07 | P0 | Fix `detect.py` docstring path & `MODEL_PATH` env (`models/model.joblib`) | fixed | `services/watchman/detect.py` | `MODEL_PATH = os.getenv("MODEL_PATH", "models/model.joblib")` |
| H-08 | P0 | `services/watchman/requirements.txt` (pinned) & non-root `Dockerfile` | fixed | `services/watchman/requirements.txt`, `requirements-dev.txt`, `Dockerfile` | `models/` mounted `:ro` in Compose, not `COPY`'d |
| H-09 | P0 | `pytest` suite for `watchman` (1 test per spec item) | fixed | `services/watchman/tests/test_watchman.py` | `.\.venv\Scripts\python.exe -m pytest tests -v` -> `9 passed in 7.54s` |
| H-10 | P0 | Train `models/model.joblib` & record metrics (git-ignored) | fixed | `services/watchman/models/model.joblib` (git-ignored) | `detect.py train logs_labeled.csv` -> Hybrid `precision=1.0, recall=0.914, f1=0.955, fpr=0.0`, `threshold=0.687`; `joblib.load` OK |
| I-05 | P0 | `apps/web/app/page.tsx` use `NEXT_PUBLIC_API_URL` & `NEXT_PUBLIC_SOCKET_URL` | fixed | `apps/web/app/page.tsx` | Env vars wired |
| I-06 | P0 | Create Socket.IO in `useEffect` & disconnect on cleanup | fixed | `apps/web/app/page.tsx` | Socket lifecycle inside `useEffect` |
| I-07 | P0 | `handleClickDeploy` `try/catch`, show error, reset `loading` | fixed | `apps/web/app/page.tsx` | `try/catch/finally` resets `loading` |
| J-01 | P0 | Verify `docker compose config` & `docker compose build` | blocked | `docker-compose.yml` | `docker-compose config --quiet` -> exit `0`; `docker compose build` blocked (Docker Desktop daemon not running) |
| J-02 | P0 | `api` & `edge-proxy` containers have their own `REDIS_URL` | fixed | `docker-compose.yml` | `nidams_api` & `nidams_proxy` URLs configured |
| J-03 | P0 | Build Node images with `npm ci` instead of `npm install` at start | fixed | `apps/*/Dockerfile`, `docker-compose.yml` | All Node Dockerfiles use `npm ci` |
| J-04 | P0 | Add `watchman` & `origin` (nginx demo site) services to Compose | fixed | `docker-compose.yml`, `infra/origin/demo/index.html` | Added `watchman` (`models:ro`) and `origin` |
| J-05 | P0 | Remove `VITE_API_URL` pass-through unless I-01 uses it | fixed | `docker-compose.yml`, `apps/security-dashboard/src/App.jsx` | Kept because I-01 is implemented |
| J-06 | P0 | Fix `Makefile` `test` target & add `scripts/test.ps1` | fixed | `Makefile`, `scripts/test.ps1` | Updated for all 4 suites |
| J-07 | P0 | `Makefile` `acl-check` calls fixed C-04 script | fixed | `Makefile` | Calls `bash infra/redis/acl-check.sh` |
| K-01 | P0 | Write `scripts/attack.py` (local-only `127.0.0.1`) | fixed | `scripts/attack.py` | Local brute-force, path scan, injection script |
| K-02 | P0 | Write `scripts/e2e.ps1` full stack E2E proof | blocked | `scripts/e2e.ps1` | Script created; execution blocked (Docker Desktop daemon not running on Windows host) |
| K-03 | P0 | Record `XLEN` before/after, alert counts, 5 recent alerts | blocked | `docs/REPORT.md` | Blocked by K-02 |
| L-01 | P0 | Run every suite & record exact counts | fixed (partial) | `docs/REPORT.md` | Edge proxy `5/5`, API `1/1`, Watchman `9/9` passed; Detector API / E2E / ACL-check blocked by local daemon/env |
| L-02 | P0 | Write `docs/REPORT.md` | fixed | `docs/REPORT.md` | Written |
| L-03 | P0 | Secret scan expects 0 | fixed | — | `git grep` found 0 `AKIA` keys and 0 hardcoded `secretAccessKey` / `PASSWORD=` literals |
| L-04 | P0 | Stop without committing or pushing; list open items | fixed | — | No commits or pushes performed |
| I-01 | P1 | Security dashboard `import.meta.env.VITE_API_URL` | fixed | `apps/security-dashboard/src/App.jsx` | Reads `import.meta.env.VITE_API_URL` |
| I-02 | P1 | Ask dashboard key at runtime (`sessionStorage` only); send `X-Dashboard-Key` | fixed | `apps/security-dashboard/src/App.jsx` | Runtime prompt + `sessionStorage` + header |
| I-03 | P1 | Handle fetch errors, prevent overlapping 10s polls, rollback `PATCH` failures | fixed | `apps/security-dashboard/src/App.jsx` | `inFlightRef` + rollback on `PATCH` error |
| I-04 | P1 | Label/gate `eval_results.json` as "Offline evaluation (static file)" | fixed | `apps/security-dashboard/src/App.jsx`, `eval_results.json` | Gated behind `VITE_SHOW_OFFLINE_EVAL=true`; original note restored |
| I-08 | P1 | Fix `apps/web` slug reuse bug | fixed | `apps/web/app/page.tsx` | Uses separate `slugInput` state |
| I-09 | P1 | Wrap `JSON.parse` in socket handler in `try/catch` | fixed | `apps/web/app/page.tsx` | Wrapped in `try/catch` |
| I-10 | P1 | `apps/web` use `npm`, commit `package-lock.json`, run `npm ci` | fixed | `apps/web/package-lock.json`, `Dockerfile` | `yarn.lock` removed, `package-lock.json` generated |
| B-1 (Strict) | P0 | Baseline `docs/evidence/baseline-2026-11-29.txt` | fixed | `docs/evidence/baseline-2026-11-29.txt` | Recorded `git log -1`, `git status`, and baseline test counts |
| B-2 (Strict) | P0 | Confirm 0 `AKIA` keys in `HEAD` | fixed | — | `git grep -n "AKIA[0-9A-Z]{16}" HEAD` -> empty |
| A-1 (Strict) | P0 | Restore `schema.sql` -> `db/migrations/001_deployments.sql` | fixed | `db/migrations/001_deployments.sql`, `docs/RUN_LOCAL.md` | Exact `deployments` + `deployment_logs` + RLS policies restored |
| A-2 (Strict) | P0 | Restore `apps/web` from `mini_vercel/frontend` | fixed | `apps/web/*` | Next `16.4.3`, `(auth)`, `src/proxy.ts`, `src/lib/supabase/*`, `dashboard/*`, `npm run build` OK |
| A-3 (Strict) | P0 | `next 16.4.3` and `express 5.3.0` everywhere | fixed | `apps/*/package.json`, `package-lock.json` | `Select-String` -> `next 16.4.3`, `express ^5.3.0` |
| A-4..A-9 (Strict) | P0 | Supabase JWT auth, service-role `deployments`/`deployment_logs`, `statusFromLog`, split tests | fixed | `apps/api/index.js`, `apps/build/script.js`, `apps/api/test/api.test.js` | `apps/api` `npm test` -> `9/9` passed |
| B-2 (Strict) | P0 | Edge proxy clean URL mapping (`/about` -> `/about.html` or `404`) | fixed | `apps/edge-proxy/index.js`, `apps/edge-proxy/test/proxy.test.js` | `apps/edge-proxy` `npm test` -> `6/6` passed |
| C-1..C-2 (Strict) | P0 | ML fallback tests + circuit breaker + 15s heartbeat + banner endpoint test | fixed | `services/watchman/*`, `services/detector-api/*`, `apps/security-dashboard/src/App.jsx` | `services/watchman` `pytest` -> `15/15` passed; `test_watchman_heartbeat_updates_status` added (blocked on `DATABASE_URL`) |
| D-1..D-3 (Strict) | P0 | Remove `api`/`web` from Compose; validate config; `docker compose build` | blocked | `docker-compose.yml` | `docker-compose config --quiet` -> exit `0`; `docker compose build` blocked (Docker Desktop not running) |
| E-1..E-3 (Strict) | P1 | Real `demo-app` static page + build test + README SSR note | fixed | `demo-app/src/main.js`, `demo-app/package.json`, `README.md` | `demo-app` `npm test` -> `dist/index.html OK` |
| F-1..F-4 (Strict) | P0 | Cloud AWS templates, push scripts, `s3-smoke.ps1` | not run | `infra/aws/*`, `scripts/push-builder.*`, `scripts/s3-smoke.ps1`, `docs/AWS_SETUP.md` | Verified placeholders; cloud steps NOT RUN until user executes |
| G-1..G-7 (Strict) | P0 | Secret scan, `ENVIRONMENT.md`, `architecture.md`, remove `vercel-diagram.png`, `REPORT.md`, `BUG_REGISTER.md` | fixed | `docs/*`, `.env.example`, `.env` | Secret scan -> 0 real secrets; all docs synced |
