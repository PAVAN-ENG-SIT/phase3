# Redis ACL & Persistence Notes

- `infra/redis/acl.sh` configures least-privilege Redis users:
  - `nidams_proxy`: `~security:*`, commands for rate-limit/detection state and `XADD`/`PUBLISH` only.
  - `nidams_watchman`: `~security:requests` and `~security:incidents`, stream consumer commands only (`XREADGROUP`, `XACK`, `XGROUP`, `XPENDING`, `XINFO`, `XLEN`, `XRANGE`, `PING`).
  - `build`: `~logs:*`, `PUBLISH` and `PING` only.
- **Persistence warning:** Runtime `ACL SETUSER` changes are stored in memory only and **are lost on Redis restart** unless persisted via an `aclfile` (`--aclfile /etc/redis/users.acl`).
- `docker-compose.yml` generates `/tmp/users.acl` from environment variables on startup and launches `redis-server --aclfile /tmp/users.acl` so ACLs survive restarts and `default` requires `REDIS_ADMIN_PASSWORD`.
