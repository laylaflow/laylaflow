-- Copy-link approvals for form submissions.
-- client_approval_links: one active link per approval. Only a SHA-256 hash of the link token is stored.
-- client_approval_decisions: append-only audit of client decisions. It has no foreign key, so a record
-- survives if its workflow run is deleted. A trigger rejects every UPDATE and DELETE, service role included.
-- Rows are read and written by the server with the service role. Browsers get no access.

create table if not exists public.client_approval_links (
  token_hash text primary key check (char_length(token_hash) = 64),
  approval_id text not null unique references public.human_approvals(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.client_approval_decisions (
  id bigint generated always as identity primary key,
  approval_id text not null unique,
  org_id text not null,
  decision text not null check (decision in ('approved', 'rejected')),
  note text not null default '' check (char_length(note) <= 2000),
  ip_hash text,
  user_agent_hash text,
  decided_at timestamptz not null default now()
);

create or replace function public.client_approval_decisions_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'client_approval_decisions is append-only';
end;
$$;

drop trigger if exists client_approval_decisions_no_update_delete on public.client_approval_decisions;
create trigger client_approval_decisions_no_update_delete
  before update or delete on public.client_approval_decisions
  for each row execute function public.client_approval_decisions_append_only();

alter table public.client_approval_links enable row level security;
alter table public.client_approval_decisions enable row level security;

revoke all on table public.client_approval_links from anon, authenticated;
revoke all on table public.client_approval_decisions from anon, authenticated;

drop policy if exists client_approval_links_deny_browser_access on public.client_approval_links;
create policy client_approval_links_deny_browser_access
  on public.client_approval_links
  for all
  to anon, authenticated
  using (false)
  with check (false);

drop policy if exists client_approval_decisions_deny_browser_access on public.client_approval_decisions;
create policy client_approval_decisions_deny_browser_access
  on public.client_approval_decisions
  for all
  to anon, authenticated
  using (false)
  with check (false);
