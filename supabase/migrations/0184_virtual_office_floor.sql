-- 0184_virtual_office_floor.sql
-- Virtual Office — a flat 2D Architectural Blueprint floor plan with
-- pre-built, persistent workstations ("desks"), AI Employees seated at
-- those desks, and an executive human-in-the-loop approval desk.
--
-- What this migration buys:
--   1. virtual_office_departments: departments shown by the floor's
--      department filter (seeded with the four default departments and
--      extensible from "Manage departments").
--   2. virtual_office_rooms: the five architectural rooms (Reception &
--      Intake, Operations & Research Bullpen, Comms & Execution Office,
--      Executive & Approval Office, Shared Archive & Memory Wing) with
--      blueprint bounds and doorway metadata. Rooms are seeded on first
--      load and never disappear — the floor is furnished from the start.
--   3. virtual_office_desks: pre-built physical desks (DESK-01 …) with a
--      role title, department, room, blueprint position, autonomy tier,
--      optional seated AI employee / human, and a live status. Desks are
--      seeded before any agent exists; unassigning returns the desk to
--      OPEN_SEAT without removing it from the floor.
--   4. virtual_office_agents: AI Employees hired into the office. Each
--      has a name, role, model, system prompt and tool list, and at most
--      one seated desk.
--   5. virtual_office_runs + virtual_office_desk_events: the run
--      lifecycle across desks (triage → research → draft → dispatch with
--      an approval pause at the executive desk) and the per-desk activity
--      trail that feeds Office Activity.
--   6. virtual_office_state: per-office controls (pause all runs, max
--      runs per workflow per 24h).
--   7. RLS with is_org_member; the app reads/writes through the
--      service-role key only.
--
-- Strictly additive: six new tables, their indexes, RLS, and triggers.

create table if not exists public.virtual_office_departments (
  id text primary key default ('vdep-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  -- Stable key for the seeded defaults ('reception', 'operations',
  -- 'comms', 'executive'); custom departments use 'custom-<slug>'.
  key text not null,
  name text not null check (length(btrim(name)) between 1 and 120),
  color text not null default '#64748b' check (color ~ '^#[0-9a-fA-F]{6}$'),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, key)
);

create table if not exists public.virtual_office_rooms (
  id text primary key default ('vroom-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  -- Stable key for the seeded defaults: 'reception', 'bullpen',
  -- 'comms', 'executive', 'archive'.
  key text not null,
  name text not null check (length(btrim(name)) between 1 and 160),
  department_id text not null references public.virtual_office_departments(id) on delete restrict,
  -- Blueprint bounds (top-down 2D coordinates on the office canvas).
  pos_x integer not null default 0 check (pos_x >= 0),
  pos_y integer not null default 0 check (pos_y >= 0),
  width integer not null default 200 check (width between 60 and 4000),
  height integer not null default 140 check (height between 60 and 4000),
  -- Doorways as a list of { side: 'top'|'bottom'|'left'|'right', offset: number }
  -- describing where the room opens into the central hallway.
  doorways jsonb not null default '[]'::jsonb,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, key)
);

create table if not exists public.virtual_office_desks (
  id text primary key default ('vdesk-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  -- Human-readable desk code, e.g. DESK-01. Unique per office.
  desk_code text not null check (desk_code ~ '^DESK-[0-9]{2,4}$'),
  -- Desk role slot, e.g. 'Front Desk Triage', 'Lead & Ops Researcher',
  -- 'Content & Draft Specialist', 'Execution & Dispatch',
  -- 'Executive / Owner Desk'.
  role_title text not null check (length(btrim(role_title)) between 1 and 160),
  department_id text not null references public.virtual_office_departments(id) on delete restrict,
  room_id text not null references public.virtual_office_rooms(id) on delete restrict,
  -- Blueprint position of the desk tile (top-left corner on the canvas).
  pos_x integer not null default 0 check (pos_x >= 0),
  pos_y integer not null default 0 check (pos_y >= 0),
  -- How much oversight this desk needs: 'AUTO' runs unattended,
  -- 'SUPERVISED' must pause for executive sign-off, 'EXECUTIVE' is the
  -- human authority desk itself.
  autonomy_tier text not null default 'AUTO' check (autonomy_tier in ('AUTO', 'SUPERVISED', 'EXECUTIVE')),
  -- The seated AI employee, or null for an open seat. The foreign key is
  -- added after both tables exist (desks and agents reference each other).
  assigned_agent_id text,
  -- The seated human (the executive desk is pre-seated with the owner).
  assigned_human_id uuid references auth.users(id) on delete set null,
  status text not null default 'OPEN_SEAT' check (status in ('OPEN_SEAT', 'IDLE', 'WORKING', 'WAITING_APPROVAL', 'ERROR')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, desk_code)
);

create table if not exists public.virtual_office_agents (
  id text primary key default ('vag-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  role text not null check (length(btrim(role)) between 1 and 160),
  department_id text references public.virtual_office_departments(id) on delete set null,
  model text not null default 'glm-4.6' check (length(btrim(model)) between 1 and 120),
  system_prompt text not null default '' check (length(system_prompt) <= 20000),
  -- Free-form tool configuration for the desk: [{ name, description }].
  tools_json jsonb not null default '[]'::jsonb,
  -- At most one desk per AI employee; at most one agent per desk is
  -- enforced by the unique indexes below. Foreign keys are added after
  -- both tables exist (desks and agents reference each other).
  assigned_desk_id text,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'OFFBOARDED')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name)
);

