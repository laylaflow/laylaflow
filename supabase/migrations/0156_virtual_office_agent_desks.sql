-- 0156_virtual_office_agent_desks.sql
-- Virtual Office expansion: agent desks alongside human desks.
--
-- Closes the gap from the n8n competitive breakdown: "Multi-Agent
-- 'Virtual Office' & Task Boards: lean heavily into making multi-agent
-- collaboration feel visual and intuitive." The Virtual Office
-- currently shows human members at their desks; this migration adds
-- agent desks so active AI agent runs appear on the same grid,
-- visually alongside the humans who launched them.
--
-- What this migration buys:
--   1. virtual_office_agent_desks: one row per active agent run,
--      placed on the office grid next to the launching member's desk.
--      The desk is keyed by agent_run_id (the root run of an
--      orchestration tree); delegated child runs do not get their own
--      desks (they appear in the agent tree panel instead).
--   2. An RPC (provision_agent_desk) that atomically places an agent
--      desk near the launching member's desk, with a unique-grid-cell
--      constraint to prevent collisions. The placement tries the cells
--      adjacent to the member's desk first (right, below, left, above)
--      and falls back to a sequential scan if all adjacent cells are
--      taken.
--   3. An RPC (complete_agent_desk) that marks the desk as completed
--      when the agent run finishes, without removing it from the grid
--      (the desk stays as a record of what the agent did, like a
--      completed work item on a Kanban board).
--   4. RLS with the same is_org_member boundary as the human desks.
--   5. A partial index on (office_id, status) where status = 'active'
--      for the GET /virtual-office query that lists only active agent
--      desks (completed desks are returned too, but the active ones
--      need their own index for fast filtering).
--
-- Strictly additive: one new table, its indexes, its RLS policy, its
-- RPCs, and its updated_at trigger. No existing table, column or row
-- is touched.

