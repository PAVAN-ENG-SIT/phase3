# Hybrid Architecture

```mermaid
flowchart LR
  Dev["Developer Browser"] -->|"HTTPS / Supabase Auth"| Web["Web App (:3000, Host)"]
  Web -->|"POST /project (Supabase JWT)"| Api["Platform API (:9000/:9002, Host)"]
  Api <-->|"Auth + deployments + deployment_logs"| Supa["Supabase (Postgres + RLS)"]
  Api <-->|"deployments:owners cache + psubscribe logs:*"| CloudRedis["Cloud Redis (rediss://)"]
  Api -->|"ECS RunTask"| ECS["ECS Fargate Build Task"]
  ECR["AWS ECR (nidams-builder)"] -.->|"Image"| ECS
  SM["AWS Secrets Manager (BUILD_REDIS_URL)"] -.->|"Secret"| ECS
  ECS -->|"PUBLISH logs:<slug>"| CloudRedis
  ECS -->|"PutObject __outputs/<slug>/"| S3["S3 Bucket (+ Public __outputs/* Policy)"]

  Vis["Visitor Browser"] -->|"HTTP <slug>.localhost:8080"| Proxy["Edge Proxy (:8080, Local Compose)"]
  Proxy -->|"GET /<slug>/<path>"| S3
  Proxy -.->|"Optional local origin"| Origin["Local Origin (nginx)"]
  Proxy -->|"XADD security:requests (nidams_proxy)"| LocalRedis["Local Redis (:6379, ACLs)"]
  LocalRedis -->|"XREADGROUP (nidams_watchman)"| Watchman["Watchman Bridge (Hybrid / Rules Fallback)"]
  Watchman -->|"POST /alerts + heartbeat"| Detector["Detector API (:8000, Local Compose)"]
  Detector -->|"SQLAlchemy"| PG["Local Postgres (:5432)"]
  Dash["Security Dashboard (:5173, Local Compose)"] -->|"GET /alerts, /stats, /watchman/status"| Detector
```

## Zones
- **Local (Docker Compose):** `postgres`, `redis` (with `aclfile`), `detector-api`, `watchman` (hybrid ML + rules fallback), `edge-proxy` (event recording to `security:requests` only), `security-dashboard`, and optional local `origin`.
- **Host:** `apps/api` (`:9000`, `:9002`) and `apps/web` (`:3000`).
- **Cloud:** Supabase, Cloud Redis (`rediss://`), AWS ECR, Secrets Manager, ECS Fargate, and S3 (`__outputs/*` public read policy).
