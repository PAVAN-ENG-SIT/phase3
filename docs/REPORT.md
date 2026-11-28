# Phase 3 Integration & Hardening Report

**Branch:** `phase3-fixes` (uncommitted, unpushed)

## Test & Verification Counts

| Suite / Check | Command | Result |
|---|---|---|
| `apps/edge-proxy` (Node `v20.19.6`) | `npm test` (`node --test`) | **5 passed, 0 failed** (includes real local origin `/__outputs/shop1/index.html` -> `200`) |
| `apps/api` (Node `v20.19.6`) | `npm test` (`node --test`) | **1 passed, 0 failed** (covers 401, 400 gitURL, 400 slug, 200, 409, 502, socket subscribe refused) |
| `apps/edge-proxy` & `apps/api` (Node 22) | `nvm` / `fnm` check | **Blocked** — Node 22 not installed on this host (`v20.19.6` only) |
| `services/watchman` | `.\.venv\Scripts\python.exe -m pytest tests -v` | **9 passed, 0 failed** (1 test per spec item, including `test_restart_replays_pending_events`) |
| `services/watchman` model training (`H-10`) | `.\.venv\Scripts\python.exe detect.py train logs_labeled.csv` | **Passed** — Hybrid `precision=1.0, recall=0.914, f1=0.955, fpr=0.0`, `threshold=0.687` |
| `services/detector-api` | `pytest tests` | **Blocked** — `DATABASE_URL` not configured for local PostgreSQL 18 |
| `docker-compose config` | `docker-compose config --quiet` | **Passed** (exit `0`) |
| `docker compose build` / `e2e.ps1` | `docker info` | **Blocked** — Docker Desktop daemon not running (`open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified`) |
| `infra/redis/acl-check.sh` | `bash infra/redis/acl-check.sh` | **Blocked** — `redis-cli` and WSL `bash` unavailable on Windows host |

## Secret Scan (`L-03`)

- `git grep -nE "AKIA[0-9A-Z]{16}"`: **0 matches**
- `git grep -nE "change_me|shashanksharma"`: **0 matches** in code/config (`docs/evidence/baseline.txt` only, which is the pre-fix A-02 snapshot)

## Known Limitations (Documented, Not Fixed in Phase 3)

- One shared operator token (`PLATFORM_API_TOKEN`), not per-user login.
- All build containers share one `build` Redis user (`&logs:*` channel-restricted, not per deployment).
- No deployment status tracking after `RunTask` (a deployment can stay queued).
- The edge proxy only records events to `security:requests`; it does not block or rate-limit at the edge.
- The ML model is evaluated on simulated traffic only (`logs_labeled.csv`).

## Open / Blocked Items Requiring User Action

1. **J-01 / K-02 / C-04**: Start Docker Desktop and run `scripts/e2e.ps1` + `bash infra/redis/acl-check.sh` inside Docker/WSL to capture live E2E `XLEN`, PostgreSQL alert counts, and `11/11` ACL check output.
2. **G-10**: Set `DATABASE_URL` in `.env` pointing to PostgreSQL 18 and run `services/detector-api\.venv\Scripts\python.exe -m pytest tests -v`.
3. **Node 22**: Run `npm test` in `apps/api` and `apps/edge-proxy` on Node 22 if required in CI.
