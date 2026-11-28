# Phase 3: mini_vercel + NIDAMS

Consolidated repository combining the `mini_vercel` deployment platform (`apps/`) and the `NIDAMS` intrusion detection pipeline (`services/`).

## Repository Layout

```text
phase_3/
├── apps/
│   ├── api/                  # Platform API & Socket.IO log relay (:9000, :9002)
│   ├── build/                # ECS Fargate build container
│   ├── edge-proxy/           # S3 reverse proxy
│   ├── web/                  # Next.js deployment frontend (:3000)
│   └── security-dashboard/   # React security dashboard (:5173)
├── services/
│   ├── detector-api/         # FastAPI + PostgreSQL alert API (:8000)
│   └── watchman/             # Hybrid rules + Isolation Forest detector
├── infra/
│   ├── redis/                # Redis ACL scripts
│   └── supabase/             # Supabase schema placeholders
├── docs/
│   ├── ENVIRONMENT.md        # Environment variable reference
│   └── plan-real-backend.md  # Integration analysis and plan
├── docker-compose.yml
├── Makefile
├── .env.example
└── .gitignore
```

## Quick Start

1. Copy `.env.example` to `.env` and fill in your credentials.
2. Validate compose config: `docker compose config`.
3. Run checks: `make test`.
