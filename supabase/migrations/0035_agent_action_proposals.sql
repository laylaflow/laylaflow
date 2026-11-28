-- Agent write operations are proposals only. This migration deliberately adds no
-- provider executor; approving a proposal records authorization but cannot run it.
create table if not exists public.agent_action_proposals (
  id uuid primary key default gen_random_uuid(),
  org_id text not null,
  project_id text not null references public.projects(id) on delete cascade,
  run_id text not null references public.agent_runs(id) on delete cascade,
  requested_by uuid not null,
  integration_id text not null,
  credential_id text not null,
  operation text not null,
  title text not null check (char_length(title) between 1 and 200),
  summary text not null check (char_length(summary) between 1 and 2000),
  action_payload jsonb not null,
  payload_sha256 text not null check (payload_sha256 ~ '^[a-f0-9]{64}$'),
  status text not null default 'pending' check (status in ('pending','approved','rejected','expired','cancelled')),
  reviewed_by uuid,
  review_note text,
  reviewed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '7 days'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (pg_column_size(action_payload) <= 65536)
);
create index if not exists idx_agent_action_proposals_org_status_created
  on public.agent_action_proposals(org_id, status, created_at desc);
create index if not exists idx_agent_action_proposals_run
  on public.agent_action_proposals(run_id, created_at asc);
create unique index if not exists idx_agent_action_proposals_idempotency
  on public.agent_action_proposals(run_id, credential_id, operation, payload_sha256);
alter table public.agent_action_proposals enable row level security;
revoke all on public.agent_action_proposals from public, anon, authenticated;
grant all on public.agent_action_proposals to service_role;
comment on table public.agent_action_proposals is 'Immutable proposed agent side effects. Approval records authorization only; no provider execution is performed by this table or its decision RPC.';
comment on column public.agent_action_proposals.action_payload is 'Private immutable provider operation arguments; never exposed by list/decision APIs.';

create or replace function public.create_agent_action_proposal(
  p_org_id text, p_project_id text, p_run_id text, p_requested_by uuid,
  p_integration_id text, p_credential_id text, p_operation text,
  p_title text, p_summary text, p_action_payload jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  project_org text;
  credential_row record;
  run_row record;
  proposal_row public.agent_action_proposals%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if pg_column_size(coalesce(p_action_payload, '{}'::jsonb)) > 65536 then return jsonb_build_object('error','payload_too_large'); end if;
  select org_id into project_org from public.projects where id = p_project_id;
  if project_org is null or project_org <> p_org_id then return jsonb_build_object('error','project_scope_mismatch'); end if;
  select id, org_id, user_id, project_id into run_row from public.agent_runs where id = p_run_id;
  if run_row.id is null or run_row.org_id is distinct from p_org_id or run_row.user_id is distinct from p_requested_by or run_row.project_id is distinct from p_project_id then
    return jsonb_build_object('error','run_scope_mismatch');
  end if;
  select id, project_id, integration_id, is_valid into credential_row
    from public.credentials where id = p_credential_id and project_id = p_project_id
      and integration_id = p_integration_id and is_valid = true;
  if credential_row.id is null then return jsonb_build_object('error','credential_scope_mismatch'); end if;
  insert into public.agent_action_proposals(
    org_id, project_id, run_id, requested_by, integration_id, credential_id,
    operation, title, summary, action_payload, payload_sha256
  ) values (
    p_org_id, p_project_id, p_run_id, p_requested_by, p_integration_id, p_credential_id,
    p_operation, left(p_title,200), left(p_summary,2000), coalesce(p_action_payload,'{}'::jsonb),
    encode(extensions.digest(convert_to(coalesce(p_action_payload,'{}'::jsonb)::text, 'UTF8'), 'sha256'), 'hex')
  ) on conflict (run_id, credential_id, operation, payload_sha256) do nothing returning * into proposal_row;
  if proposal_row.id is null then
    select * into proposal_row from public.agent_action_proposals
      where run_id = p_run_id and credential_id = p_credential_id and operation = p_operation
        and payload_sha256 = encode(extensions.digest(convert_to(coalesce(p_action_payload,'{}'::jsonb)::text, 'UTF8'), 'sha256'), 'hex')
      limit 1;
  end if;
  return jsonb_build_object('id',proposal_row.id,'status',proposal_row.status,'payload_sha256',proposal_row.payload_sha256,'created_at',proposal_row.created_at);
end; $$;

create or replace function public.resolve_agent_action_proposal(
  p_proposal_id uuid, p_org_id text, p_reviewer_id uuid,
  p_status text, p_expected_payload_sha256 text, p_review_note text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  proposal_row public.agent_action_proposals%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_status is null or p_status not in ('approved','rejected') then return jsonb_build_object('error','invalid_status'); end if;
  select * into proposal_row from public.agent_action_proposals
    where id = p_proposal_id and org_id = p_org_id for update;
  if not found then return jsonb_build_object('error','proposal_not_found'); end if;
  if proposal_row.status <> 'pending' then return jsonb_build_object('error','proposal_not_pending','status',proposal_row.status); end if;
  if proposal_row.expires_at <= now() then
    update public.agent_action_proposals set status='expired', updated_at=now()
      where id=proposal_row.id and status='pending';
    return jsonb_build_object('error','proposal_expired');
  end if;
  if p_expected_payload_sha256 is null or p_expected_payload_sha256 !~ '^[a-f0-9]{64}$'
     or proposal_row.payload_sha256 <> p_expected_payload_sha256 then
    return jsonb_build_object('error','payload_hash_mismatch');
  end if;
  update public.agent_action_proposals set status=p_status, reviewed_by=p_reviewer_id,
    review_note=left(coalesce(p_review_note,''),2000), reviewed_at=now(), updated_at=now()
    where id=proposal_row.id returning * into proposal_row;
  -- Intentionally no provider call or queue publication here.
  return jsonb_build_object('id',proposal_row.id,'status',proposal_row.status,
    'payload_sha256',proposal_row.payload_sha256,'reviewed_at',proposal_row.reviewed_at,
    'execution_started',false);
end; $$;
revoke all on function public.create_agent_action_proposal(text,text,text,uuid,text,text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.create_agent_action_proposal(text,text,text,uuid,text,text,text,text,text,jsonb) to service_role;
revoke all on function public.resolve_agent_action_proposal(uuid,text,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.resolve_agent_action_proposal(uuid,text,uuid,text,text,text) to service_role;

create or replace function public.prevent_agent_action_payload_mutation()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.action_payload is distinct from old.action_payload
     or new.payload_sha256 is distinct from old.payload_sha256
     or new.org_id is distinct from old.org_id
     or new.project_id is distinct from old.project_id
     or new.run_id is distinct from old.run_id
     or new.requested_by is distinct from old.requested_by
     or new.integration_id is distinct from old.integration_id
     or new.credential_id is distinct from old.credential_id
     or new.operation is distinct from old.operation
     or new.title is distinct from old.title
     or new.summary is distinct from old.summary then
    raise exception 'agent action proposal payload and scope are immutable';
  end if;
  return new;
end; $$;
create trigger agent_action_proposals_immutable_payload
  before update on public.agent_action_proposals
  for each row execute function public.prevent_agent_action_payload_mutation();
revoke all on function public.prevent_agent_action_payload_mutation() from public, anon, authenticated;