alter table public.virtual_office_desks
  add constraint fk_virtual_office_desks_agent
  foreign key (assigned_agent_id) references public.virtual_office_agents(id) on delete set null;
alter table public.virtual_office_agents
  add constraint fk_virtual_office_agents_desk
  foreign key (assigned_desk_id) references public.virtual_office_desks(id) on delete set null;

-- An AI employee can hold at most one desk and a desk can seat at most one AI employee.
create unique index if not exists uq_virtual_office_desks_agent
  on public.virtual_office_desks (assigned_agent_id)
  where assigned_agent_id is not null;
create unique index if not exists uq_virtual_office_agents_desk
  on public.virtual_office_agents (assigned_desk_id)
  where assigned_desk_id is not null;

create table if not exists public.virtual_office_runs (
  id text primary key default ('vrun-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  -- The workflow that fired, when the run came from a real trigger.
  workflow_id uuid references public.workflows(id) on delete set null,
  workflow_name text not null default '' check (length(workflow_name) <= 300),
  -- 'webhook' | 'schedule' | 'event' | 'manual_test'
  trigger_kind text not null default 'manual_test' check (trigger_kind in ('webhook', 'schedule', 'event', 'manual_test')),
  -- Short subject, e.g. the inbound email's subject for a webhook intake.
  subject text not null default 'Intake request' check (length(btrim(subject)) between 1 and 500),
  -- 'running' → 'waiting_approval' → 'completed' | 'rejected' | 'failed'
  status text not null default 'running' check (status in ('running', 'waiting_approval', 'completed', 'rejected', 'failed')),
  -- Current pipeline stage: 'triage' | 'research' | 'draft' | 'dispatch' | 'approval' | 'done'.
  current_stage text not null default 'triage',
  -- Summary the executive approves or rejects (draft stage output).
  draft_summary text not null default '' check (length(draft_summary) <= 8000),
  error text not null default '' check (length(error) <= 2000),
  started_by uuid references auth.users(id) on delete set null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.virtual_office_desk_events (
  id text primary key default ('vevt-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  run_id text references public.virtual_office_runs(id) on delete cascade,
  desk_id text references public.virtual_office_desks(id) on delete set null,
  desk_code text not null default '' check (length(desk_code) <= 12),
  -- 'run_started' | 'stage_started' | 'stage_completed' | 'approval_requested'
  -- | 'approval_decided' | 'run_completed' | 'run_failed' | 'run_rejected'
  -- | 'agent_seated' | 'agent_unseated' | 'desk_moved' | 'desk_added'
  -- | 'knowledge_queried' | 'guardrail'
  event text not null check (length(event) between 1 and 60),
  message text not null default '' check (length(message) <= 2000),
  payload jsonb not null default '{}'::jsonb,
  actor text not null default 'system' check (length(actor) <= 160),
  created_at timestamptz not null default now()
);

create table if not exists public.virtual_office_knowledge_stations (
  id text primary key default ('vsta-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  -- Stable key for the seeded stations: 'sop', 'pricing', 'brand_voice'.
  key text not null,
  name text not null check (length(btrim(name)) between 1 and 160),
  pos_x integer not null default 0 check (pos_x >= 0),
  pos_y integer not null default 0 check (pos_y >= 0),
  -- Most recent query by a seated agent — drives the pulse on the floor.
  last_queried_at timestamptz,
  query_count integer not null default 0 check (query_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, key)
);

create table if not exists public.virtual_office_state (
  org_id text primary key references public.organizations(id) on delete cascade,
  paused boolean not null default false,
  max_runs_per_workflow integer not null default 50 check (max_runs_per_workflow between 1 and 10000),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create index if not exists idx_virtual_office_departments_org on public.virtual_office_departments (org_id, position);
create index if not exists idx_virtual_office_rooms_org on public.virtual_office_rooms (org_id, position);
create index if not exists idx_virtual_office_desks_org on public.virtual_office_desks (org_id, desk_code);
create index if not exists idx_virtual_office_desks_room on public.virtual_office_desks (room_id);
create index if not exists idx_virtual_office_agents_org on public.virtual_office_agents (org_id, status);
create index if not exists idx_virtual_office_runs_org on public.virtual_office_runs (org_id, created_at);
create index if not exists idx_virtual_office_runs_status on public.virtual_office_runs (org_id, status);
create index if not exists idx_virtual_office_runs_workflow on public.virtual_office_runs (workflow_id, started_at);
create index if not exists idx_virtual_office_desk_events_org on public.virtual_office_desk_events (org_id, created_at);
create index if not exists idx_virtual_office_desk_events_run on public.virtual_office_desk_events (run_id);
create index if not exists idx_virtual_office_knowledge_stations_org on public.virtual_office_knowledge_stations (org_id, key);

drop trigger if exists trg_virtual_office_departments_updated_at on public.virtual_office_departments;
create trigger trg_virtual_office_departments_updated_at
  before update on public.virtual_office_departments
  for each row execute function public.set_updated_at();

drop trigger if exists trg_virtual_office_rooms_updated_at on public.virtual_office_rooms;
create trigger trg_virtual_office_rooms_updated_at
  before update on public.virtual_office_rooms
  for each row execute function public.set_updated_at();

drop trigger if exists trg_virtual_office_desks_updated_at on public.virtual_office_desks;
create trigger trg_virtual_office_desks_updated_at
  before update on public.virtual_office_desks
  for each row execute function public.set_updated_at();

drop trigger if exists trg_virtual_office_agents_updated_at on public.virtual_office_agents;
create trigger trg_virtual_office_agents_updated_at
  before update on public.virtual_office_agents
  for each row execute function public.set_updated_at();

drop trigger if exists trg_virtual_office_runs_updated_at on public.virtual_office_runs;
create trigger trg_virtual_office_runs_updated_at
  before update on public.virtual_office_runs
  for each row execute function public.set_updated_at();

-- virtual_office_desk_events is append-only (no updated_at column, no trigger).

drop trigger if exists trg_virtual_office_knowledge_stations_updated_at on public.virtual_office_knowledge_stations;
create trigger trg_virtual_office_knowledge_stations_updated_at
  before update on public.virtual_office_knowledge_stations
  for each row execute function public.set_updated_at();

drop trigger if exists trg_virtual_office_state_updated_at on public.virtual_office_state;
create trigger trg_virtual_office_state_updated_at
  before update on public.virtual_office_state
  for each row execute function public.set_updated_at();

alter table public.virtual_office_departments enable row level security;
alter table public.virtual_office_rooms enable row level security;
alter table public.virtual_office_desks enable row level security;
alter table public.virtual_office_agents enable row level security;
alter table public.virtual_office_runs enable row level security;
alter table public.virtual_office_desk_events enable row level security;
alter table public.virtual_office_knowledge_stations enable row level security;
alter table public.virtual_office_state enable row level security;

create policy virtual_office_departments_member on public.virtual_office_departments
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));
create policy virtual_office_rooms_member on public.virtual_office_rooms
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));
create policy virtual_office_desks_member on public.virtual_office_desks
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));
create policy virtual_office_agents_member on public.virtual_office_agents
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));
create policy virtual_office_runs_member on public.virtual_office_runs
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));
create policy virtual_office_desk_events_member on public.virtual_office_desk_events
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));
create policy virtual_office_knowledge_stations_member on public.virtual_office_knowledge_stations
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));
create policy virtual_office_state_member on public.virtual_office_state
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));

