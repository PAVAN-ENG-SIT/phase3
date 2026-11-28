# Hybrid Architecture

```
Developer Browser ──► Web App (:3000, Host) ──POST /project──► Platform API (:9000/:9002, Host)
                                                                  │              ▲
                                                     ECS RunTask  │              │ psubscribe logs:*
                                                                  ▼              │
                                                      [CLOUD] ECS Fargate     [CLOUD] Hosted Redis
                                                      Build Container         (rediss://, logs:<slug>,
                                                                  │            deployments:owners)
                                                     PutObject    │              ▲
                                                                  ▼              │ PUBLISH logs:<slug>
                                                      [CLOUD] S3 Bucket ◄────────┘
                                                      (__outputs/<slug>/)
                                                                  ▲
                                                                  │ GET /<slug>/<path>
Visitor Browser ───► [LOCAL] Edge Proxy (:8080) ──────────────────┘
                          │
                          │ XADD security:requests (nidams_proxy)
                          ▼
                     [LOCAL] Redis (:6379, ACLs)
                          │
                          │ XREADGROUP (nidams_watchman)
                          ▼
                     [LOCAL] Watchman Bridge ──POST /alerts──► [LOCAL] Detector API (:8000) ──► [LOCAL] Postgres (:5432)
                                                                      ▲
                                                                      │ GET /alerts, /stats
                                                               [LOCAL] Security Dashboard (:5173)
```

## Zone Separation
- **Local (PC / Docker Compose):** `postgres`, `redis` (with `aclfile`), `detector-api`, `watchman`, `edge-proxy`, `security-dashboard`. Security events and alerts never leave the local machine.
- **Local (Host):** `apps/api` (`:9000`, `:9002`) using `AWS_PROFILE` and `CLOUD_REDIS_URL`, plus `apps/web` (`:3000`).
- **Cloud (AWS + Hosted Redis):** `apps/build` on ECS Fargate, S3 `__outputs/<slug>/`, Secrets Manager (`BUILD_REDIS_URL`), and hosted `rediss://` for build logs & slug ownership.
