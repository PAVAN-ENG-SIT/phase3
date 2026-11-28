# Phase 3 Integration Plan: Real Backend & Detection Pipeline

**Status:** Analysis & Plan (no code edited, committed, or pushed)  
**Workspace:** `D:\4_JOURNEY_of_Pa1_Das\1.vercel_clone\phase_3`  
**Target Layout:** `apps/` (`web`, `api`, `build`, `edge-proxy`, `security-dashboard`), `services/` (`detector-api`, `watchman`), `infra/`, `docs/`

---

## Workspace Verification

| Check | Result | Details |
|---|---|---|
| `phase_3\nidams` | Populated | Contains `backend/`, `frontend/`, `ml/` on git branch `main`. |
| `phase_3\vercel-clone-main` | Populated | Contains `api-server/`, `build-server/`, `frontend-nextjs/`, `s3-reverse-proxy/` on git branch `Nidams_Platform` (commit `0b84e8f`). |
| `feature/rule-based-attack-detection` | **Missing** | Not present in `phase_3\vercel-clone-main` (`git branch -a` shows only `Nidams_Platform` and `origin/main`). |
| `phase_3\phase3-combined` | **Missing** | Reference combined directory does not exist in `phase_3`; target layout is taken from the Phase 3 specification. |

---

## A. Analysis

### 1. Component Inventory

#### `phase_3\vercel-clone-main` (mini_vercel)

| Component | Target Path | Port(s) | Environment Variables | Inputs | Outputs |
|---|---|---|---|---|---|
| `api-server/index.js` | `apps/api` | `9000` (HTTP, L8), `9002` (Socket.IO, L21) | None currently read (hardcoded empty strings for Redis L10, ECS region/creds L23-29, `CLUSTER`/`TASK` L31-34, subnets/SGs L51-52) | `POST /project` `{ gitURL, slug }` (L38-39); Socket.IO `subscribe` event (L15); Redis `psubscribe('logs:*')` (L76) | ECS `RunTaskCommand` (L43-68); JSON `{ status: 'queued', data: { projectSlug, url } }` (L70); Socket.IO `message` to room `channel` (L78) |
| `build-server/script.js` & `main.sh` | `apps/build` | None (ECS task) | `GIT_REPOSITORY__URL` (`main.sh` L3, L5), `PROJECT_ID` (`script.js` L20) | Clones `GIT_REPOSITORY__URL` to `/home/app/output`, runs `npm install && npm run build` (L32) | Publishes `JSON.stringify({ log })` to Redis Pub/Sub `logs:${PROJECT_ID}` (L23-25); uploads `dist/` to S3 bucket `minivercel-outputs` at `__outputs/${PROJECT_ID}/${file}` (L58-65) |
| `frontend-nextjs/app/page.tsx` | `apps/web` | `3000` (Next.js default) | None currently read (`http://localhost:9000` L39, `http://localhost:9002` L10 hardcoded) | User GitHub URL input (L74-80); Socket.IO `message` events (L54-62) | `POST http://localhost:9000/project` (L39); Socket.IO `subscribe` `logs:${projectSlug}` (L50); renders preview URL & build logs |
| `s3-reverse-proxy/index.js` | `apps/edge-proxy` | `8000` (L5) | None currently read (`BASE_PATH` hardcoded L7) | Visitor HTTP requests to `<slug>.localhost:8000` (L11-13) | Proxies via `http-proxy` to `https://vercel-clone-outputs.s3.ap-south-1.amazonaws.com/__outputs/${subdomain}` (L7, L17-19), rewriting `/` to `/index.html` (L24-26). **Does not write to Redis.** |

#### `phase_3\nidams` (NIDAMS)

