-- db/migrations/001_deployments.sql (v2, rerunnable)
-- Run in Supabase: Dashboard -> SQL Editor -> New query.

-- =========================================================
-- deployments
-- =========================================================
create table if not exists public.deployments (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  git_url     text not null
              check (char_length(git_url) between 10 and 200
                     and git_url ~ '^https://[^[:space:]]+$'),
  slug text not null unique
  check (slug ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'),
  url         text
              check (url is null or (char_length(url) <= 300 and url ~ '^https?://')),
  status      text not null default 'queued'
              check (status in ('queued', 'ready', 'failed')),
  created_at  timestamptz not null default now()
);

create index if not exists deployments_user_id_created_at_idx
  on public.deployments (user_id, created_at desc);

alter table public.deployments enable row level security;

-- Policies: drop then create, so the migration can be rerun.
drop policy if exists "deployments_select_own" on public.deployments;
create policy "deployments_select_own"
  on public.deployments for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "deployments_insert_own_queued" on public.deployments;
create policy "deployments_insert_own_queued"
  on public.deployments for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and status = 'queued'
    and url is null
  );

drop policy if exists "deployments_delete_own" on public.deployments;
create policy "deployments_delete_own"
  on public.deployments for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- No UPDATE policy for users. status and url are written only by the
-- platform API through the service role key.

-- Privileges: start from nothing, then grant only what users need.
revoke all on public.deployments from anon, authenticated;
grant select, delete on public.deployments to authenticated;
-- Insert only the columns a user controls. created_at, id, status and url
-- take their defaults or NULL, so a user cannot forge a timestamp or status.
grant insert (user_id, git_url, slug) on public.deployments to authenticated;

-- =========================================================
-- deployment_logs
-- =========================================================
create table if not exists public.deployment_logs (
  id          bigint generated always as identity primary key,
  slug        text not null references public.deployments (slug) on delete cascade,
  log         text not null check (char_length(log) between 1 and 4000),
  created_at  timestamptz not null default now()
);

create index if not exists deployment_logs_slug_id_idx
  on public.deployment_logs (slug, id);

alter table public.deployment_logs enable row level security;

drop policy if exists "deployment_logs_select_own" on public.deployment_logs;
create policy "deployment_logs_select_own"
  on public.deployment_logs for select
  to authenticated
  using (
    exists (
      select 1
      from public.deployments d
      where d.slug = deployment_logs.slug
        and d.user_id = (select auth.uid())
    )
  );

-- No INSERT, UPDATE or DELETE for users. The platform API writes logs
-- with the service role key, which bypasses RLS.
revoke all on public.deployment_logs from anon, authenticated;
grant select on public.deployment_logs to authenticated;