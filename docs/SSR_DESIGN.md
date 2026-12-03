# Phase 5 Design: Next.js SSR on AWS Fargate (`docs/SSR_DESIGN.md`)

> **Status:** Draft awaiting user approval. No Phase 5 code has been written.

## 1. Decisions (Gate 1)
- **D5.1 Local SSR (Approved):** SSR runs on AWS Fargate only. Local Compose serves static sites only; no Docker socket is mounted into any service.
- **D5.2 Next.js Output (Approved):** Accept only `output: 'standalone'` in `next.config.*`. Other SSR configs are rejected with: `Next.js SSR needs output: 'standalone' in next.config.`
- **D5.3 Limits (Approved):** Idle stop after **30 minutes**, max **2** concurrent SSR deployments per user, **0.25 vCPU** and **512 MB** per task, **1** daily AWS budget alarm.
- **D5.4 Cost Ceiling (Open — TBD):** `ap-southeast-2` Fargate Linux/x86 rate is **\$0.01480/hour** per task (~\$10.66–\$10.80/month if 1 task runs 24/7; ~\$21.60/month at 2 concurrent tasks). Monthly ceiling: **TBD** (awaiting user confirmation before any SSR `RunTask`).

---

## 2. Lifecycle States & Transitions
States stored in Supabase (`deployments.status`) and mirrored in Redis (`route:<slug>`):

| State | Trigger / Actor | Redis (`route:<slug>`) | Supabase (`deployments`) |
|---|---|---|---|
| `queued` | `apps/api` `POST /project` | `mode=ssr`, `status=queued` | `status=queued` |
| `building` | `apps/build` starts `next build` | `status=building` | `status=building` |
| `starting` | `apps/api` `POST /projects/:slug/resume` (or initial launch) calls ECS `RunTask` | `status=starting`, `upstream=""` | `status=starting` |
| `ready` | `apps/api` health check receives HTTP `200` on `http://<privateIP>:3000/` | `status=ready`, `upstream=http://<ip>:3000`, `last_seen=<ts>` | `status=ready`, `url=https://<slug>.<domain>` |
| `idle` | Reaper sees `now - last_seen > 30m` | `status=idle` | `status=idle` |
| `stopped` | Reaper calls ECS `StopTask` and clears `upstream` | `status=stopped`, `upstream=""` | `status=stopped` |
| `failed` | Build fails, missing `output: 'standalone'`, or startup health check times out | `status=failed`, `upstream=""` | `status=failed` |

---

## 3. Redis Routing Record & ACLs
- **Key:** `route:<slug>` (Redis Hash)
  - `mode`: `static` or `ssr`
  - `status`: `queued | building | starting | ready | idle | stopped | failed`
  - `upstream`: `http://<task-private-ip>:3000` (empty when not `ready`)
  - `last_seen`: Unix epoch seconds (updated by `edge-proxy` on forwarded requests)
- **Proxy cache:** `edge-proxy` caches `route:<slug>` in memory for at most **2 seconds**.
  - `static`: existing S3 proxy path unchanged.
  - `ssr` + `ready`: proxy to `upstream` (30s timeout, body limit, strip hop-by-hop headers, set `X-Forwarded-For`, update `last_seen`, emit `security:requests` `XADD`).
  - `ssr` + not `ready`: return `503` "starting" page immediately and fire-and-forget `POST /projects/:slug/resume` (never hold the request open).
- **New ACL Grants:**
  - `nidams_proxy`: `+hget +hset +expire` on `~route:*`
  - `nidams_api`: `+hset +hdel +hgetall` on `~route:*`

---

## 4. Bundle Delivery, Generic Runtime Image & Health Check
1. **Builder (`apps/build`):** Runs `next build`, combines `.next/standalone`, `.next/static`, and `public` into a `tar.gz`, uploads to `s3://<bucket>/__outputs/<slug>/ssr/bundle.tar.gz`, and emits `Build complete` (does **not** emit `Deployment Complete!` until runtime is `ready`).
2. **Presigned URL:** `apps/api` generates a **15-minute** S3 presigned `GET` URL and passes it via `RunTask` environment override (`BUNDLE_URL`, `PORT=3000`, `PROJECT_ID=<slug>`). Never pass secrets in overrides.
3. **Runtime Image:** One generic `node:20-bookworm-slim` image pinned by SHA-256 digest (`@sha256:...`). Entrypoint downloads `BUNDLE_URL` over HTTPS, extracts into `/tmp/app` (tmpfs), and runs `node server.js` on port `3000`.
4. **Health Check:** `apps/api` polls the Fargate task ENI private IP on `GET http://<ip>:3000/` until HTTP `200` (recording cold-start duration from resume request to `ready`), then sets `route:<slug>` to `ready`.

---

## 5. Security & Network Isolation
- **Task Definition:** non-root user, `readonlyRootFilesystem: true`, `tmpfs` mounts for `/tmp` and `/tmp/app/.next/cache`, **no task IAM role**, execution role limited to CloudWatch Logs (`/nidams/ssr/<slug>`), `privileged: false`, `drop: ["ALL"]`, `pids` limit set.
- **Security Group:** Inbound TCP `3000` from `edge-proxy` SG only; outbound TCP `443` only (for S3 presigned bundle download).
- **Metadata & VPC CIDR Block:** Block `169.254.169.254/32` and the VPC CIDR from the runtime via Security Group egress rules (or `iptables` in entrypoint if SG rules cannot express deny; verified by test, else marked `BLOCKED`).
- **Logs & Telemetry:** Runtime container stdout goes to CloudWatch Logs `/nidams/ssr/<slug>` only (never to `detector-api`). `detector-api` and `watchman` see only `edge-proxy` events on `security:requests`.

---

## 6. Estimated AWS Cost (`ap-southeast-2`)
Pricing source: AWS Fargate Pricing (`https://aws.amazon.com/fargate/pricing/`):
- **Fargate vCPU (`ap-southeast-2`, Linux/x86):** `\$0.04856` per vCPU-hour
- **Fargate Memory (`ap-southeast-2`, Linux/x86):** `\$0.00532` per GB-hour
- **Per SSR Task (`0.25 vCPU`, `0.5 GB`):** `0.25 × \$0.04856 + 0.5 × \$0.00532 = \$0.01480/hour` (~\$10.66–\$10.80/month if 1 task runs 24/7; ~\$21.60/month at 2 concurrent tasks).
- **CloudWatch Logs (`https://aws.amazon.com/cloudwatch/pricing/`):** ~\$0.50/GB ingested (first 5 GB/month free tier).
- **Monthly Ceiling (D5.4):** **TBD** (awaiting user approval).

---

## 7. Failure Modes
- **Presigned URL expires (>15 min):** Task fails to download bundle on delayed start → `apps/api` marks `failed` after health-check timeout; next `resume` generates a fresh 15-min URL.
- **Health-check timeout / crash loop:** `apps/api` stops task, clears `upstream`, sets `failed`, decrements user concurrency counter.
- **Reaper race / duplicate stop:** Single-process Redis lock (`SET lock:reaper 1 NX EX 55`) prevents concurrent reapers; `StopTask` is idempotent.
- **503 starting loop:** `edge-proxy` returns `503` immediately with `Retry-After` and triggers `resume` only when `status` is `stopped`/`idle` (idempotent on `starting`).
- **Quota exceeded:** `POST /projects/:slug/resume` returns `429` when active SSR tasks for the user reach `2`.