| Component | Target Path | Port(s) | Environment Variables | Inputs | Outputs |
|---|---|---|---|---|---|
| `backend/main.py`, `database.py`, `models.py`, `schemas.py` | `services/detector-api` | `8000` (FastAPI/Uvicorn default per `README.md` L32 & `ml/README.md` L48) | `DATABASE_URL` (`database.py` L10-13, defaults to `postgresql+psycopg://shashanksharma@localhost:5432/nidams`) | `POST /alerts` & `/api/alerts` (`AlertCreate`, `main.py` L93-108); `GET /alerts`, `/api/alerts`, `/sites/{site_id}/alerts`, `/stats`, `/health`; `PATCH /alerts/{alert_id}?status=...` | PostgreSQL tables `owners`, `sites`, `alerts` (`models.py` L13-98); JSON alert lists and `/stats` aggregation (`main.py` L202-254) |
| `ml/watchman_runner.py` & `ml/detect.py` | `services/watchman` | None (CLI worker) | None (CLI flags: `--log`, `--model`, `--api`, `--out`, `--site`, `--owner`, `--interval`, `--window`, `--cooldown`, `watchman_runner.py` L22-32) | Tails local JSONL file (`../victim/access_log.jsonl`) with keys `ts, ip, method, path, query, status, bytes, resp_ms` (`detect.py` L10-11); loads `model.joblib` (`watchman_runner.py` L35) | Appends alerts to `alerts.jsonl` (L62-63) and `POST`s `AlertCreate` JSON to `--api` (L64-68). **`bridge.py` does not exist yet.** |
| `ml/mock_backend.py` | *(Remove/disable)* | `8000` (`127.0.0.1:8000`, L24) | None | `POST /alerts`, `GET /alerts` (L12-20) | In-memory `ALERTS = []` list (L9) |
| `ml/simulate_traffic.py` | *(Dev/test only)* | Targets `5000` (`127.0.0.1:5000`, L24) | None | CLI `--scale`, `--duration`, `--slow-gap` (L139-142) | HTTP traffic to local `victim_app.py` (which is not in `phase_3\nidams\ml`) |
| `frontend/src/App.jsx` | `apps/security-dashboard` | `5173` (Vite default) | None (`const API = "http://127.0.0.1:8000"` hardcoded L33) | `GET /stats`, `GET /alerts?limit=100` every 10s (L77-80, L138); static `src/data/eval_results.json` (L32) | `PATCH /alerts/{id}?status=...` (L146-148); renders KPIs, charts, alert table, and static evaluation panel (L580-665) |

---

### 2. Gap List (Repo Disagreements & Missing Pieces)

1. **Port collision (`8000`) — `s3-reverse-proxy` vs `nidams/backend`**:
   - `vercel-clone-main/s3-reverse-proxy/index.js:5` listens on `PORT = 8000`, and `api-server/index.js:70` returns `http://${projectSlug}.localhost:8000`.
   - `nidams/frontend/src/App.jsx:33` calls `http://127.0.0.1:8000` for the FastAPI detector API (and `nidams/ml/README.md:48` runs `uvicorn main:app --port 8000`).
   - **Target resolution:** Move `edge-proxy` to `:8080` (matching target architecture) and update `api-server` preview URL, keeping `detector-api` on `:8000`.
2. **Missing security proxy implementation (`s3-reverse-proxy`)**:
   - `vercel-clone-main/s3-reverse-proxy/index.js:1-30` is on branch `Nidams_Platform` and is the plain 30-line proxy. It has no Redis client (`package.json:11-14` only has `express` and `http-proxy`), no `security:requests` or `security:incidents` stream writes, no timing/status/bytes capture, and no `nidams_proxy` Redis ACL user.
3. **Missing Redis-to-Watchman bridge (`services/watchman/bridge.py`)**:
   - `nidams/ml/watchman_runner.py:23,40-52` tails a local file (`../victim/access_log.jsonl`) using `time.sleep(a.interval)`. There is no `bridge.py` reading from Redis Streams (`XREADGROUP` on `security:requests` / `security:incidents`) using `nidams_watchman` credentials.
