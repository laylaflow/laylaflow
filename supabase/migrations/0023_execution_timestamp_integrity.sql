-- Execution rows are updated by lease/checkpoint functions; they need an
-- explicit timestamp column for reliable optimistic/recovery metadata.
alter table if exists public.executions
  add column if not exists updated_at timestamptz not null default now();

update public.executions
set updated_at = coalesce(updated_at, created_at, now())
where updated_at is null;

create index if not exists idx_executions_updated_at
  on public.executions(updated_at desc);
