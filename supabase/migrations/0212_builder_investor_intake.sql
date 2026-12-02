-- 0212_builder_investor_intake.sql
-- Public intake for the builder program (/builders) and the partner &
-- investor pipeline (/invest). Rows are written only by the site's intake
-- routes with the service role; browsers never read or write these tables
-- directly. status/stage are what the team advances by hand (or later through
-- the builder-qualification and investor-brief workflows, which read the same
-- rows and pause at a human approval gate before anything is sent).

create table if not exists public.builder_waitlist (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(full_name) between 1 and 120),
  email text not null check (length(email) between 3 and 200),
  portfolio_url text not null check (length(portfolio_url) between 4 and 300),
  build_first text not null check (length(build_first) between 1 and 120),
  pitch text not null default '' check (length(pitch) <= 500),
  status text not null default 'Pending Review',
  specialty text,
  created_at timestamptz not null default now()
);

create index if not exists builder_waitlist_created_idx on public.builder_waitlist (created_at desc);
create unique index if not exists builder_waitlist_email_once_idx on public.builder_waitlist (lower(email));

alter table public.builder_waitlist enable row level security;
revoke all on public.builder_waitlist from anon, authenticated;

create table if not exists public.investor_pipeline (
  id uuid primary key default gen_random_uuid(),
  name_org text not null check (length(name_org) between 1 and 160),
  email text not null check (length(email) between 3 and 200),
  collaboration text not null check (length(collaboration) between 1 and 80),
  ticket_scope text not null default '' check (length(ticket_scope) <= 80),
  message text not null default '' check (length(message) <= 1000),
  stage text not null default 'New Inquiry',
  summary text,
  created_at timestamptz not null default now()
);

create index if not exists investor_pipeline_created_idx on public.investor_pipeline (created_at desc);

alter table public.investor_pipeline enable row level security;
revoke all on public.investor_pipeline from anon, authenticated;