4. **Missing `model.joblib` artifact**:
   - `nidams/ml/watchman_runner.py:24,35` and `nidams/ml/detect.py:27` expect `model.joblib`, which is not present in `phase_3\nidams\ml\`. It must be generated via `python detect.py train logs_labeled.csv` (using `logs_labeled.csv` which is present).
5. **S3 bucket & region mismatch (`build-server` vs `s3-reverse-proxy`)**:
   - `vercel-clone-main/build-server/script.js:13,59` uploads to region `ap-southeast-2`, bucket `minivercel-outputs`.
   - `vercel-clone-main/s3-reverse-proxy/index.js:7` reads from `https://vercel-clone-outputs.s3.ap-south-1.amazonaws.com/__outputs`.
6. **Hardcoded secrets & empty config in `vercel-clone-main`**:
   - `build-server/script.js:15-16` contains hardcoded AWS `accessKeyId` and `secretAccessKey`.
   - `build-server/script.js:9` and `api-server/index.js:10` instantiate `new Redis('')` with empty strings instead of `process.env.REDIS_URL`.
   - `api-server/index.js:23-34,51-52` has empty strings for AWS ECS credentials, `CLUSTER`, `TASK`, `subnets`, and `securityGroups`.
7. **Database URL & schema/auth gaps in `nidams/backend`**:
   - `nidams/backend/database.py:10-13` defaults `DATABASE_URL` to `postgresql+psycopg://shashanksharma@localhost:5432/nidams` (developer-specific username, no `.env.example`).
   - `nidams/backend/main.py:93-200` has **no authentication** on `POST /alerts` (should require site/watchman API key) or `GET /alerts`, `GET /stats`, `PATCH /alerts/{alert_id}` (should require dashboard key).
   - `nidams/backend/models.py:13-34` defines `Owner` and `Site` tables, but `main.py` has no `/sites` or `/owners` endpoints, and `Alert.site_id` (`models.py:57-59`) is a plain string with no foreign key or site-key validation.
8. **Dashboard hardcoded API URL & missing auth header**:
   - `nidams/frontend/src/App.jsx:33` hardcodes `const API = "http://127.0.0.1:8000"` instead of `import.meta.env.VITE_API_URL`, and `fetch()` calls (L78-79, L146-148) send no auth header.
9. **Static/mock evaluation data in dashboard**:
   - `nidams/frontend/src/App.jsx:32,580-665` imports `src/data/eval_results.json` (simulated offline metrics) and renders it alongside live alerts.
10. **Watchman single-site assumption vs multi-site platform**:
    - `nidams/ml/watchman_runner.py:27-28,55` takes a single `--site` and `--owner` CLI argument for all alerts.
    - Real proxy traffic on `edge-proxy` serves multiple deployed sites (`subdomain` / `site_id`), so `bridge.py` must group/pass `site_id` per request stream entry rather than a single global `--site`.

---

### 3. Mock & Dummy Inventory (NIDAMS)

| File & Line(s) | What It Does Now | Action / Replacement |
|---|---|---|
| `nidams/ml/mock_backend.py` (L1-24) | Flask server on `127.0.0.1:8000` storing alerts in an in-memory `ALERTS = []` list. | **Remove or disable** (do not include in `services/watchman` runtime). All alerts must `POST` to `services/detector-api` (`FastAPI` + PostgreSQL). |
| `nidams/backend/alerts.jsonl` (L1-38) & `nidams/backend/import_alerts.py` (L1-73) | 38 simulated alerts (`site_id: "shop1"`, `owner: "owner1"`, `10.x.x.x` IPs) and a CLI script to bulk-insert them into PostgreSQL. | **Do not run in production/demo setup.** Guard or remove `import_alerts.py` from any startup/Makefile flow so PostgreSQL only contains real alerts from `bridge.py`. |
| `nidams/frontend/src/data/eval_results.json` (L1-18) & `nidams/frontend/src/App.jsx` (L32, L580-665) | Hardcoded JSON of simulated test-set precision/recall/F1 (`61 normal + 81 attack windows`) rendered in the `Detection Evaluation` panel. | **Remove or gate behind a clearly labeled/disabled dev flag** (`VITE_SHOW_STATIC_EVAL=false` by default) so the dashboard only displays live data from `detector-api`. |
| `nidams/ml/simulate_traffic.py` (L1-157) & `nidams/ml/logs_to_csv.py` (L1-12) | Generates synthetic traffic against `127.0.0.1:5000` (`victim_app.py`) with `X-Sim-IP` / `X-Sim-Label` headers. | **Keep only as offline/dev training utilities** (or move to `apps/security-simulator` if needed); never run against production paths. |
| `nidams/ml/watchman_runner.py` (L23, L27-28, L39-52) | Defaults to `--log ../victim/access_log.jsonl`, `--site shop1`, `--owner owner1`, tailing a local file. | **Replace with `services/watchman/bridge.py`** reading live events from Redis Streams (`security:requests`) with real `site_id` per event. |

