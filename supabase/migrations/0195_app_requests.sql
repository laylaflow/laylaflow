-- 0195_app_requests.sql
-- "Request this app": when the step picker finds nothing, a user can ask for
-- the app or step they were looking for. Read by the team (service role) to
-- decide what to build next. Browsers never read or write this table directly.

create table if not exists public.app_requests (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  user_id text,
  query text not null check (length(query) between 1 and 120),
  note text not null default '' check (length(note) <= 1000),
  created_at timestamptz not null default now()
);

create index if not exists app_requests_org_created_idx on public.app_requests (org_id, created_at desc);
create index if not exists app_requests_query_idx on public.app_requests (lower(query));

alter table public.app_requests enable row level security;
revoke all on public.app_requests from anon, authenticated;
