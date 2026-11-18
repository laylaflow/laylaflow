-- 0117 — durable AI execution incidents and guarded workflow repair proposals.
-- All proposal data is immutable; review and application are separate, atomic transitions.
create table if not exists public.execution_ai_incidents (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  -- Keep historical incidents when a project, workflow, or execution is deleted.
  project_id text not null,
  workflow_id text not null,
  execution_id text not null,
  requested_by uuid not null,
  evidence_sha256 text not null check (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  diagnosis jsonb not null,
  proposal_diff jsonb not null default '[]'::jsonb,
  proposed_definition jsonb,
  proposal_sha256 text check (proposal_sha256 is null or proposal_sha256 ~ '^[a-f0-9]{64}$'),
  base_workflow_version integer not null check (base_workflow_version >= 1),
  base_workflow_sha256 text not null check (base_workflow_sha256 ~ '^[a-f0-9]{64}$'),
  status text not null default 'diagnosed'
    check (status in ('diagnosed','pending_review','approved','rejected','applied','stale','expired')),
  reviewed_by uuid,
  self_approved boolean not null default false,
  review_note text,
  reviewed_at timestamptz,
  applied_by uuid,
  applied_version integer,
  applied_at timestamptz,
  expires_at timestamptz not null default (now() + interval '7 days'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, execution_id, evidence_sha256),
  check (jsonb_typeof(diagnosis) = 'object'),
  check (pg_column_size(diagnosis) <= 131072),
  check (pg_column_size(proposal_diff) <= 65536),
  check (proposed_definition is null or pg_column_size(proposed_definition) <= 2097152),
  check (case when jsonb_typeof(proposal_diff) = 'array' then
      ((proposed_definition is null and proposal_sha256 is null and jsonb_array_length(proposal_diff) = 0)
        or (proposed_definition is not null and jsonb_typeof(proposed_definition) = 'object'
          and proposal_sha256 is not null and jsonb_array_length(proposal_diff) between 1 and 5))
    else false end),
  check (
    (status = 'diagnosed' and proposed_definition is null and reviewed_at is null and applied_at is null)
    or (status = 'pending_review' and proposed_definition is not null and reviewed_at is null and applied_at is null)
    or (status = 'expired' and proposed_definition is not null and applied_at is null)
    or (status in ('approved','rejected','stale') and proposed_definition is not null and reviewed_at is not null and applied_at is null)
    or (status = 'applied' and proposed_definition is not null and reviewed_at is not null
      and applied_by is not null and applied_version is not null and applied_at is not null)
  )
);

create index if not exists idx_execution_ai_incidents_org_created
  on public.execution_ai_incidents(org_id, created_at desc);
create index if not exists idx_execution_ai_incidents_execution
  on public.execution_ai_incidents(org_id, execution_id, created_at desc);
create index if not exists idx_execution_ai_incidents_review
  on public.execution_ai_incidents(org_id, status, created_at desc);

create table if not exists public.execution_ai_incident_events (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  incident_id uuid not null references public.execution_ai_incidents(id) on delete cascade,
  actor_id uuid,
  event_type text not null check (event_type in ('diagnosed','approved','rejected','applied','stale','expired')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  check (pg_column_size(metadata) <= 8192)
);
create index if not exists idx_execution_ai_incident_events_incident
  on public.execution_ai_incident_events(org_id, incident_id, created_at asc);
alter table public.execution_ai_incidents enable row level security;
alter table public.execution_ai_incident_events enable row level security;
revoke all on public.execution_ai_incidents, public.execution_ai_incident_events from public, anon, authenticated;
grant all on public.execution_ai_incidents, public.execution_ai_incident_events to service_role;

create or replace function public.prevent_execution_ai_incident_evidence_mutation()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.org_id is distinct from old.org_id
    or new.project_id is distinct from old.project_id
    or new.workflow_id is distinct from old.workflow_id
    or new.execution_id is distinct from old.execution_id
    or new.requested_by is distinct from old.requested_by
    or new.evidence_sha256 is distinct from old.evidence_sha256
    or new.diagnosis is distinct from old.diagnosis
    or new.proposal_diff is distinct from old.proposal_diff
    or new.proposed_definition is distinct from old.proposed_definition
    or new.proposal_sha256 is distinct from old.proposal_sha256
    or new.base_workflow_version is distinct from old.base_workflow_version
    or new.base_workflow_sha256 is distinct from old.base_workflow_sha256
    or new.expires_at is distinct from old.expires_at then
    raise exception 'execution AI incident evidence and proposal are immutable';
  end if;
  return new;
end; $$;
drop trigger if exists execution_ai_incidents_immutable_evidence on public.execution_ai_incidents;
create trigger execution_ai_incidents_immutable_evidence
  before update on public.execution_ai_incidents
  for each row execute function public.prevent_execution_ai_incident_evidence_mutation();
revoke all on function public.prevent_execution_ai_incident_evidence_mutation() from public, anon, authenticated;

create or replace function public.prevent_execution_ai_incident_event_mutation()
returns trigger language plpgsql set search_path = public as $
begin
  raise exception 'execution AI incident events are append-only';
end; $;
drop trigger if exists execution_ai_incident_events_append_only on public.execution_ai_incident_events;
create trigger execution_ai_incident_events_append_only
  before update or delete on public.execution_ai_incident_events
  for each row execute function public.prevent_execution_ai_incident_event_mutation();
revoke all on function public.prevent_execution_ai_incident_event_mutation() from public, anon, authenticated;

create or replace function public.create_execution_ai_incident(
  p_org_id text, p_project_id text, p_workflow_id text, p_execution_id text,
  p_actor_id uuid, p_evidence_sha256 text, p_diagnosis jsonb,
  p_proposed_definition jsonb, p_proposal_diff jsonb, p_base_workflow_version integer
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  project_org text;
  workflow_row public.workflows%rowtype;
  execution_row public.executions%rowtype;
  incident_row public.execution_ai_incidents%rowtype;
  base_hash text;
  proposal_hash text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_evidence_sha256 is null or p_evidence_sha256 !~ '^[a-f0-9]{64}$' then return jsonb_build_object('error','invalid_evidence_hash'); end if;
  if p_diagnosis is null or jsonb_typeof(p_diagnosis) <> 'object' or pg_column_size(p_diagnosis) > 131072 then return jsonb_build_object('error','diagnosis_too_large'); end if;
  if jsonb_typeof(coalesce(p_diagnosis->'findings','[]'::jsonb)) <> 'array' then return jsonb_build_object('error','invalid_diagnosis'); end if;
  if coalesce(pg_column_size(p_proposal_diff),0) > 65536 then return jsonb_build_object('error','proposal_too_large'); end if;
  if p_proposed_definition is not null and pg_column_size(p_proposed_definition) > 2097152 then return jsonb_build_object('error','definition_too_large'); end if;
  select org_id into project_org from public.projects where id=p_project_id;
  if project_org is distinct from p_org_id then return jsonb_build_object('error','project_scope_mismatch'); end if;
  select * into workflow_row from public.workflows where id=p_workflow_id and project_id=p_project_id;
  if workflow_row.id is null or workflow_row.version is distinct from p_base_workflow_version then return jsonb_build_object('error','workflow_version_mismatch'); end if;
  select * into execution_row from public.executions
    where id=p_execution_id and workflow_id=p_workflow_id and project_id=p_project_id;
  if execution_row.id is null then return jsonb_build_object('error','execution_scope_mismatch'); end if;
  if not exists (select 1 from public.organization_members where org_id=p_org_id and user_id=p_actor_id and status='active') then
    return jsonb_build_object('error','actor_not_member');
  end if;
  base_hash := encode(extensions.digest(convert_to(workflow_row.definition::text,'UTF8'),'sha256'),'hex');
  if jsonb_typeof(coalesce(p_proposal_diff,'[]'::jsonb)) is distinct from 'array' then
    return jsonb_build_object('error','invalid_proposal_diff');
  end if;
  if p_proposed_definition is not null then
    if jsonb_typeof(p_proposed_definition) <> 'object' then
      return jsonb_build_object('error','invalid_proposal_diff');
    end if;
    if jsonb_array_length(p_proposal_diff) not between 1 and 5 then
      return jsonb_build_object('error','invalid_proposal_diff');
    end if;
    proposal_hash := encode(extensions.digest(convert_to(p_proposed_definition::text,'UTF8'),'sha256'),'hex');
  else
    if coalesce(jsonb_array_length(p_proposal_diff),0) <> 0 then return jsonb_build_object('error','invalid_proposal_diff'); end if;
    proposal_hash := null;
  end if;
  insert into public.execution_ai_incidents(
    org_id,project_id,workflow_id,execution_id,requested_by,evidence_sha256,diagnosis,
    proposal_diff,proposed_definition,proposal_sha256,base_workflow_version,base_workflow_sha256,status
  ) values (
    p_org_id,p_project_id,p_workflow_id,p_execution_id,p_actor_id,p_evidence_sha256,p_diagnosis,
    coalesce(p_proposal_diff,'[]'::jsonb),p_proposed_definition,proposal_hash,p_base_workflow_version,base_hash,
    case when p_proposed_definition is null then 'diagnosed' else 'pending_review' end
  ) on conflict (org_id,execution_id,evidence_sha256) do nothing returning * into incident_row;
  if incident_row.id is null then
    select * into incident_row from public.execution_ai_incidents
      where org_id=p_org_id and execution_id=p_execution_id and evidence_sha256=p_evidence_sha256;
    return jsonb_build_object('id',incident_row.id,'status',incident_row.status,
      'proposal_sha256',incident_row.proposal_sha256,'created_at',incident_row.created_at,'deduplicated',true);
  end if;
  insert into public.execution_ai_incident_events(org_id,incident_id,actor_id,event_type,metadata)
    values (p_org_id,incident_row.id,p_actor_id,'diagnosed',
      jsonb_build_object('has_repair_proposal',p_proposed_definition is not null,'finding_count',jsonb_array_length(coalesce(p_diagnosis->'findings','[]'::jsonb))));
  return jsonb_build_object('id',incident_row.id,'status',incident_row.status,
    'proposal_sha256',incident_row.proposal_sha256,'created_at',incident_row.created_at,'deduplicated',false);
end; $$;

create or replace function public.resolve_execution_ai_incident(
  p_incident_id uuid, p_org_id text, p_reviewer_id uuid,
  p_status text, p_expected_proposal_sha256 text, p_review_note text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  incident_row public.execution_ai_incidents%rowtype;
  reviewer_role text;
  other_reviewers integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_status is null or p_status not in ('approved','rejected') then return jsonb_build_object('error','invalid_status'); end if;
  select role into reviewer_role from public.organization_members
    where org_id=p_org_id and user_id=p_reviewer_id and status='active' for share;
  if reviewer_role is null or reviewer_role not in ('owner','admin') then return jsonb_build_object('error','reviewer_forbidden'); end if;
  select * into incident_row from public.execution_ai_incidents
    where id=p_incident_id and org_id=p_org_id for update;
  if not found then return jsonb_build_object('error','incident_not_found'); end if;
  if incident_row.status <> 'pending_review' then return jsonb_build_object('error','incident_not_pending','status',incident_row.status); end if;
  if incident_row.expires_at <= now() then
    update public.execution_ai_incidents set status='expired',updated_at=now() where id=incident_row.id;
    insert into public.execution_ai_incident_events(org_id,incident_id,actor_id,event_type)
      values (p_org_id,incident_row.id,p_reviewer_id,'expired');
    return jsonb_build_object('error','incident_expired');
  end if;
  if incident_row.proposal_sha256 is null or incident_row.proposal_sha256 is distinct from p_expected_proposal_sha256 then
    return jsonb_build_object('error','proposal_hash_mismatch');
  end if;
  if p_status='approved' and incident_row.requested_by=p_reviewer_id then
    select count(*) into other_reviewers from public.organization_members
      where org_id=p_org_id and status='active' and role in ('owner','admin') and user_id<>p_reviewer_id;
    if other_reviewers > 0 then return jsonb_build_object('error','different_reviewer_required'); end if;
    update public.execution_ai_incidents set self_approved=true where id=incident_row.id;
  end if;
  update public.execution_ai_incidents set status=p_status,reviewed_by=p_reviewer_id,
    review_note=left(coalesce(p_review_note,''),2000),reviewed_at=now(),updated_at=now()
    where id=incident_row.id returning * into incident_row;
  insert into public.execution_ai_incident_events(org_id,incident_id,actor_id,event_type,metadata)
    values (p_org_id,incident_row.id,p_reviewer_id,p_status,jsonb_build_object('self_approved',incident_row.self_approved));
  return jsonb_build_object('id',incident_row.id,'status',incident_row.status,
    'proposal_sha256',incident_row.proposal_sha256,'reviewed_at',incident_row.reviewed_at);
end; $$;

create or replace function public.apply_execution_ai_incident_repair(
  p_incident_id uuid, p_org_id text, p_actor_id uuid,
  p_expected_proposal_sha256 text, p_validation_errors jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  incident_row public.execution_ai_incidents%rowtype;
  workflow_row public.workflows%rowtype;
  actor_role text;
  next_version integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  select role into actor_role from public.organization_members
    where org_id=p_org_id and user_id=p_actor_id and status='active' for share;
  if actor_role is null or actor_role not in ('owner','admin') then return jsonb_build_object('error','actor_forbidden'); end if;
  select * into incident_row from public.execution_ai_incidents
    where id=p_incident_id and org_id=p_org_id for update;
  if not found then return jsonb_build_object('error','incident_not_found'); end if;
  if incident_row.status='applied' then
    return jsonb_build_object('id',incident_row.id,'status','applied','version',incident_row.applied_version,'already_applied',true);
  end if;
  if incident_row.status <> 'approved' then return jsonb_build_object('error','incident_not_approved'); end if;
  if incident_row.expires_at <= now() then
    update public.execution_ai_incidents set status='expired',updated_at=now() where id=incident_row.id;
    insert into public.execution_ai_incident_events(org_id,incident_id,actor_id,event_type)
      values (p_org_id,incident_row.id,p_actor_id,'expired');
    return jsonb_build_object('error','incident_expired');
  end if;
  if incident_row.proposal_sha256 is null or incident_row.proposal_sha256 is distinct from p_expected_proposal_sha256 then
    return jsonb_build_object('error','proposal_hash_mismatch');
  end if;
  select * into workflow_row from public.workflows
    where id=incident_row.workflow_id and project_id=incident_row.project_id for update;
  if workflow_row.id is null then return jsonb_build_object('error','workflow_not_found'); end if;
  if workflow_row.version <> incident_row.base_workflow_version
    or encode(extensions.digest(convert_to(workflow_row.definition::text,'UTF8'),'sha256'),'hex') <> incident_row.base_workflow_sha256 then
    update public.execution_ai_incidents set status='stale',updated_at=now() where id=incident_row.id;
    insert into public.execution_ai_incident_events(org_id,incident_id,actor_id,event_type,metadata)
      values (p_org_id,incident_row.id,p_actor_id,'stale',jsonb_build_object('current_workflow_version',workflow_row.version));
    return jsonb_build_object('error','workflow_changed');
  end if;
  if jsonb_typeof(incident_row.proposed_definition) <> 'object'
    or jsonb_typeof(coalesce(p_validation_errors,'[]'::jsonb)) is distinct from 'array'
    or jsonb_array_length(coalesce(p_validation_errors,'[]'::jsonb)) > 0 then
    return jsonb_build_object('error','proposed_workflow_invalid');
  end if;
  next_version := workflow_row.version + 1;
  insert into public.workflow_versions(workflow_id,version,definition,created_by)
    values (workflow_row.id,next_version,incident_row.proposed_definition,p_actor_id);
  update public.workflows set definition=incident_row.proposed_definition,version=next_version,
    is_valid=true,validation_errors='[]'::jsonb,updated_at=now()
    where id=workflow_row.id;
  update public.execution_ai_incidents set status='applied',applied_by=p_actor_id,
    applied_version=next_version,applied_at=now(),updated_at=now()
    where id=incident_row.id returning * into incident_row;
  insert into public.execution_ai_incident_events(org_id,incident_id,actor_id,event_type,metadata)
    values (p_org_id,incident_row.id,p_actor_id,'applied',jsonb_build_object('workflow_version',next_version));
  return jsonb_build_object('id',incident_row.id,'status','applied','version',next_version,'already_applied',false);
end; $$;

revoke all on function public.create_execution_ai_incident(text,text,text,text,uuid,text,jsonb,jsonb,jsonb,integer) from public,anon,authenticated;
grant execute on function public.create_execution_ai_incident(text,text,text,text,uuid,text,jsonb,jsonb,jsonb,integer) to service_role;
revoke all on function public.resolve_execution_ai_incident(uuid,text,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.resolve_execution_ai_incident(uuid,text,uuid,text,text,text) to service_role;
revoke all on function public.apply_execution_ai_incident_repair(uuid,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.apply_execution_ai_incident_repair(uuid,text,uuid,text,jsonb) to service_role;

create or replace function public.expire_execution_ai_incidents(p_org_id text)
returns integer language plpgsql security definer set search_path = public as $expire$
declare
  affected integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  with expired as (
    update public.execution_ai_incidents
      set status='expired',updated_at=now()
      where org_id=p_org_id and status in ('pending_review','approved') and expires_at <= now()
      returning id
  )
  insert into public.execution_ai_incident_events(org_id,incident_id,event_type,metadata)
    select p_org_id,id,'expired','{}'::jsonb from expired;
  get diagnostics affected = row_count;
  return affected;
end; $expire$;
revoke all on function public.expire_execution_ai_incidents(text) from public,anon,authenticated;
grant execute on function public.expire_execution_ai_incidents(text) to service_role;