---

### 4. Verification of Redis-to-Watchman Path

**Finding:** The Redis-to-Watchman path is **not built** in `phase_3\vercel-clone-main` or `phase_3\nidams`:
- `phase_3\vercel-clone-main\s3-reverse-proxy\index.js` (L1-30) has **no Redis integration** and does **not** write `security:requests` or `security:incidents`.
- `phase_3\nidams\ml\` has **no `bridge.py`**; it only has `watchman_runner.py` reading a local JSONL file.

**Exact Field Contract Required by `detect.py` (`nidams/ml/detect.py:10-11,40-67,122-163`):**
For `edge-proxy` -> Redis Stream `security:requests` -> `services/watchman/bridge.py` -> `detect()` to work without rewriting the ML feature extractor, every stream entry must map cleanly to the 8 fields `detect.py` reads:

| `detect.py` Expected Key | Type | Where Used in `detect.py` | Required from `edge-proxy` (in `security:requests`) |
|---|---|---|---|
| `ts` | `float` (Unix epoch seconds) | L44, L52, L73, L146-147 | `ts` (e.g., `Date.now() / 1000`) |
| `ip` | `string` | L40, L129 (`groupby("ip")`) | `ip` (client IP: `req.ip` or `x-forwarded-for` first hop) |
| `method` | `string` | L47 (`g["method"] == "POST"`) | `method` (`req.method`) |
| `path` | `string` | L47, L53-54, L66 | `path` (`req.path`, without query string) |
| `query` | `string` | L49, L60-61 | `query` (raw query string from `req.originalUrl`, e.g. `q=...` or `""`) |
| `status` | `int` | L48, L55-56 | `status` (`res.statusCode` on `res.on('finish')`) |
| `bytes` | `int` | L64 | `bytes` (`Number(res.getHeader('content-length')) || 0` or byte counter) |
| `resp_ms` | `float` | L65 | `resp_ms` (elapsed ms from request start to `res` `finish`) |
| *(Platform context)* `site_id` | `string` | L148 (`detect(..., site_id=...)`) | `site_id` (`subdomain` / deployed project slug) — **must be added** so `bridge.py` groups by `(site_id, ip)` instead of hardcoding `"shop1"`. |

*(Note: Redis Streams store flat string key-value pairs, so `bridge.py` must cast `ts` and `resp_ms` to `float`, and `status` and `bytes` to `int` before passing records to `detect()`.)*

---

### 5. Build Logs (`logs:<slug>`) Analysis & Recommendation

- **Current behavior:** `build-server/script.js:23-25` publishes `JSON.stringify({ log })` to Redis Pub/Sub channel `logs:${PROJECT_ID}`. `api-server/index.js:76-78` subscribes with `psubscribe('logs:*')` and forwards messages to Socket.IO rooms (`io.to(channel).emit('message', message)`).
- **Recommendation: Do NOT send `logs:<slug>` to the Watchman.**
  1. **Schema & model mismatch:** `detect.py` extracts 15 HTTP-traffic features (`req_rate`, `ratio_4xx`, `failed_logins`, `suspicious_query`, etc.) per `(site_id, ip)` over a 60s window. Build logs are unstructured stdout strings with no IP, HTTP method, status, or query.
  2. **Transport mismatch:** `logs:<slug>` uses Redis Pub/Sub (ephemeral, no consumer groups or replay), whereas `security:requests` uses Redis Streams (`XADD` / `XREADGROUP`).
  3. **Least-privilege Redis ACLs:** Keeping `nidams_watchman` restricted to `security:requests` and `security:incidents` prevents the detection worker from reading arbitrary developer build output (which may contain paths or build logs).
  4. **Schedule:** Within a 2-day window, this adds zero detection value and creates unnecessary ACL and parsing surface.

---

## B. Plan

**Team:** 3 people (`platform`, `ml`, `dashboard`) · **Budget:** 2 days (max 16h/person, 48h total).  
**Estimated Total:** **25 hours** across 3 owners (~7.5–9.5h per person), leaving ample buffer for integration testing and bug fixes.

### 1. Ordered Tasks

| # | Task | Owner | Files to Change / Create | Acceptance Test | Est. |
|---|---|---|---|---|---|
| 1 | **Restructure `phase_3` into target layout & `.env.example` files** (copy/move `vercel-clone-main/*` and `nidams/*` into `apps/`, `services/`, `infra/`, `docs/`, remove hardcoded AWS creds from `apps/build/script.js`, unify S3 bucket/region env vars) | `platform` | `apps/api/`, `apps/build/`, `apps/edge-proxy/`, `apps/web/`, `apps/security-dashboard/`, `services/detector-api/`, `services/watchman/`, `.env.example`, `docker-compose.yml` | `docker compose config` validates; `grep` confirms zero hardcoded AWS/DB secrets; `apps/build/script.js` reads `REDIS_URL` and `S3_BUCKET` from env. | 3h |
| 2 | **Create Redis ACL scripts (`nidams_proxy`, `nidams_watchman`, `build`)** | `platform` | `infra/redis/acl.sh`, `infra/redis/acl-check.sh` | Running `acl-check.sh` verifies `nidams_proxy` can `XADD` to `security:requests` & `security:incidents` only; `nidams_watchman` can `XREADGROUP`/`XACK` on `security:*` only; neither can `FLUSHALL`, `CONFIG`, or read `logs:*`. | 2h |
| 3 | **Upgrade `apps/edge-proxy` to emit `security:requests` (and `security:incidents`) on port `8080`** | `platform` | `apps/edge-proxy/index.js`, `apps/edge-proxy/package.json`, `apps/api/index.js` (preview URL port `8080`) | `curl http://demo.localhost:8080/` proxies to S3 (or returns 404/502) and `redis-cli XRANGE security:requests - +` shows an entry with `ts, ip, method, path, query, status, bytes, resp_ms, site_id`. | 3.5h |
| 4 | **Add API key auth & clean `.env` config to `services/detector-api`** | `ml` *(or `platform`)* | `services/detector-api/database.py`, `services/detector-api/main.py`, `services/detector-api/requirements.txt` | `POST /alerts` without `X-API-Key` returns `401`; with valid `DETECTOR_INGEST_KEY` returns `201` and persists to PostgreSQL; `GET /alerts` & `/stats` require `DETECTOR_DASHBOARD_KEY`; existing/new pytest checks pass. | 3h |
| 5 | **Train `model.joblib` & build `services/watchman/bridge.py`** | `ml` | `services/watchman/detect.py`, `services/watchman/bridge.py`, `services/watchman/model.joblib`, `services/watchman/requirements.txt` | `bridge.py` consumes from `security:requests` via `XREADGROUP` (as `nidams_watchman`), casts types, groups by `site_id`, runs `detect()`, `XACK`s messages, and `POST`s alerts with `X-API-Key` to `detector-api`. Simulated burst of 10 `404`s or 7 failed `/login`s produces a PostgreSQL alert within 10s. | 4.5h |
| 6 | **Remove NIDAMS mock/dummy paths & wire `apps/security-dashboard` to real API** | `dashboard` | `apps/security-dashboard/src/App.jsx`, `apps/security-dashboard/.env.example`, remove/disable `src/data/eval_results.json` usage, remove `ml/mock_backend.py` & disable `backend/import_alerts.py` | Dashboard loads `VITE_API_URL` + `VITE_DASHBOARD_KEY`, shows `0` alerts on a fresh DB (no static evaluation panel, no sample alerts), and displays real-time alerts within 10s of `bridge.py` posting them. `npm run build` & `npm run lint` pass. | 4h |
| 7 | **End-to-end verification & `Makefile` / `README.md` runbook** | `platform` + `ml` + `dashboard` | `Makefile`, `README.md`, `tests/` (E2E smoke script) | Full E2E test: start Postgres, Redis (+ ACLs), `detector-api`, `watchman/bridge.py`, `edge-proxy`, `security-dashboard` -> send path-scan + brute-force HTTP requests to `edge-proxy` -> verify alert in Postgres & visible in dashboard. | 5h |

**Workload Balance:**
- `platform`: Tasks 1, 2, 3 + 1/3 of Task 7 = ~10h
- `ml`: Tasks 4, 5 + 1/3 of Task 7 = ~9h
- `dashboard`: Task 6 + 1/3 of Task 7 = ~6h (can assist `ml` with Task 4 FastAPI auth or E2E test)

---

### 2. Risks & What to Cut First if Schedule Slips

| Risk | Mitigation |
|---|---|
| **No real S3 / AWS ECS credentials during local 2-day demo** | Test `edge-proxy` locally against a mock/local static response or existing public S3 bucket; `edge-proxy` still emits `security:requests` on every HTTP request regardless of upstream response. |
| **Proxy `security:incidents` rule engine not yet implemented** | Keep `edge-proxy` focused on emitting accurate `security:requests` telemetry first. `detect.py` already runs all 4 rules (`injection`, `brute_force`, `path_scan`, `traffic_spike`) + Isolation Forest. |
| **Per-site API keys & Supabase RLS integration complexity** | Use a single shared `DETECTOR_INGEST_KEY` for `watchman` -> `detector-api` and a single `DETECTOR_DASHBOARD_KEY` for `security-dashboard` -> `detector-api` for Phase 3 MVP, rather than full per-site key provisioning. |

**Cut Order if Schedule Slips:**
1. **Cut first:** `security:incidents` stream emission & edge-blocking in `edge-proxy` (let `watchman` + `detect.py` handle all rule + ML detection from `security:requests`).
2. **Cut second:** Per-site / per-owner multi-tenant filtering in `security-dashboard` (keep `site_id` column populated in PostgreSQL, filter in UI search).
3. **Do NOT cut:** Redis ACL isolation (`nidams_proxy` / `nidams_watchman`), `security:requests` -> `bridge.py` -> `detector-api` -> PostgreSQL -> `security-dashboard` live path, and removal of mock/dummy data.

---

### 3. Open Questions (Blocking Only)

1. **Missing `feature/rule-based-attack-detection` branch:** `phase_3\vercel-clone-main` is on `Nidams_Platform` and only has the plain 30-line `s3-reverse-proxy/index.js`. Should we implement `security:requests` emission directly in `apps/edge-proxy/index.js`, or do you want to copy `s3-reverse-proxy` from `feature/rule-based-attack-detection` first?
2. **Auth model for `detector-api`:** For the 2-day timeline, is a static `DETECTOR_INGEST_KEY` (for `watchman`) + `DETECTOR_DASHBOARD_KEY` (for `security-dashboard`) sufficient, or do you require per-site keys and Supabase JWT verification on `/alerts`?
3. **S3 bucket alignment:** `build-server/script.js:59` uploads to `minivercel-outputs` (`ap-southeast-2`), while `s3-reverse-proxy/index.js:7` reads from `vercel-clone-outputs` (`ap-south-1`). Which bucket/region is active for this project?
4. **`apps/web` (`frontend-nextjs`) integration:** Should the Next.js web app remain on `:3000` purely for deploying sites, or do you also need a link/embed to `security-dashboard` (`:5173`) in this 2-day milestone?
