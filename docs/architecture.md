# Hybrid Architecture

```mermaid
flowchart LR
  Dev["Developer Browser"] -->|"HTTPS / Supabase Auth"| Web["Deployments UI (:5173, Security Dashboard)"]
  Web -->|"POST /project & GET /projects/:slug/runtime-logs (Supabase JWT)"| Api["Platform API (:9000/:9002, Host)"]
  Api <-->|"JWT verify + deployments + deployment_logs"| Supa["Supabase (Auth + Postgres + RLS)"]
  Api <-->|"XRANGE/XREAD logs:* + deployments:owners cache"| CloudRedis["Cloud Redis (rediss://)"]
  Api -->|"ECS RunTask"| ECS["ECS Fargate Build Task"]
  ECR["AWS ECR (nidams-builder)"] -.->|"Image"| ECS
  SM["AWS Secrets Manager (BUILD_REDIS_URL)"] -.->|"Secret"| ECS
  ECS -->|"XADD logs:<slug> MAXLEN ~ 5000 + EXPIRE 7d"| CloudRedis
  ECS -->|"PutObject __outputs/<slug>/"| S3["S3 Bucket (+ Public __outputs/* Policy)"]

  Vis["Visitor Browser"] -->|"HTTP <slug>.localhost:8080"| Proxy["Edge Proxy (:8080, Local Compose)"]
  Proxy -->|"GET /<slug>/<path> (clean URLs)"| S3
  Proxy -.->|"Optional local origin profile"| Origin["Local Origin (nginx)"]
  Proxy -->|"XADD security:requests (event recording only)"| LocalRedis["Local Redis (:6379, aclfile)"]
  LocalRedis -->|"XREADGROUP (nidams_watchman)"| Watchman["Watchman Bridge (1. Rules -> 2. ML -> 3. Rules-only Fallback)"]
  Watchman -->|"POST /alerts + heartbeat"| Detector["Detector API (:8000, Local Compose)"]
  Detector -->|"XREVRANGE security:requests"| LocalRedis
  Detector -->|"SQLAlchemy"| PG["Local Postgres (:5432)"]
  Api -->|"GET /runtime-logs (X-Dashboard-Key)"| Detector
  Dash["Security Overview (:5173, Local Compose)"] -->|"GET /alerts, /stats, /watchman/status"| Detector
```

## Phase 2 Decisions (Build Logs Stream)
- **Stream key:** `logs:<slug>` (Redis Stream; replaces Pub/Sub so backlog + reconnect replay work without clashes).
- **Retention (E4):** `XADD logs:<slug> MAXLEN ~ 5000` per deployment, plus `EXPIRE logs:<slug> 604800` (7 days) after the build finishes (TTL chosen over S3 archive for Phase 2).
- **Write failures:** Each `XADD` retries 3 times with exponential backoff; if still failing, the line is written to `stderr`, and the build fails if a final status line (`Deployment Complete!` or `Deployment failed`) cannot be written.

## Detection Order
1. **Rules first:** Always evaluated on every `(site_id, ip, 60s)` window.
2. **ML second:** Isolation Forest scores windows and may add alerts, never remove rule alerts.
3. **Rules-only fallback:** If the model is missing/corrupt or fails 5 times consecutively (circuit breaker for 5 minutes), Watchman emits rule alerts with `ml_status = unavailable` and sends `mode = rules_only` heartbeats so the dashboard displays a warning banner.

## Phase 3 Decisions (Monitoring Every Deployment)
- **Site-key model (Option B):** Watchman authenticates to `detector-api` `POST /alerts` with one internal service credential (`WATCHMAN_SERVICE_KEY` via `X-Watchman-Key`), compared with `hmac.compare_digest` (failing closed with `503` if unset). `detector-api` trusts `site_id` in the payload when `X-Watchman-Key` is valid. **Risk:** A compromised watchman process can write alerts for any `site_id`.
- **Operator view limitation:** The Security Overview (`apps/security-dashboard`) uses the single-operator `DASHBOARD_API_KEY` (`X-Dashboard-Key`) and is not multi-tenant. Owner isolation applies to the user-facing platform API (`apps/api` `GET /projects/:slug/alerts` and `GET /projects/:slug/runtime-logs`), which verifies the Supabase JWT and `deployments.user_id` before calling `detector-api` server-side.
- **Unknown site quarantine:** If `detector-api` rejects an alert with `422` (unknown `site_id`), Watchman logs one line with `site_id` and stream entry ID, writes the event to Redis Stream `security:unregistered`, and acknowledges (`XACK`) the original entry so it is never silently dropped.
