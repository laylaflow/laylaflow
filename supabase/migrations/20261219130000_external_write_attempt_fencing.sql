-- Fence external-write completions by the exact claim attempt.
-- A provider request already dispatched cannot be cancelled by this database fence;
-- it only prevents a stale worker from overwriting a newer ledger attempt.
alter table public.external_write_ledger
  add column if not exists claim_token uuid default gen_random_uuid();

-- Tokens on terminal rows from before this migration are not active ownership.
update public.external_write_ledger set claim_token=null where status in ('done','failed');

create or replace function public.claim_external_write(
  p_execution_id text, p_node_id text, p_write_key text, p_org_id text,
  p_operation text, p_node_execution_id text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  existing public.external_write_ledger%rowtype;
  inserted_id uuid;
  new_token uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;

  delete from public.external_write_ledger
  where id in (select id from public.external_write_ledger where created_at < now() - interval '30 days' limit 50);

  insert into public.external_write_ledger (execution_id,node_id,node_execution_id,write_key,org_id,operation)
  values (p_execution_id,p_node_id,p_node_execution_id,p_write_key,p_org_id,p_operation)
  on conflict (execution_id,node_id,write_key) do nothing
  returning id, claim_token into inserted_id, new_token;

  if inserted_id is not null then
    return jsonb_build_object('state','claimed','claim_token',new_token);
  end if;

  select * into existing from public.external_write_ledger
  where execution_id=p_execution_id and node_id=p_node_id and write_key=p_write_key
  for update;

  if existing.node_execution_id is null and p_node_execution_id is not null then
    update public.external_write_ledger set node_execution_id=p_node_execution_id where id=existing.id;
  elsif p_node_execution_id is not null and existing.node_execution_id <> p_node_execution_id then
    raise exception 'external write node execution identity conflict';
  end if;

  if existing.status='failed' then
    update public.external_write_ledger
      set status='in_flight',error_code=null,claim_token=gen_random_uuid(),updated_at=now()
      where id=existing.id
      returning claim_token into new_token;
    return jsonb_build_object('state','claimed','claim_token',new_token);
  end if;
  if existing.status='done' then return jsonb_build_object('state','done','result',existing.result); end if;
  return jsonb_build_object('state','in_flight');
end;
$$;

-- Preserve the service-only five-argument maintenance entry point, but return
-- the same attempt token as the primary RPC.
create or replace function public.claim_external_write(
  p_execution_id text, p_node_id text, p_write_key text, p_org_id text, p_operation text
) returns jsonb
language sql security definer set search_path = public as $$
  select public.claim_external_write(p_execution_id,p_node_id,p_write_key,p_org_id,p_operation,null);
$$;

drop function if exists public.finish_external_write(text,text,text,text,jsonb,text);
create function public.finish_external_write(
  p_execution_id text, p_node_id text, p_write_key text, p_claim_token uuid,
  p_status text, p_result jsonb, p_error_code text
) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  changed integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_status not in ('done','failed') then raise exception 'status must be done or failed'; end if;
  if p_claim_token is null then raise exception 'claim token required'; end if;
  update public.external_write_ledger
    set status=p_status,result=p_result,error_code=p_error_code,updated_at=now()
    where execution_id=p_execution_id and node_id=p_node_id and write_key=p_write_key
      and status='in_flight' and claim_token=p_claim_token;
  get diagnostics changed=row_count;
  return changed>0;
end;
$$;

-- Every terminal transition, including operator reconciliation, invalidates the
-- active token. A later explicit retry gets a new token in claim_external_write.
create or replace function public.invalidate_external_write_claim_token()
returns trigger language plpgsql set search_path=public as $$
begin
  if old.status='in_flight' and new.status in ('done','failed') then
    new.claim_token := null;
  end if;
  return new;
end;
$$;

drop trigger if exists external_write_claim_token_invalidation on public.external_write_ledger;
create trigger external_write_claim_token_invalidation
before update of status on public.external_write_ledger
for each row execute function public.invalidate_external_write_claim_token();

revoke all on function public.claim_external_write(text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.claim_external_write(text,text,text,text,text,text) to service_role;
revoke all on function public.claim_external_write(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.claim_external_write(text,text,text,text,text) to service_role;
revoke all on function public.finish_external_write(text,text,text,uuid,text,jsonb,text) from public,anon,authenticated;
revoke all on function public.invalidate_external_write_claim_token() from public,anon,authenticated;
grant execute on function public.finish_external_write(text,text,text,uuid,text,jsonb,text) to service_role;
