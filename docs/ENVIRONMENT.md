# Environment Variables

## 1. Local Compose (`docker-compose.yml`)

| Variable | Used By | Required | Notes |
|---|---|---|---|
| `POSTGRES_USER` | `postgres`, `detector-api` | Yes | Local PostgreSQL username. |
| `POSTGRES_PASSWORD` | `postgres`, `detector-api` | Yes | Local PostgreSQL password. |
| `POSTGRES_DB` | `postgres`, `detector-api` | Yes | PostgreSQL database name (`nidams`). |
| `DASHBOARD_API_KEY` | `detector-api` | Yes | Checked in constant time on `X-Dashboard-Key` (`503` if unset). |
| `CORS_ORIGINS` | `detector-api` | Optional | Comma-separated allowed origins for dashboard. |
| `REDIS_ADMIN_PASSWORD` | `redis` (`aclfile`) | Yes | Password for local Redis `default` user. |
| `REDIS_PROXY_PASSWORD` | `redis`, `edge-proxy` | Yes | Password for `nidams_proxy` local Redis user. |
| `REDIS_WATCHMAN_PASSWORD` | `redis`, `watchman` | Yes | Password for `nidams_watchman` local Redis user. |
| `REDIS_BUILD_PASSWORD` | `redis` (`aclfile`) | Yes | Password for `build` local Redis user. |
| `REDIS_API_PASSWORD` | `redis` (`aclfile`) | Yes | Password for `nidams_api` local Redis user. |
| `S3_OUTPUT_BASE_URL` | `edge-proxy` | Yes | `https://<bucket>.s3.<region>.amazonaws.com/__outputs` (no trailing slash). |
| `APP_DOMAIN_SUFFIX` | `edge-proxy` | Optional | Defaults to `.localhost:8081`. |
| `TRUST_PROXY` | `edge-proxy` | Optional | Comma-separated trusted proxy IPs for `X-Forwarded-For`. |
| `REDIS_STREAM` | `watchman` | Optional | Defaults to `security:requests`. |
| `REDIS_GROUP` | `watchman` | Optional | Defaults to `watchman-group`. |
| `REDIS_CONSUMER` | `watchman` | Optional | Defaults to `watchman-1`. |
| `MODEL_PATH` | `watchman` | Optional | Defaults to `models/model.joblib`. |
| `WATCHMAN_WINDOW_SECONDS` | `watchman` | Optional | Defaults to `60`. |
| `VITE_API_URL` | `security-dashboard` | Optional | Defaults to `http://127.0.0.1:8000`. |
| `VITE_SHOW_OFFLINE_EVAL` | `security-dashboard` | Optional | Set `true` to display static offline evaluation panel. |

## 2. Host API (`apps/api`) & Web (`apps/web`)

| Variable | Used By | Required | Notes |
|---|---|---|---|
| `CLOUD_REDIS_URL` | `apps/api` | Yes | Hosted `rediss://` URL for `logs:*` and `deployments:owners` cache. |
| `SUPABASE_URL` | `apps/api` | Yes | Supabase project URL. |
| `SUPABASE_ANON_KEY` | Reference / Web | Yes | Supabase anon key (used as `NEXT_PUBLIC_SUPABASE_ANON_KEY` in `apps/web`). |
| `SUPABASE_SERVICE_ROLE_KEY` | `apps/api` | Yes | Server-only service role key for ownership checks and `deployment_logs` writes. |
| `NEXT_PUBLIC_SUPABASE_URL` | `apps/web` | Yes | Public Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `apps/web` | Yes | Public Supabase anon key. |
| `NEXT_PUBLIC_API_URL` | `apps/web` | Optional | Defaults to `http://localhost:9000`. |
| `NEXT_PUBLIC_SOCKET_URL` | `apps/web` | Optional | Defaults to `http://localhost:9002`. |
| `AWS_REGION` | `apps/api` | Yes | AWS region for ECS `RunTask`. |
| `AWS_PROFILE` | `apps/api` (host) | Yes (local) | Named AWS CLI profile (`nidams-api`). |
| `ECS_CLUSTER` | `apps/api` | Yes | ECS cluster name/ARN. |
| `ECS_TASK_DEFINITION` | `apps/api` | Yes | ECS task definition (`nidams-builder`). |
| `ECS_SUBNETS` | `apps/api` | Yes | Comma-separated public subnet IDs. |
| `ECS_SECURITY_GROUPS` | `apps/api` | Yes | Comma-separated security group IDs. |
| `WEB_ORIGIN` | `apps/api` | Optional | Defaults to `http://localhost:3000`. |
| `PREVIEW_URL_TEMPLATE` | `apps/api` | Optional | Defaults to `http://{slug}.localhost:8081`. |
| `APP_DOMAIN_SUFFIX` | `apps/api` | Optional | Defaults to `.localhost:8081`. |
| `APP_URL_SCHEME` | `apps/api` | Optional | Defaults to `http`. |
| `PORT` / `SOCKET_PORT` | `apps/api` | Optional | Defaults to `9000` / `9002`. |

## 3. AWS Task Definition (`apps/build`)

| Variable | Source | Required | Notes |
|---|---|---|---|
| `BUILD_REDIS_URL` | Secrets Manager (`nidams/build/redis-url`) | Yes | Secret reference only (never in `RunTask` overrides). |
| `S3_BUCKET` | Task definition `environment` | Yes | Target S3 bucket for `__outputs/<PROJECT_ID>/`. |
| `AWS_REGION` | Task definition `environment` | Yes | S3 bucket region. |
| `BUILD_OUTPUT_DIR` | Task definition `environment` | Optional | Defaults to `dist` (set `out` for Next.js static export). |
| `BUILD_TIMEOUT_SECONDS` | Task definition `environment` | Optional | Defaults to `900`. |
| `GIT_REPOSITORY__URL` | `RunTask` override | Yes | Validated `https://` repo URL. |
| `PROJECT_ID` | `RunTask` override | Yes | Validated project slug. |

## 4. Demo (`demo-app/`)

No environment variables required; `npm run build` outputs static files to `dist/`.
