-- Persist the requested execution deadline so queue publication recovery,
-- worker restart recovery, replay, and explicit retries retain the same limit.
alter table public.executions
  add column if not exists timeout_ms integer not null default 300000;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.executions'::regclass
      and conname = 'executions_timeout_ms_check'
  ) then
    alter table public.executions
      add constraint executions_timeout_ms_check
      check (timeout_ms between 1000 and 300000);
  end if;
end $$;

comment on column public.executions.timeout_ms is
  'Persisted per-execution timeout in milliseconds, restored when a pending or stale execution is re-enqueued.';
