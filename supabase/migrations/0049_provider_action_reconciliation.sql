-- Append-only, organization-scoped operator decisions for ambiguous external
-- side effects. This records a decision; it does NOT silently replay/resume a run.
create table if not exists public.provider_action_reconciliation_events (
  id uuid primary key default gen_random_uuid(),
  execution_id text not null,
  node_execution_id text not null,
  org_id text not null,
  actor_id uuid not null,
  decision text not null check (decision in ('confirmed_succeeded','confirmed_not_performed','still_unknown')),
  provider_reference text check (provider_reference is null or char_length(provider_reference) <= 200),
  created_at timestamptz not null default now()
);
create index if not exists idx_provider_action_reconciliation_org_created
  on public.provider_action_reconciliation_events(org_id, created_at desc);
create index if not exists idx_provider_action_reconciliation_node_created
  on public.provider_action_reconciliation_events(node_execution_id, created_at desc);
create unique index if not exists idx_provider_action_reconciliation_final_once
  on public.provider_action_reconciliation_events(node_execution_id)
  where decision in ('confirmed_succeeded','confirmed_not_performed');

alter table public.provider_action_reconciliation_events enable row level security;
revoke all on public.provider_action_reconciliation_events from public, anon, authenticated;
grant all on public.provider_action_reconciliation_events to service_role;
comment on table public.provider_action_reconciliation_events is
  'Append-only operator decisions for provider outcomes that could not be determined automatically. Does not store credentials, action arguments, or provider response bodies.';

create or replace function public.record_provider_action_reconciliation(
  p_execution_id text,
  p_node_execution_id text,
  p_org_id text,
  p_actor_id uuid,
  p_decision text,
  p_provider_reference text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  execution_row public.executions%rowtype;
  node_row public.node_executions%rowtype;
  final_exists boolean;
  safe_reference text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_actor_id is null then return jsonb_build_object('error','actor_required'); end if;
  if p_decision is null or p_decision not in ('confirmed_succeeded','confirmed_not_performed','still_unknown') then
    return jsonb_build_object('error','invalid_decision');
  end if;
  if p_provider_reference is not null and char_length(p_provider_reference) > 200 then
    return jsonb_build_object('error','provider_reference_too_long');
  end if;

  select e.* into execution_row
  from public.executions e join public.projects p on p.id = e.project_id
  where e.id::text = p_execution_id and p.org_id::text = p_org_id
  for update of e;
  if not found then return jsonb_build_object('error','execution_not_found'); end if;
  if execution_row.status <> 'failed' then return jsonb_build_object('error','execution_not_failed'); end if;

  select * into node_row from public.node_executions
  where id::text = p_node_execution_id and execution_id::text = p_execution_id
  for update;
  if not found then return jsonb_build_object('error','node_execution_not_found'); end if;
  if node_row.status not in ('error','timeout')
     or coalesce(node_row.error ->> 'code','') not in ('PROVIDER_OUTCOME_UNKNOWN','EXECUTION_OUTCOME_UNKNOWN','WORKER_CRASH_DURING_NODE') then
    return jsonb_build_object('error','node_outcome_not_ambiguous');
  end if;

  select exists (
    select 1 from public.provider_action_reconciliation_events r
    where r.node_execution_id = p_node_execution_id
      and r.decision in ('confirmed_succeeded','confirmed_not_performed')
  ) into final_exists;
  if final_exists then return jsonb_build_object('error','already_reconciled'); end if;

  safe_reference := nullif(btrim(p_provider_reference), '');
  insert into public.provider_action_reconciliation_events(
    execution_id,node_execution_id,org_id,actor_id,decision,provider_reference
  ) values (
    p_execution_id,p_node_execution_id,p_org_id,p_actor_id,p_decision,safe_reference
  );
  return jsonb_build_object(
    'execution_id',p_execution_id,
    'node_execution_id',p_node_execution_id,
    'decision',p_decision,
    'terminal',p_decision in ('confirmed_succeeded','confirmed_not_performed'),
    'automatic_resume',false
  );
exception when unique_violation then
  return jsonb_build_object('error','already_reconciled');
end;
$$;

revoke all on function public.record_provider_action_reconciliation(text,text,text,uuid,text,text) from public, anon, authenticated;
grant execute on function public.record_provider_action_reconciliation(text,text,text,uuid,text,text) to service_role;

create or replace function public.prevent_provider_action_reconciliation_mutation()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'provider action reconciliation events are append-only';
end; $$;
create trigger provider_action_reconciliation_events_append_only
  before update or delete on public.provider_action_reconciliation_events
  for each row execute function public.prevent_provider_action_reconciliation_mutation();
create trigger provider_action_reconciliation_events_no_truncate
  before truncate on public.provider_action_reconciliation_events
  for each statement execute function public.prevent_provider_action_reconciliation_mutation();
revoke all on function public.prevent_provider_action_reconciliation_mutation() from public, anon, authenticated;
