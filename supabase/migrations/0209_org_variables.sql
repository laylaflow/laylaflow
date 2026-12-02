-- 0209_org_variables.sql
-- Organization-wide variables: named plain-text settings (a base URL, a team email, a threshold) that any
-- workflow in the organization reads as {{vars.NAME}}. Not for secrets: secrets belong in credentials.
create table if not exists public.org_variables (
  id text primary key default ('var-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  key text not null check (key ~ '^[A-Za-z][A-Za-z0-9_]{0,63}$'),
  value text not null default '' check (length(value) <= 2000),
  description text not null default '' check (length(description) <= 300),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, key)
);
alter table public.org_variables enable row level security;
revoke all on public.org_variables from anon, authenticated;
