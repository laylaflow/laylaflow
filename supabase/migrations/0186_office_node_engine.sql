-- 0186_office_node_engine.sql
-- Virtual Office — the node engine: typed workflow nodes, directed node
-- connections and per-node run step traces, bound to the pre-built desks.
--
-- What this migration buys:
--   1. virtual_office_desks.role_slot: the typed role slot each desk fills
--      (FRONT_DESK_TRIAGE, RESEARCH_OPS, CONTENT_DRAFT,
--      EXECUTION_DISPATCH, EXECUTIVE_APPROVAL). Backfilled from desk codes.
--   2. The executive desk's autonomy tier becomes HUMAN_AUTHORITY
--      (previously spelled EXECUTIVE) so the enum matches the desk's
--      meaning: the human authority desk itself.
--   3. virtual_office_agents.approval_required_tools: the tool approval
--      matrix — which of the employee's allowed tools need human sign-off.
--   4. office_workflow_nodes + office_node_connections: the Office Node
--      Studio graph (trigger_webhook / agent / http / action nodes with
--      JSON configs, directed connections between them). Nodes bind to
--      desks by desk_code; the service layer validates org-scoped codes.
--   5. office_run_steps: the RunStepTrace — one row per node execution
--      (PENDING / RUNNING / PAUSED_APPROVAL / COMPLETED / FAILED) with the
--      structured input/output that the Desk Inspector and run traces read.
--   6. All three new tables join the realtime publication (0185 pattern)
--      with read-only grants for authenticated so Realtime RLS checks pass.

-- ── Desk role slots ──────────────────────────────────────
alter table public.virtual_office_desks
  add column if not exists role_slot text;

update public.virtual_office_desks set role_slot = case desk_code
  when 'DESK-01' then 'FRONT_DESK_TRIAGE'
  when 'DESK-02' then 'RESEARCH_OPS'
  when 'DESK-03' then 'CONTENT_DRAFT'
  when 'DESK-04' then 'EXECUTION_DISPATCH'
  when 'DESK-05' then 'EXECUTIVE_APPROVAL'
  else 'RESEARCH_OPS'
end
where role_slot is null;

alter table public.virtual_office_desks
  alter column role_slot set default 'RESEARCH_OPS';
do $$ begin
  alter table public.virtual_office_desks
    alter column role_slot set not null;
exception when undefined_column then null; end $$;

do $$ begin
  alter table public.virtual_office_desks
    add constraint virtual_office_desks_role_slot_check
    check (role_slot in ('FRONT_DESK_TRIAGE', 'RESEARCH_OPS', 'CONTENT_DRAFT', 'EXECUTION_DISPATCH', 'EXECUTIVE_APPROVAL'));
exception when duplicate_object then null; end $$;

comment on column public.virtual_office_desks.role_slot is
  'Typed role slot this desk fills (matches DeskRoleSlot). Extra desks default to RESEARCH_OPS.';

-- ── Autonomy tier: EXECUTIVE → HUMAN_AUTHORITY ───────────
update public.virtual_office_desks
  set autonomy_tier = 'HUMAN_AUTHORITY'
  where autonomy_tier = 'EXECUTIVE';

alter table public.virtual_office_desks
  drop constraint if exists virtual_office_desks_autonomy_tier_check;
do $$ begin
  alter table public.virtual_office_desks
    add constraint virtual_office_desks_autonomy_tier_check
    check (autonomy_tier in ('AUTO', 'SUPERVISED', 'HUMAN_AUTHORITY'));
exception when duplicate_object then null; end $$;

-- ── Tool approval matrix on AI employees ─────────────────
alter table public.virtual_office_agents
  add column if not exists approval_required_tools jsonb not null default '[]'::jsonb;

comment on column public.virtual_office_agents.approval_required_tools is
  'Subset of the employee''s tools that require human sign-off before execution.';

