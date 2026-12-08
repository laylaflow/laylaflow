-- 0245_execution_diagnosis_attempts.sql
-- Bookkeeping for the automatic failure diagnosis sweep: one row per execution it has tried to diagnose, written BEFORE
-- the model is called so a crash or a second worker can never diagnose (and pay for) the same failure twice. It also
-- gives the per-organization daily cap something to count. Service role only; no policies, so no other role can read it.
-- Rollback: drop table public.execution_diagnosis_attempts;

create table if not exists public.execution_diagnosis_attempts (
  execution_id text primary key,
  org_id text not null references public.organizations(id) on delete cascade,
  attempted_at timestamptz not null default now(),
  outcome text not null default 'started' check (char_length(outcome) <= 80),
  incident_id uuid
);

create index if not exists idx_execution_diagnosis_attempts_org_time
  on public.execution_diagnosis_attempts (org_id, attempted_at desc);

alter table public.execution_diagnosis_attempts enable row level security;
revoke all on table public.execution_diagnosis_attempts from public, anon, authenticated;
grant select, insert, update, delete on table public.execution_diagnosis_attempts to service_role;
