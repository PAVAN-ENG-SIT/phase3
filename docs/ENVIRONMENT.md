# Environment Variables

All variables below are derived from code (`process.env`, `os.environ`, `os.getenv`, `import.meta.env`) and `docker-compose.yml`.

| Variable | Used By | Required | Where to Get / Notes |
|---|---|---|---|
| `POSTGRES_USER` | `docker-compose.yml` | Yes | Local PostgreSQL username. |
| `POSTGRES_PASSWORD` | `docker-compose.yml` | Yes | Local PostgreSQL password. |
| `POSTGRES_DB` | `docker-compose.yml` | Yes | PostgreSQL database name (`nidams`). |
| `DATABASE_URL` | `services/detector-api` (`database.py`) | Yes | SQLAlchemy PostgreSQL URL (`postgresql+psycopg://...`). |
| `DASHBOARD_API_KEY` | `services/detector-api` (`main.py`) | Yes | Secret checked on `X-Dashboard-Key` (returns `503` if unset). |
| `CORS_ORIGINS` | `services/detector-api` (`main.py`) | Optional | Comma-separated allowed origins for dashboard. |
| `REDIS_ADMIN_PASSWORD` | `docker-compose.yml`, `infra/redis/acl.sh` | Yes | Password for Redis `default` user. |
| `REDIS_PROXY_PASSWORD` | `docker-compose.yml`, `infra/redis/acl.sh`, `acl-check.sh` | Yes | Password for `nidams_proxy` Redis user. |
| `REDIS_WATCHMAN_PASSWORD` | `docker-compose.yml`, `infra/redis/acl.sh`, `acl-check.sh` | Yes | Password for `nidams_watchman` Redis user. |
| `REDIS_BUILD_PASSWORD` | `docker-compose.yml`, `infra/redis/acl.sh`, `acl-check.sh` | Yes | Password for `build` Redis user. |
| `REDIS_API_PASSWORD` | `docker-compose.yml`, `infra/redis/acl.sh` | Yes | Password for `nidams_api` Redis user. |
| `REDIS_URL` | `apps/api`, `apps/edge-proxy`, `services/watchman` | Yes | Service-specific Redis URI (least-privilege user). |
| `BUILD_REDIS_URL` | `apps/build` (ECS task definition Secrets Manager ref: `nidams/build/redis-url`) | Yes | Redis URI for `build` user (`logs:*` `PUBLISH` only), injected via ECS task definition `secrets` (not `RunTask` overrides). |
| `PROXY_PORT` | `apps/edge-proxy` | Optional (default `8080`) | HTTP listen port for edge proxy. |
| `S3_OUTPUT_BASE_URL` | `apps/edge-proxy` | Yes | Upstream S3 or local `origin` base URL. |
| `TRUST_PROXY` | `apps/edge-proxy` | Optional | Comma-separated trusted proxy IPs for `X-Forwarded-For`. |
| `PORT` | `apps/api` | Optional (default `9000`) | HTTP listen port for platform API. |
| `SOCKET_PORT` | `apps/api` | Optional (default `9002`) | Socket.IO listen port for build log streaming. |
| `PLATFORM_API_TOKEN` | `apps/api` | Yes | Bearer token for `POST /project` and Socket.IO auth. |
| `WEB_ORIGIN` | `apps/api` | Optional (default `http://localhost:3000`) | Allowed CORS origin for `apps/web`. |
| `PREVIEW_URL_TEMPLATE` | `apps/api` | Optional | Template for returned preview URL (`http://{slug}.localhost:8080`). |
| `AWS_REGION` | `apps/api`, `apps/build` | Yes | AWS region (credentials come from ECS task role or `aws configure` profile). |
| `ECS_CLUSTER` | `apps/api` | Yes | Target ECS cluster name/ARN. |
| `ECS_TASK_DEFINITION` | `apps/api` | Yes | ECS task definition for builder container. |
| `ECS_SUBNETS` | `apps/api` | Yes | Comma-separated VPC subnet IDs for Fargate task. |
| `ECS_SECURITY_GROUPS` | `apps/api` | Yes | Comma-separated security group IDs for Fargate task. |
| `S3_BUCKET` | `apps/build` | Optional (default `minivercel-outputs`) | S3 bucket for built static artifacts. |
| `PROJECT_ID` | `apps/build` | Yes (per build) | Project slug passed by `apps/api`. |
| `GIT_REPOSITORY__URL` | `apps/build` | Yes (per build) | HTTPS git URL passed by `apps/api`. |
| `BUILD_TIMEOUT_SECONDS` | `apps/build` (`main.sh`) | Optional (default `900`) | Hard timeout in seconds for build execution. |
| `REDIS_STREAM` | `services/watchman` | Optional (default `security:requests`) | Redis stream name consumed by Watchman. |
| `REDIS_GROUP` | `services/watchman` | Optional (default `watchman-group`) | Redis consumer group name. |
| `REDIS_CONSUMER` | `services/watchman` | Optional (default `watchman-1`) | Redis consumer name. |
| `DETECTOR_API_URL` | `services/watchman` | Optional | Detector API `/alerts` ingest endpoint. |
| `SITE_KEYS_FILE` | `services/watchman` | Yes | Path to git-ignored `site_keys.json` mapping `site_id` to key. |
| `MODEL_PATH` | `services/watchman` | Optional (default `models/model.joblib`) | Path to trained Isolation Forest joblib bundle. |
| `WATCHMAN_WINDOW_SECONDS` | `services/watchman` | Optional (default `60`) | Window size in seconds for feature aggregation. |
| `NEXT_PUBLIC_API_URL` | `apps/web` | Optional | Public URL of `apps/api`. |
| `NEXT_PUBLIC_SOCKET_URL` | `apps/web` | Optional | Public URL of `apps/api` Socket.IO server. |
| `VITE_API_URL` | `apps/security-dashboard` | Optional | Base URL of `services/detector-api`. |
| `VITE_SHOW_OFFLINE_EVAL` | `apps/security-dashboard` | Optional (default `false`) | Set `true` to show offline static evaluation panel. |
