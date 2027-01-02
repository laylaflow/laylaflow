-- One row per nightly workflow-export run, so an external scrape can tell when backups stopped or failed.
-- The worker writes it; the web process reads backup_run_metrics() for the Prometheus scrape.
-- Rollback: drop function public.backup_run_metrics(); drop table public.backup_runs;

create table if not exists public.backup_runs (
  id bigint generated always as identity primary key,
  ran_at timestamptz not null default now(),
  destination text not null check (length(destination) between 1 and 40),
  backed_up_orgs integer not null check (backed_up_orgs >= 0),
  failed_orgs integer not null check (failed_orgs >= 0),
  encrypted boolean not null default false
);
create index if not exists backup_runs_ran_at_idx on public.backup_runs (ran_at desc);

alter table public.backup_runs enable row level security;
revoke all on public.backup_runs from anon, authenticated;
grant all on public.backup_runs to service_role;

create or replace function public.backup_run_metrics()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'last_run_age_seconds', (select extract(epoch from (now() - max(ran_at)))::bigint from public.backup_runs),
    'last_success_age_seconds', (select extract(epoch from (now() - max(ran_at)))::bigint from public.backup_runs where failed_orgs = 0 and backed_up_orgs > 0),
    'last_run_failed_orgs', (select failed_orgs from public.backup_runs order by ran_at desc, id desc limit 1),
    'last_run_encrypted', (select encrypted from public.backup_runs order by ran_at desc, id desc limit 1),
    'runs_7d', (select count(*) from public.backup_runs where ran_at >= now() - interval '7 days')
  );
$$;
revoke all on function public.backup_run_metrics() from public, anon, authenticated;
grant execute on function public.backup_run_metrics() to service_role;
