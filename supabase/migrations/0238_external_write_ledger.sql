-- Exactly-once ledger for app writes.
--
-- A workflow step that changes something in another app (create a charge, send a message, update a CRM
-- record) must not do it twice when a worker crashes mid-call and the run is recovered or replayed.
-- Before the call the step claims a row keyed by (execution, node, hash of what it is about to send);
-- after the call it records the outcome.
--
--   claimed   : first time, go ahead
--   done      : already sent and recorded; return the stored result, do NOT call the app again
--   in_flight : an earlier attempt started and never recorded an outcome (crash mid-call): the change may
--               or may not have happened, so the step stops and a person checks the app
--   failed    : the app answered with an error last time; the step may try again
--
-- Service-role only.

create table if not exists public.external_write_ledger (
  id uuid primary key default gen_random_uuid(),
  execution_id text not null,
  node_id text not null,
  write_key text not null,
  org_id text,
  operation text not null,
  status text not null default 'in_flight' check (status in ('in_flight', 'done', 'failed')),
  result jsonb,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (execution_id, node_id, write_key)
);

create index if not exists external_write_ledger_created_at_idx on public.external_write_ledger (created_at);
create index if not exists external_write_ledger_in_flight_idx on public.external_write_ledger (updated_at) where status = 'in_flight';

alter table public.external_write_ledger enable row level security;
revoke all on public.external_write_ledger from public, anon, authenticated;
grant select, insert, update, delete on public.external_write_ledger to service_role;

create or replace function public.claim_external_write(
  p_execution_id text,
  p_node_id text,
  p_write_key text,
  p_org_id text,
  p_operation text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.external_write_ledger%rowtype;
  inserted_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;

  -- Opportunistic retention: a bounded slice of rows older than 30 days.
  delete from public.external_write_ledger
  where id in (select id from public.external_write_ledger where created_at < now() - interval '30 days' limit 50);

  insert into public.external_write_ledger (execution_id, node_id, write_key, org_id, operation)
  values (p_execution_id, p_node_id, p_write_key, p_org_id, p_operation)
  on conflict (execution_id, node_id, write_key) do nothing
  returning id into inserted_id;

  if inserted_id is not null then
    return jsonb_build_object('state', 'claimed');
  end if;

  select * into existing
  from public.external_write_ledger
  where execution_id = p_execution_id and node_id = p_node_id and write_key = p_write_key
  for update;

  if existing.status = 'failed' then
    update public.external_write_ledger
      set status = 'in_flight', error_code = null, updated_at = now()
      where id = existing.id;
    return jsonb_build_object('state', 'claimed');
  end if;

  if existing.status = 'done' then
    return jsonb_build_object('state', 'done', 'result', existing.result);
  end if;

  return jsonb_build_object('state', 'in_flight');
end;
$$;

create or replace function public.finish_external_write(
  p_execution_id text,
  p_node_id text,
  p_write_key text,
  p_status text,
  p_result jsonb,
  p_error_code text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  changed integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_status not in ('done', 'failed') then
    raise exception 'status must be done or failed';
  end if;
  update public.external_write_ledger
    set status = p_status, result = p_result, error_code = p_error_code, updated_at = now()
    where execution_id = p_execution_id and node_id = p_node_id and write_key = p_write_key and status = 'in_flight';
  get diagnostics changed = row_count;
  return changed > 0;
end;
$$;

revoke all on function public.claim_external_write(text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.finish_external_write(text, text, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.claim_external_write(text, text, text, text, text) to service_role;
grant execute on function public.finish_external_write(text, text, text, text, jsonb, text) to service_role;
