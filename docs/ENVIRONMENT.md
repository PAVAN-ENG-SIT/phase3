# Environment Variables

All variables below are derived from code (`process.env`, `os.getenv`, `import.meta.env`), `docker-compose.yml`, and `Makefile`.

| Variable | Used By | Required | Where to Get / Notes |
|---|---|---|---|
| `DATABASE_URL` | `services/detector-api` (`database.py`), `docker-compose.yml` | Yes | PostgreSQL SQLAlchemy URL (`postgresql+psycopg://<user>:<pass>@<host>:5432/<db>`). |
| `POSTGRES_USER` | `docker-compose.yml` | Yes (Docker) | Local PostgreSQL username for container init. |
| `POSTGRES_PASSWORD` | `docker-compose.yml` | Yes (Docker) | Local PostgreSQL password for container init. |
| `POSTGRES_DB` | `docker-compose.yml` | Yes (Docker) | Local PostgreSQL database name (`nidams`). |
| `REDIS_URL` | `apps/build` (`script.js`), `docker-compose.yml` | Yes | Redis connection URI (`redis://<user>:<pass>@<host>:6379`). |
| `REDIS_ADMIN_PASSWORD` | `infra/redis/acl.sh` | Yes (ACL setup) | Admin password for Redis ACL provisioning. |
| `REDIS_PROXY_PASSWORD` | `infra/redis/acl.sh`, `infra/redis/acl-check.sh` | Yes (ACL setup) | Password for `nidams_proxy` Redis user. |
| `REDIS_WATCHMAN_PASSWORD` | `infra/redis/acl.sh`, `infra/redis/acl-check.sh` | Yes (ACL setup) | Password for `nidams_watchman` Redis user. |
| `REDIS_BUILD_PASSWORD` | `infra/redis/acl.sh`, `infra/redis/acl-check.sh` | Yes (ACL setup) | Password for `build` Redis user. |
| `PROJECT_ID` | `apps/build` (`script.js`) | Yes (per build) | Passed by `apps/api` ECS task override (`slug`). |
| `GIT_REPOSITORY__URL` | `apps/build` (`main.sh`) | Yes (per build) | Passed by `apps/api` ECS task override (`gitURL`). |
| `AWS_REGION` | `apps/build` (`script.js`) | Yes (S3 upload) | AWS region of the output S3 bucket (e.g. `ap-southeast-2`). |
| `AWS_ACCESS_KEY_ID` | `apps/build` (`script.js`) | Yes (S3 upload) | IAM credentials with `s3:PutObject` on `S3_BUCKET`. |
| `AWS_SECRET_ACCESS_KEY` | `apps/build` (`script.js`) | Yes (S3 upload) | IAM secret key matching `AWS_ACCESS_KEY_ID`. |
| `S3_BUCKET` | `apps/build` (`script.js`) | Optional (defaults to `minivercel-outputs`) | S3 bucket storing built `__outputs/<slug>/` artifacts. |
| `VITE_API_URL` | `apps/security-dashboard` | Optional (defaults to `http://127.0.0.1:8000`) | Base URL for `services/detector-api`. |
