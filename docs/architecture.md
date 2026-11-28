# Hybrid Architecture

```mermaid
flowchart LR
  Dev["Developer Browser"] -->|"HTTPS / Supabase Auth"| Web["Web App (:3000, Host)"]
  Web -->|"POST /project (Supabase JWT)"| Api["Platform API (:9000/:9002, Host)"]
  Api <-->|"JWT verify + deployments + deployment_logs"| Supa["Supabase (Auth + Postgres + RLS)"]
  Api <-->|"deployments:owners cache + psubscribe logs:*"| CloudRedis["Cloud Redis (rediss://)"]
  Api -->|"ECS RunTask"| ECS["ECS Fargate Build Task"]
  ECR["AWS ECR (nidams-builder)"] -.->|"Image"| ECS
  SM["AWS Secrets Manager (BUILD_REDIS_URL)"] -.->|"Secret"| ECS
  ECS -->|"PUBLISH logs:<slug>"| CloudRedis
  ECS -->|"PutObject __outputs/<slug>/"| S3["S3 Bucket (+ Public __outputs/* Policy)"]

  Vis["Visitor Browser"] -->|"HTTP <slug>.localhost:8080"| Proxy["Edge Proxy (:8080, Local Compose)"]
  Proxy -->|"GET /<slug>/<path> (clean URLs)"| S3
  Proxy -.->|"Optional local origin profile"| Origin["Local Origin (nginx)"]
  Proxy -->|"XADD security:requests (event recording only)"| LocalRedis["Local Redis (:6379, aclfile)"]
  LocalRedis -->|"XREADGROUP (nidams_watchman)"| Watchman["Watchman Bridge (1. Rules -> 2. ML -> 3. Rules-only Fallback)"]
  Watchman -->|"POST /alerts + heartbeat"| Detector["Detector API (:8000, Local Compose)"]
  Detector -->|"SQLAlchemy"| PG["Local Postgres (:5432)"]
  Dash["Security Dashboard (:5173, Local Compose)"] -->|"GET /alerts, /stats, /watchman/status"| Detector
```

## Detection Order
1. **Rules first:** Always evaluated on every `(site_id, ip, 60s)` window.
2. **ML second:** Isolation Forest scores windows and may add alerts, never remove rule alerts.
3. **Rules-only fallback:** If the model is missing/corrupt or fails 5 times consecutively (circuit breaker for 5 minutes), Watchman emits rule alerts with `ml_status = unavailable` and sends `mode = rules_only` heartbeats so the dashboard displays a warning banner.

*(Note: `docs/vercel-diagram.png` was removed as outdated; the Mermaid diagram above is the canonical architecture reference.)*
