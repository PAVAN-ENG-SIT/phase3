-- Run this in the Supabase SQL Editor before starting Phase 2 API persistence.
alter table public.deployment_logs
  add column if not exists stream_id text unique;