-- ── Office workflow nodes ────────────────────────────────
create table if not exists public.office_workflow_nodes (
  id text primary key default ('vnode-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  -- 'trigger_webhook' | 'agent' | 'http' | 'action'
  type text not null check (type in ('trigger_webhook', 'agent', 'http', 'action')),
  label text not null default '' check (length(label) <= 160),
  -- The desk this node binds to, by desk code (e.g. 'DESK-01'); empty for
  -- trigger/http nodes. Org-scoped validity is enforced by the service.
  desk_code text not null default '' check (desk_code = '' or desk_code ~ '^DESK-[0-9]{2,4}$'),
  pos_x integer not null default 0 check (pos_x >= 0),
  pos_y integer not null default 0 check (pos_y >= 0),
  -- TriggerWebhookConfig | AgentNodeConfig | HttpNodeConfig | ActionNodeConfig.
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ── Directed node connections ────────────────────────────
create table if not exists public.office_node_connections (
  id text primary key default ('vedge-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  source_node_id text not null references public.office_workflow_nodes(id) on delete cascade,
  target_node_id text not null references public.office_workflow_nodes(id) on delete cascade,
  source_desk_code text not null default '' check (length(source_desk_code) <= 12),
  target_desk_code text not null default '' check (length(target_desk_code) <= 12),
  label text not null default '' check (length(label) <= 160),
  condition text not null default '' check (length(condition) <= 300),
  created_at timestamptz not null default now()
);

-- ── Run step traces (one row per node execution) ─────────
create table if not exists public.office_run_steps (
  id text primary key default ('vstep-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  run_id text not null references public.virtual_office_runs(id) on delete cascade,
  node_id text references public.office_workflow_nodes(id) on delete set null,
  node_type text not null check (node_type in ('trigger_webhook', 'agent', 'http', 'action')),
  desk_code text not null default '' check (length(desk_code) <= 12),
  -- 'PENDING' | 'RUNNING' | 'PAUSED_APPROVAL' | 'COMPLETED' | 'FAILED'
  status text not null default 'PENDING' check (status in ('PENDING', 'RUNNING', 'PAUSED_APPROVAL', 'COMPLETED', 'FAILED')),
  input jsonb not null default '{}'::jsonb,
  output jsonb not null default '{}'::jsonb,
  error text not null default '' check (length(error) <= 2000),
  started_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists idx_office_workflow_nodes_org on public.office_workflow_nodes (org_id, created_at);
create index if not exists idx_office_node_connections_org on public.office_node_connections (org_id, created_at);
create index if not exists idx_office_node_connections_source on public.office_node_connections (source_node_id);
create index if not exists idx_office_run_steps_run on public.office_run_steps (run_id, started_at);
create index if not exists idx_office_run_steps_desk on public.office_run_steps (org_id, desk_code, started_at);

drop trigger if exists trg_office_workflow_nodes_updated_at on public.office_workflow_nodes;
create trigger trg_office_workflow_nodes_updated_at
  before update on public.office_workflow_nodes
  for each row execute function public.set_updated_at();

-- office_node_connections / office_run_steps are append-only.

-- ── RLS, realtime publication, read grants ───────────────
alter table public.office_workflow_nodes enable row level security;
alter table public.office_node_connections enable row level security;
alter table public.office_run_steps enable row level security;

create policy office_workflow_nodes_member on public.office_workflow_nodes
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));
create policy office_node_connections_member on public.office_node_connections
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));
create policy office_run_steps_member on public.office_run_steps
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));

revoke all on public.office_workflow_nodes from public, anon, authenticated;
revoke all on public.office_node_connections from public, anon, authenticated;
revoke all on public.office_run_steps from public, anon, authenticated;
grant all on public.office_workflow_nodes to service_role;
grant all on public.office_node_connections to service_role;
grant all on public.office_run_steps to service_role;

do $$ begin
  alter publication supabase_realtime add table public.office_workflow_nodes;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.office_node_connections;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.office_run_steps;
exception when duplicate_object then null; end $$;

grant select on public.office_workflow_nodes,
                 public.office_node_connections,
                 public.office_run_steps
  to authenticated;

comment on table public.office_workflow_nodes is 'Office Node Studio nodes: trigger_webhook / agent / http / action, bound to desks by code.';
comment on table public.office_node_connections is 'Directed connections (sourceNodeId -> targetNodeId) between office workflow nodes.';
comment on table public.office_run_steps is 'RunStepTrace: per-node execution trace with structured input/output and approval pauses.';
