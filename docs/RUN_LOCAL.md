# Running Locally (Hybrid Mode)

In hybrid mode, security services run in Docker Compose while the platform API and Next.js web app run on your host machine.

## 0. One-Time Supabase Schema Setup

Open your Supabase Dashboard → **SQL Editor → New query**, paste the contents of [db/migrations/001_deployments.sql](../db/migrations/001_deployments.sql), and run it to create `public.deployments`, `public.deployment_logs`, and their RLS policies.

## 1. Start Local Services (Docker Compose)

```powershell
docker compose up -d postgres redis detector-api watchman edge-proxy security-dashboard
```

Verify health:
```powershell
Invoke-RestMethod http://127.0.0.1:8000/health
Invoke-RestMethod http://127.0.0.1:8080/health
```

## 2. Run Platform API on Host (`apps/api`)

Configure your AWS CLI profile (`aws configure --profile nidams-api`) and set `CLOUD_REDIS_URL` (`rediss://...`), `PLATFORM_API_TOKEN`, and ECS vars in `apps/api/.env` (or shell env):

```powershell
cd apps/api
$env:AWS_PROFILE = "nidams-api"
npm start
```

This starts the HTTP API on `:9000` and Socket.IO log relay on `:9002`.

## 3. Run Web App on Host (`apps/web`)

```powershell
cd apps/web
npm run dev
```

Open `http://localhost:3000`, enter a GitHub repo URL (e.g. `demo-app`) and `PLATFORM_API_TOKEN`, and click **Deploy**. The web app subscribes to `logs:<slug>` on `:9002` and displays the preview link `http://<slug>.localhost:8080`.