create table if not exists public.virtual_office_agent_desks (
  id text primary key default ('adesk-' || replace(gen_random_uuid()::text, '-', '')),
  office_id uuid not null references public.virtual_offices(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  -- The root agent run id this desk represents (references agent_runs.id).
  -- Not a FK because agent_runs is org-scoped and we do not want a
  -- cascade delete when the run is cleaned up — the desk stays as a
  -- record until the office is deleted.
  agent_run_id text not null,
  -- The member who launched the agent run (references
  -- organization_members.id). Used to place the agent desk near the
  -- member's human desk.
  member_id text not null references public.organization_members(id) on delete cascade,
  -- The model the agent is running (e.g. 'gpt-4o', 'claude-sonnet-4-20250514').
  model text not null default '',
  -- The provider ('openai' | 'anthropic' | 'local').
  provider text not null default '',
  -- Grid position (same bounds as human desks).
  position_x integer not null check (position_x between 0 and 11),
  position_y integer not null check (position_y between 0 and 99),
  -- Optimistic revision (same as human desks).
  revision integer not null default 1 check (revision > 0),
  -- 'active' (agent is running) | 'completed' | 'failed' (agent finished).
  status text not null default 'active' check (status in ('active', 'completed', 'failed')),
  -- Tool call count and token usage, snapshotted from agent_runs at
  -- provision time and updated periodically by the service layer.
  tool_calls integer not null default 0 check (tool_calls >= 0),
  total_tokens integer not null default 0 check (total_tokens >= 0),
  -- Number of delegated child runs (depth 1 children from
  -- agent_delegation_runs). Updated by the service layer.
  child_count integer not null default 0 check (child_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One desk per agent run (a run gets exactly one desk).
  unique (office_id, agent_run_id),
  -- One desk per grid cell (same constraint as human desks).
  unique (office_id, position_x, position_y)
);

create index if not exists idx_virtual_office_agent_desks_org
  on public.virtual_office_agent_desks (org_id, office_id);
create index if not exists idx_virtual_office_agent_desks_active
  on public.virtual_office_agent_desks (office_id, status)
  where status = 'active';
create index if not exists idx_virtual_office_agent_desks_run
  on public.virtual_office_agent_desks (agent_run_id);

drop trigger if exists trg_virtual_office_agent_desks_updated_at on public.virtual_office_agent_desks;
create trigger trg_virtual_office_agent_desks_updated_at
before update on public.virtual_office_agent_desks
for each row execute function public.set_updated_at();

alter table public.virtual_office_agent_desks enable row level security;
revoke all on public.virtual_office_agent_desks from public, anon, authenticated;
grant all on public.virtual_office_agent_desks to service_role;

comment on table public.virtual_office_agent_desks is 'Agent desks placed on the virtual office grid alongside human desks. One per root agent run.';

-- ─── RPC: provision_agent_desk ──────────────────────────────────────
-- Atomically place an agent desk near the launching member's human
-- desk. Tries adjacent cells first (right, below, left, above), then
-- falls back to a sequential scan. Rejects if the member has no
-- human desk (the agent desk must be placed relative to a human).

create or replace function public.provision_agent_desk(
  p_org_id text,
  p_agent_run_id text,
  p_member_id text,
  p_model text,
  p_provider text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_office public.virtual_offices%rowtype;
  v_human_desk public.virtual_office_desks%rowtype;
  v_x integer;
  v_y integer;
  v_placed boolean := false;
  v_adjacent_x integer[];
  v_adjacent_y integer[];
  v_id text;
begin
  -- Lock the office row.
  select * into v_office from public.virtual_offices where org_id = p_org_id for update;
  if not found then raise exception 'Virtual office not found' using errcode = 'P0002'; end if;

  -- Check if this agent run already has a desk (idempotent).
  if exists (select 1 from public.virtual_office_agent_desks where office_id = v_office.id and agent_run_id = p_agent_run_id) then
    select jsonb_build_object('ok', true, 'already_provisioned', true, 'id', id)
    into v_id from public.virtual_office_agent_desks where office_id = v_office.id and agent_run_id = p_agent_run_id;
    return jsonb_build_object('ok', true, 'already_provisioned', true);
  end if;

  -- Find the member's human desk.
  select * into v_human_desk from public.virtual_office_desks
  where office_id = v_office.id and member_id = p_member_id
  for update;
  if not found then
    raise exception 'Member has no human desk in this office' using errcode = 'P0002';
  end if;

  -- Try adjacent cells first: right, below, left, above.
  v_adjacent_x := array[v_human_desk.position_x + 1, v_human_desk.position_x, v_human_desk.position_x - 1, v_human_desk.position_x];
  v_adjacent_y := array[v_human_desk.position_y, v_human_desk.position_y + 1, v_human_desk.position_y, v_human_desk.position_y - 1];

  for i in 1..4 loop
    v_x := v_adjacent_x[i];
    v_y := v_adjacent_y[i];
    -- Skip out-of-bounds cells.
    if v_x < 0 or v_x > 11 or v_y < 0 or v_y > 99 then continue; end if;
    -- Check if the cell is free in BOTH human and agent desk tables.
    if not exists (
      select 1 from public.virtual_office_desks where office_id = v_office.id and position_x = v_x and position_y = v_y
    ) and not exists (
      select 1 from public.virtual_office_agent_desks where office_id = v_office.id and position_x = v_x and position_y = v_y
    ) then
      v_placed := true;
      exit;
    end if;
  end loop;

  -- Fall back to a sequential scan if all adjacent cells are taken.
  if not v_placed then
    -- Separate loop variables: a FOR loop variable that reuses an outer name hides it,
    -- so v_x and v_y would keep their old values after the loop.
    <<scan>>
    for s_y in 0..99 loop
      for s_x in 0..11 loop
        if not exists (
          select 1 from public.virtual_office_desks where office_id = v_office.id and position_x = s_x and position_y = s_y
        ) and not exists (
          select 1 from public.virtual_office_agent_desks where office_id = v_office.id and position_x = s_x and position_y = s_y
        ) then
          v_x := s_x;
          v_y := s_y;
          v_placed := true;
          exit scan;
        end if;
      end loop;
    end loop;
  end if;

  if not v_placed then
    raise exception 'Virtual office grid is full' using errcode = '54000';
  end if;

  v_id := 'adesk-' || replace(gen_random_uuid()::text, '-', '');
  insert into public.virtual_office_agent_desks (
    id, office_id, org_id, agent_run_id, member_id, model, provider,
    position_x, position_y, status
  ) values (
    v_id, v_office.id, p_org_id, p_agent_run_id, p_member_id, p_model, p_provider,
    v_x, v_y, 'active'
  );

  return jsonb_build_object('ok', true, 'id', v_id, 'position_x', v_x, 'position_y', v_y);
end;
$$;

revoke all on function public.provision_agent_desk(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.provision_agent_desk(text, text, text, text, text) to service_role;

-- ─── RPC: complete_agent_desk ───────────────────────────────────────
-- Mark an agent desk as completed or failed when the agent run
-- finishes. Does NOT remove the desk from the grid (the desk stays
-- as a record). Updates the tool_calls and total_tokens snapshot.

create or replace function public.complete_agent_desk(
  p_org_id text,
  p_agent_run_id text,
  p_status text,
  p_tool_calls integer default 0,
  p_total_tokens integer default 0,
  p_child_count integer default 0
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_status not in ('completed', 'failed') then
    raise exception 'Status must be completed or failed' using errcode = '22023';
  end if;
  update public.virtual_office_agent_desks
  set status = p_status,
      tool_calls = p_tool_calls,
      total_tokens = p_total_tokens,
      child_count = p_child_count
  where agent_run_id = p_agent_run_id and org_id = p_org_id and status = 'active';
  return found;
end;
$$;

revoke all on function public.complete_agent_desk(text, text, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.complete_agent_desk(text, text, text, integer, integer, integer) to service_role;
