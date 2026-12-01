-- 0203_office_event_trigger.sql
-- Virtual Office: an App event trigger node. A graph can start when something new
-- happens in a connected app (a new Gmail message, a new Slack message, a new
-- RSS item ...), polled with the same providers the canvas event triggers use.
--
--   1. office_workflow_nodes.type accepts 'trigger_event'.
--   2. office_event_trigger_state: one row per event node holding the resume
--      cursor, the next poll time, a claim and the failure count, so several
--      workers never poll the same node at once.
--   3. claim_due_office_event_triggers(): service-role only, FOR UPDATE SKIP LOCKED.

alter table public.office_workflow_nodes
  drop constraint if exists office_workflow_nodes_type_check;
alter table public.office_workflow_nodes
  add constraint office_workflow_nodes_type_check
  check (type in ('trigger_webhook', 'trigger_schedule', 'trigger_event', 'agent', 'http', 'action'));

create table if not exists public.office_event_trigger_state (
  node_id text primary key references public.office_workflow_nodes(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  integration text not null check (length(integration) <= 64),
  config_hash text not null default '' check (length(config_hash) <= 80),
  cursor jsonb,
  poll_interval_seconds integer not null default 300 check (poll_interval_seconds between 60 and 86400),
  next_poll_at timestamptz,
  last_polled_at timestamptz,
  last_error text check (last_error is null or length(last_error) <= 500),
  consecutive_failures integer not null default 0,
  claimed_at timestamptz,
  claim_token uuid,
  updated_at timestamptz not null default now()
);

create index if not exists office_event_trigger_state_due_idx
  on public.office_event_trigger_state (next_poll_at)
  where next_poll_at is not null;

alter table public.office_event_trigger_state enable row level security;
revoke all on public.office_event_trigger_state from anon, authenticated;

create or replace function public.claim_due_office_event_triggers(p_limit integer default 25)
returns table(node_id text, org_id text, integration text, cursor jsonb, poll_interval_seconds integer, consecutive_failures integer, claim_token uuid)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' then raise exception 'service_role required'; end if;
  return query
  with candidates as (
    select s.node_id
    from public.office_event_trigger_state s
    where s.next_poll_at is not null
      and s.next_poll_at <= now()
      and (s.claimed_at is null or s.claimed_at < now() - interval '5 minutes')
    order by s.next_poll_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 25), 100))
  )
  update public.office_event_trigger_state s
  set claimed_at = now(),
      claim_token = gen_random_uuid(),
      updated_at = now()
  from candidates c
  where s.node_id = c.node_id
  returning s.node_id, s.org_id, s.integration, s.cursor, s.poll_interval_seconds, s.consecutive_failures, s.claim_token;
end;
$$;

revoke all on function public.claim_due_office_event_triggers(integer) from public, anon, authenticated;
grant execute on function public.claim_due_office_event_triggers(integer) to service_role;
