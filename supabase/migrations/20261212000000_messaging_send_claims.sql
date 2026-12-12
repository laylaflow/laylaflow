-- One reservation per logical messaging send (per execution node). A send that
-- reached the provider, or may have, keeps its claim, so a retry of the same
-- node in the same execution is refused instead of delivering a duplicate.
-- A claim is released only when the provider proved it refused the request
-- (HTTP 429 / in-band rate limit), so the automatic retry can go through.
create table if not exists public.messaging_send_claims (
  action_key text primary key check (action_key ~ '^[a-f0-9]{48}$'),
  provider varchar(64) not null,
  execution_id text not null references public.executions(id) on delete cascade,
  node_id varchar(128) not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_messaging_send_claims_execution
  on public.messaging_send_claims (execution_id);

alter table public.messaging_send_claims enable row level security;
revoke all on table public.messaging_send_claims from public, anon, authenticated;
grant select, insert, update, delete on table public.messaging_send_claims to service_role;

create or replace function public.claim_messaging_send(
  p_action_key text,
  p_provider text,
  p_execution_id text,
  p_node_id text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inserted integer;
begin
  if p_action_key is null or p_action_key !~ '^[a-f0-9]{48}$'
     or p_provider is null or length(p_provider) < 1 or length(p_provider) > 64
     or p_execution_id is null or length(p_execution_id) < 1
     or p_node_id is null or length(p_node_id) < 1 or length(p_node_id) > 128 then
    raise exception 'invalid messaging send claim input';
  end if;

  insert into public.messaging_send_claims (action_key, provider, execution_id, node_id, created_at)
  values (p_action_key, p_provider, p_execution_id, p_node_id, now())
  on conflict (action_key) do nothing;

  get diagnostics v_inserted = row_count;
  return v_inserted = 1;
end;
$$;

create or replace function public.release_messaging_send(p_action_key text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer;
begin
  if p_action_key is null or p_action_key !~ '^[a-f0-9]{48}$' then
    raise exception 'invalid messaging send release input';
  end if;

  delete from public.messaging_send_claims where action_key = p_action_key;
  get diagnostics v_deleted = row_count;
  return v_deleted = 1;
end;
$$;

revoke all on function public.claim_messaging_send(text, text, text, text) from public, anon, authenticated;
revoke all on function public.release_messaging_send(text) from public, anon, authenticated;
grant execute on function public.claim_messaging_send(text, text, text, text) to service_role;
grant execute on function public.release_messaging_send(text) to service_role;
