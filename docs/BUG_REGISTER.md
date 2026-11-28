# Phase 3 Bug & Repair Register

Branch: `phase3-fixes` (branched from `9fe778e`)

| ID | Priority | Summary | Status | Files Changed | Evidence |
|---|---|---|---|---|---|
| A-01 | P0 | Confirm backup folder `phase_3_backup_2026-11-28` | blocked (waived by user) | — | User confirmed backup exists in another folder |
| A-02 | P0 | Save baseline git & test output | in_progress | `docs/evidence/baseline.txt` | Baseline capture running |
| B-01 | P0 | `.gitignore` bare `build/` hides `apps/build/` | open | — | — |
| B-02 | P0 | `.gitignore` `*.sql` hides `infra/supabase` migrations | open | — | — |
| B-03 | P0 | Remove default/fallback secrets & developer username | open | — | — |
| B-04 | P0 | Remove static AWS keys; use ECS task role / local profile | open | — | — |
| B-05 | P0 | Keep one root `README.md`; keep `apps/web/AGENTS.md` | open | — | — |
| B-06 | P0 | Delete superseded `docs/plan-real-backend.md` | open | — | — |
| B-07 | P0 | Remove dummy log generators & all references | open | — | — |
| B-08 | P0 | Standardize Redis password env names | open | — | — |
| B-09 | P0 | Derive `.env.example` from code; verify `.env` ignored | open | — | — |
| C-01 | P0 | `nidams_proxy` Redis ACLs with `reset` | open | — | — |
| C-02 | P0 | `nidams_watchman` Redis ACLs on `security:*` | open | — | — |
| C-03 | P0 | `build` Redis ACLs (`publish` on `logs:*` only) | open | — | — |
| C-04 | P0 | Rewrite `acl-check.sh` with 11 allow/deny assertions | open | — | — |
| C-05 | P0 | Compose Redis with auth (`aclfile` / `requirepass`) & per-service URLs | open | — | — |
| C-06 | P0 | Document ACL persistence via `aclfile` | open | — | — |
| D-01 | P0 | Replace hardcoded `BASE_PATH` with `S3_OUTPUT_BASE_URL` | open | — | — |
| D-02 | P0 | Standardize `PROXY_PORT=8080` & `PREVIEW_URL_TEMPLATE` | open | — | — |
| D-03 | P0 | Validate subdomain regex; reject localhost/IPs with 404 | open | — | — |
| D-04 | P0 | Add `proxy.on('error')` (502) and timeouts | open | — | — |
| D-05 | P0 | Map trailing `/` to `index.html`, strip query, reject `..`/`%2e` | open | — | — |
| D-06 | P0 | Client IP with `TRUST_PROXY` support | open | — | — |
| D-07 | P0 | `XADD` to `security:requests` (`MAXLEN ~ 100000`), non-blocking | open | — | — |
| D-08 | P0 | Commit `package-lock.json` & use `npm ci`; pin `http-proxy` | open | — | — |
| E-01 | P0 | Require ECS/AWS config env vars at startup (exit 1 if missing) | open | — | — |
| E-02 | P0 | `REDIS_URL` with platform user + error handler on every client | open | — | — |
| E-03 | P0 | Bind all Compose host ports to `127.0.0.1` | open | — | — |
| E-04 | P0 | `POST /project` Bearer `PLATFORM_API_TOKEN` (constant-time) | open | — | — |
| E-05 | P0 | Socket.IO auth, creator-only slug subscription, `WEB_ORIGIN` CORS | open | — | — |
| E-06 | P0 | Validate `POST /project` (`gitURL`, `slug`, 409 duplicate, reject unknown) | open | — | — |
| E-07 | P0 | Catch ECS `RunTask` errors -> 502 generic message | open | — | — |
| E-08 | P0 | Build task receives only `BUILD_REDIS_URL` (no AWS creds) | open | — | — |
| E-09 | P0 | Enforce build timeout & report failed `RunTask` | open | — | — |
| E-10 | P0 | `psubscribe` error handler + `try/catch` message parsing | open | — | — |
| E-11 | P0 | Add `GET /health` to `apps/api` | open | — | — |
| E-12 | P0 | `node:test` suite for `apps/api` (mocked ECS & Redis) | open | — | — |
| F-01 | P0 | `apps/build` Dockerfile (non-root, `npm ci`) & `main.sh` timeout | open | — | — |
| F-02 | P0 | `apps/build/script.js` safe `git clone` args, `BUILD_REDIS_URL`, task role S3 | open | — | — |
| F-03 | P0 | Confirm old static AWS keys are gone from all files | open | — | — |
| G-01 | P0 | `POST /alerts` `X-Site-Key` SHA-256 `site_keys` table auth | open | — | — |
| G-02 | P0 | Dashboard endpoints `X-Dashboard-Key` constant-time auth (503 if unset) | open | — | — |
| G-03 | P0 | Single schema path (`migrate_db.py`), startup checks connection only | open | — | — |
| G-04 | P0 | Foreign keys `alerts.site_id -> sites` & `sites.owner_id -> owners` | open | — | — |
| G-05 | P0 | Validate `GET status` enum, 1MB body / 16KB features limit, `extra="forbid"` | open | — | — |
| G-06 | P0 | Duplicate `alert_id` -> 409; document watchman 409=success | open | — | — |
| G-07 | P0 | `CORS_ORIGINS` from env | open | — | — |
| G-08 | P0 | `services/detector-api/Dockerfile`, pinned `requirements.txt`, `requirements-dev.txt` | open | — | — |
| G-09 | P0 | `PATCH` records `acknowledged_at`, `resolved_at`, `changed_by` | open | — | — |
| G-10 | P0 | `pytest` suite for `detector-api` | open | — | — |
| H-01 | P0 | Replace runner with `bridge.py` (`XREADGROUP` as `nidams_watchman`) | open | — | — |
| H-02 | P0 | Ack only after 201/409; replay pending on restart | open | — | — |
| H-03 | P0 | Score per `(site_id, ip, 60s window)` at runtime | open | — | — |
| H-04 | P0 | HTTP status handling (201/409 ok, 4xx drop+log, 5xx retry); clip `ml_score` `[0,1]` | open | — | — |
| H-05 | P0 | `SITE_KEYS_FILE` JSON mapping `site_id -> key`; log missing key | open | — | — |
| H-06 | P0 | Single mapping function proxy fields -> `detect.py` keys + test; ack malformed | open | — | — |
| H-07 | P0 | Fix `detect.py` docstring path & `MODEL_PATH` env (`models/model.joblib`) | open | — | — |
| H-08 | P0 | `services/watchman/requirements.txt` (pinned) & non-root `Dockerfile` | open | — | — |
| H-09 | P0 | `pytest` suite for `watchman` | open | — | — |
| H-10 | P0 | Train `models/model.joblib` & record metrics (git-ignored) | open | — | — |
| I-05 | P0 | `apps/web/app/page.tsx` use `NEXT_PUBLIC_API_URL` & `NEXT_PUBLIC_SOCKET_URL` | open | — | — |
| I-06 | P0 | Create Socket.IO in `useEffect` & disconnect on cleanup | open | — | — |
| I-07 | P0 | `handleClickDeploy` `try/catch`, show error, reset `loading` | open | — | — |
| J-01 | P0 | Verify `docker compose config` & `docker compose build` succeed | open | — | — |
| J-02 | P0 | `api` & `edge-proxy` containers have their own `REDIS_URL` | open | — | — |
| J-03 | P0 | Build Node images with `npm ci` instead of `npm install` at start | open | — | — |
| J-04 | P0 | Add `watchman` & `origin` (nginx demo site) services to Compose | open | — | — |
| J-05 | P0 | Remove `VITE_API_URL` pass-through unless I-01 uses it | open | — | — |
| J-06 | P0 | Fix `Makefile` `test` target & add `scripts/test.ps1` for 4 suites | open | — | — |
| J-07 | P0 | `Makefile` `acl-check` calls fixed C-04 script | open | — | — |
| K-01 | P0 | Write `scripts/attack.py` (local-only `127.0.0.1`) | open | — | — |
| K-02 | P0 | Write `scripts/e2e.ps1` full stack E2E proof | open | — | — |
| K-03 | P0 | Record `XLEN` before/after, alert counts by `threat_type`, 5 recent alerts | open | — | — |
| L-01 | P0 | Run every suite & record exact counts | open | — | — |
| L-02 | P0 | Write `docs/REPORT.md` | open | — | — |
| L-03 | P0 | Secret scan (`AKIA...`, `secretAccessKey`, literal `PASSWORD=`) expects 0 | open | — | — |
| L-04 | P0 | Stop without committing or pushing; list open items | open | — | — |
| I-01 | P1 | Security dashboard `import.meta.env.VITE_API_URL` | open | — | — |
| I-02 | P1 | Ask dashboard key at runtime (`sessionStorage` only); send `X-Dashboard-Key` | open | — | — |
| I-03 | P1 | Handle fetch errors, prevent overlapping 10s polls, rollback `PATCH` failures | open | — | — |
| I-04 | P1 | Label/gate `eval_results.json` as "Offline evaluation (static file)" | open | — | — |
| I-08 | P1 | Fix `apps/web` slug reuse bug | open | — | — |
| I-09 | P1 | Wrap `JSON.parse` in socket handler in `try/catch` | open | — | — |
| I-10 | P1 | `apps/web` use `npm`, commit `package-lock.json`, run `npm ci` | open | — | — |
