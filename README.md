# Phase 3: Hybrid mini_vercel + NIDAMS

Consolidated repository combining the `mini_vercel` deployment platform (`apps/`) and the `NIDAMS` intrusion detection pipeline (`services/`).

## Repository Layout

```text
phase_3/
├── apps/
│   ├── api/                  # Host Platform API & Socket.IO log relay (:9000, :9002)
│   ├── build/                # ECS Fargate build container
│   ├── edge-proxy/           # Local S3 reverse proxy & telemetry emitter (:8080)
│   ├── web/                  # Host Next.js deployment frontend (:3000)
│   └── security-dashboard/   # Local React security dashboard (:5173)
├── services/
│   ├── detector-api/         # Local FastAPI + PostgreSQL alert API (:8000)
│   └── watchman/             # Local Hybrid rules + Isolation Forest detector
├── demo-app/                 # Static Vite demo app (outputs dist/)
├── infra/
│   ├── aws/                  # IAM, S3, and ECS task-definition templates
│   ├── redis/                # Local Redis ACL scripts
│   └── supabase/             # Supabase schema placeholders
├── docs/                     # AWS_SETUP.md, RUN_LOCAL.md, architecture.md, ENVIRONMENT.md, REPORT.md
├── scripts/                  # push-builder, s3-smoke, e2e-hybrid, attack, test
├── docker-compose.yml
├── Makefile
├── .env.example
└── .gitignore
```

## Framework Support Note

- **Static / SPA builds (`dist/`):** Supported out of the box (e.g. Vite in `demo-app/`).
- **Next.js apps:** Must configure `output: 'export'` in `next.config.*` and set `BUILD_OUTPUT_DIR=out` on the build task. **Server-side rendering (SSR) is not supported.**

## Documentation

- [docs/AWS_SETUP.md](docs/AWS_SETUP.md) — S3, Secrets Manager, IAM, ECR, and ECS setup.
- [docs/RUN_LOCAL.md](docs/RUN_LOCAL.md) — Hybrid local + host runbook.
- [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md) — All environment variables grouped by zone.
- [docs/architecture.md](docs/architecture.md) — Hybrid architecture diagram.