revoke all on public.virtual_office_departments from public, anon, authenticated;
revoke all on public.virtual_office_rooms from public, anon, authenticated;
revoke all on public.virtual_office_desks from public, anon, authenticated;
revoke all on public.virtual_office_agents from public, anon, authenticated;
revoke all on public.virtual_office_runs from public, anon, authenticated;
revoke all on public.virtual_office_desk_events from public, anon, authenticated;
revoke all on public.virtual_office_knowledge_stations from public, anon, authenticated;
revoke all on public.virtual_office_state from public, anon, authenticated;
grant all on public.virtual_office_departments to service_role;
grant all on public.virtual_office_rooms to service_role;
grant all on public.virtual_office_desks to service_role;
grant all on public.virtual_office_agents to service_role;
grant all on public.virtual_office_runs to service_role;
grant all on public.virtual_office_desk_events to service_role;
grant all on public.virtual_office_knowledge_stations to service_role;
grant all on public.virtual_office_state to service_role;

comment on table public.virtual_office_departments is 'Departments for the virtual office floor plan (default four plus custom additions).';
comment on table public.virtual_office_rooms is 'Architectural rooms of the 2D blueprint floor with bounds and doorways into the central hallway.';
comment on table public.virtual_office_desks is 'Pre-built persistent desks with role slots, autonomy tiers and seated agent/human. Unassigning keeps the desk.';
comment on table public.virtual_office_agents is 'AI Employees hired into the office; at most one seated desk each.';
comment on table public.virtual_office_runs is 'Office run lifecycle across desks, including the approval pause at the executive desk.';
comment on table public.virtual_office_desk_events is 'Per-desk activity trail feeding Office Activity and the floor animation.';
comment on table public.virtual_office_state is 'Per-office controls: pause all runs and the max runs per workflow per 24h.';
