-- Run this in the Supabase SQL Editor before deploying Phase 3.
alter table public.deployment_logs
  drop constraint if exists deployment_logs_stream_id_key;

alter table public.deployment_logs
  add constraint deployment_logs_slug_stream_id_key unique (slug, stream_id);
