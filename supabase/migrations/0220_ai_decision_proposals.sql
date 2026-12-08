-- 0220_ai_decision_proposals.sql
-- Duplicate decision detection: when an AI step keeps producing the same
-- decision across runs, lay offers a deterministic replacement — pin the
-- step's answer so it stops calling the model and returns the same decision
-- for zero tokens. One pending proposal per (org, workflow, node) keeps the
-- inbox honest; applying is a version-fenced, hash-fenced JSON edit done
-- inside an RPC with row locks (the same fencing the incident repairs use).
-- Service-role only: the sweep creates proposals, the apply route runs the
-- RPC after owner/admin gating.

create table if not exists public.ai_decision_proposals (
  id text primary key default ('adp-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  project_id text not null,
  workflow_id text not null references public.workflows(id) on delete cascade,
  node_id text not null check (length(node_id) <= 200),
  node_label text not null default '' check (length(node_label) <= 200),
  node_type text not null check (node_type in ('ai_agent','openai_completion')),
  decision_fingerprint text not null check (decision_fingerprint ~ '^[a-f0-9]{64}$'),
  decision_value text not null check (length(decision_value) <= 4000),
  suggested_output jsonb not null,
  occurrences integer not null check (occurrences >= 2),
  window_total integer not null check (window_total >= occurrences),
  base_workflow_version integer not null check (base_workflow_version >= 1),
  base_workflow_sha256 text not null check (base_workflow_sha256 ~ '^[a-f0-9]{64}$'),
  status text not null default 'pending'
    check (status in ('pending','applied','dismissed','stale','expired')),
  estimated_tokens_per_run bigint,
  created_by uuid references auth.users(id) on delete set null,
  applied_by uuid references auth.users(id) on delete set null,
  applied_version integer,
  applied_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '14 days'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- At most one open suggestion per step: a superseding scan replaces the
-- pending row instead of stacking duplicates in the inbox.
create unique index if not exists ai_decision_proposals_one_pending_per_node
  on public.ai_decision_proposals (org_id, workflow_id, node_id)
  where status = 'pending';

create index if not exists ai_decision_proposals_org_status_idx
  on public.ai_decision_proposals (org_id, status, created_at);

alter table public.ai_decision_proposals enable row level security;
revoke all on public.ai_decision_proposals from anon, authenticated;

drop trigger if exists ai_decision_proposals_set_updated_at on public.ai_decision_proposals;
create trigger ai_decision_proposals_set_updated_at
  before update on public.ai_decision_proposals
  for each row execute function public.set_updated_at();

-- Create (or return the already-pending) proposal. All fencing lives here:
-- the workflow must exist in the org at the scanned version, the node must
-- still be the scanned AI step without a pinned answer, and the base hash is
-- computed from the live row so a concurrent edit can never apply.
create or replace function public.create_ai_decision_proposal(
  p_org_id text, p_project_id text, p_workflow_id text,
  p_node_id text, p_node_label text, p_node_type text,
  p_decision_fingerprint text, p_decision_value text,
  p_suggested_output jsonb,
  p_occurrences integer, p_window_total integer,
  p_base_workflow_version integer,
  p_estimated_tokens_per_run bigint,
  p_actor_id uuid
) returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  workflow_row public.workflows%rowtype;
  node_value jsonb;
  base_hash text;
  new_id text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_actor_id is not null then
    if not exists (
      select 1 from public.organization_members
      where org_id = p_org_id and user_id = p_actor_id and status = 'active'
    ) then return jsonb_build_object('error', 'actor_not_member'); end if;
  end if;
  select * into workflow_row from public.workflows
    where id = p_workflow_id
      and project_id = p_project_id
      and project_id in (select id from public.projects where org_id = p_org_id);
  if workflow_row.id is null then return jsonb_build_object('error', 'workflow_not_found'); end if;
  if workflow_row.version is distinct from p_base_workflow_version then
    return jsonb_build_object('error', 'workflow_changed');
  end if;
  if jsonb_typeof(workflow_row.definition->'nodes') is distinct from 'array' then
    return jsonb_build_object('error', 'workflow_definition_invalid');
  end if;
  select item.value into node_value
    from jsonb_array_elements(workflow_row.definition->'nodes') as item(value)
    where item.value->>'id' = p_node_id;
  if node_value is null then return jsonb_build_object('error', 'node_not_found'); end if;
  if node_value->>'type' is distinct from p_node_type then
    return jsonb_build_object('error', 'node_changed');
  end if;
  if node_value->'data' ? 'deterministicOutput' then
    return jsonb_build_object('error', 'already_deterministic');
  end if;
  if jsonb_typeof(p_suggested_output) is distinct from 'object'
    or not (p_suggested_output ?| array['response','text','json']) then
    return jsonb_build_object('error', 'invalid_suggested_output');
  end if;
  base_hash := encode(extensions.digest(convert_to(workflow_row.definition::text, 'UTF8'), 'sha256'), 'hex');

  insert into public.ai_decision_proposals
    (org_id, project_id, workflow_id, node_id, node_label, node_type,
     decision_fingerprint, decision_value, suggested_output,
     occurrences, window_total, base_workflow_version, base_workflow_sha256,
     estimated_tokens_per_run, created_by)
  values
    (p_org_id, p_project_id, p_workflow_id, p_node_id, coalesce(p_node_label, ''), p_node_type,
     p_decision_fingerprint, p_decision_value, p_suggested_output,
     p_occurrences, p_window_total, p_base_workflow_version, base_hash,
     p_estimated_tokens_per_run, p_actor_id)
  on conflict (org_id, workflow_id, node_id) where status = 'pending' do nothing
  returning id into new_id;

  if new_id is null then
    select id into new_id from public.ai_decision_proposals
      where org_id = p_org_id and workflow_id = p_workflow_id and node_id = p_node_id
        and status = 'pending';
    return jsonb_build_object('id', new_id, 'existing', true);
  end if;
  return jsonb_build_object('id', new_id, 'existing', false);
end
$fn$;

-- Apply a pending proposal: pin the step's decision on the workflow. Version-
-- and hash-fenced like the incident repairs — a workflow edited since the
-- scan is marked stale instead of patched blindly.
create or replace function public.apply_ai_decision_proposal(
  p_proposal_id text, p_org_id text, p_actor_id uuid
) returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  proposal_row public.ai_decision_proposals%rowtype;
  workflow_row public.workflows%rowtype;
  actor_role text;
  node_position bigint;
  node_value jsonb;
  next_definition jsonb;
  next_version integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  select role into actor_role from public.organization_members
    where org_id = p_org_id and user_id = p_actor_id and status = 'active' for share;
  if actor_role is null or actor_role not in ('owner','admin') then
    return jsonb_build_object('error', 'actor_forbidden');
  end if;
  select * into proposal_row from public.ai_decision_proposals
    where id = p_proposal_id and org_id = p_org_id for update;
  if not found then return jsonb_build_object('error', 'proposal_not_found'); end if;
  if proposal_row.status = 'applied' then
    return jsonb_build_object('id', proposal_row.id, 'status', 'applied', 'version', proposal_row.applied_version, 'already_applied', true);
  end if;
  if proposal_row.status <> 'pending' then return jsonb_build_object('error', 'proposal_not_pending'); end if;
  if proposal_row.expires_at <= now() then
    update public.ai_decision_proposals set status = 'expired', updated_at = now() where id = proposal_row.id;
    return jsonb_build_object('error', 'proposal_expired');
  end if;
  select * into workflow_row from public.workflows
    where id = proposal_row.workflow_id and project_id = proposal_row.project_id for update;
  if workflow_row.id is null then return jsonb_build_object('error', 'workflow_not_found'); end if;
  if workflow_row.version <> proposal_row.base_workflow_version
    or encode(extensions.digest(convert_to(workflow_row.definition::text, 'UTF8'), 'sha256'), 'hex') <> proposal_row.base_workflow_sha256 then
    update public.ai_decision_proposals set status = 'stale', updated_at = now(), reviewed_by = p_actor_id, reviewed_at = now()
      where id = proposal_row.id;
    return jsonb_build_object('error', 'workflow_changed');
  end if;
  select item.ordinality into node_position
    from jsonb_array_elements(workflow_row.definition->'nodes') with ordinality as item(value, ordinality)
    where item.value->>'id' = proposal_row.node_id;
  if node_position is null then
    update public.ai_decision_proposals set status = 'stale', updated_at = now(), reviewed_by = p_actor_id, reviewed_at = now()
      where id = proposal_row.id;
    return jsonb_build_object('error', 'workflow_changed');
  end if;
  node_value := workflow_row.definition #> array['nodes', (node_position - 1)::text];
  if node_value->>'type' is distinct from proposal_row.node_type
    or jsonb_typeof(node_value->'data') is distinct from 'object'
    or node_value->'data' ? 'deterministicOutput' then
    return jsonb_build_object('error', 'node_changed');
  end if;
  next_definition := jsonb_set(
    workflow_row.definition,
    array['nodes', (node_position - 1)::text, 'data', 'deterministicOutput'],
    proposal_row.suggested_output,
    true
  );
  next_version := workflow_row.version + 1;
  insert into public.workflow_versions(workflow_id, version, definition, created_by)
    values (workflow_row.id, next_version, next_definition, p_actor_id);
  update public.workflows
    set definition = next_definition, version = next_version,
        is_valid = true, validation_errors = '[]'::jsonb, updated_at = now()
    where id = workflow_row.id;
  update public.ai_decision_proposals
    set status = 'applied', applied_by = p_actor_id, applied_version = next_version,
        applied_at = now(), reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
    where id = proposal_row.id;
  return jsonb_build_object('id', proposal_row.id, 'status', 'applied', 'version', next_version);
end
$fn$;

comment on table public.ai_decision_proposals is
  'Repeating AI decisions surfaced as deterministic-replacement offers: pinning the step stops the model calls at zero tokens.';
