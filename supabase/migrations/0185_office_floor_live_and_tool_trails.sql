-- 0185_office_floor_live_and_tool_trails.sql
-- Virtual Office — live floor updates and per-desk tool-call trails.
--
-- 1. tool_calls on virtual_office_desk_events: a structured, persisted trail
--    of what a desk actually did during a run stage (parse, classify,
--    enrich, compose, dispatch…). Office Activity renders these as
--    expandable rows; the data is real state, not a UI placeholder.
-- 2. Realtime: the office tables join the supabase_realtime publication so
--    the floor refreshes within a moment of any desk status flip, run
--    transition, approval decision or archive pulse. The client subscribes
--    with postgres_changes and debounces a silent snapshot refresh; the
--    12s poll stays as the fallback for environments without realtime.
--    Realtime evaluates RLS as the subscribing role, so authenticated needs
--    SELECT grants for the is_org_member policies to pass. Writes stay
--    service-role only — the app never writes with the user's token.

alter table public.virtual_office_desk_events
  add column if not exists tool_calls jsonb not null default '[]'::jsonb;

comment on column public.virtual_office_desk_events.tool_calls is
  'Structured tool-call trail for this event: [{ tool, summary, status }] (max 20 entries).';

-- ── Realtime publication (idempotent) ────────────────────
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;

do $$ begin
  alter publication supabase_realtime add table public.virtual_office_departments;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.virtual_office_rooms;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.virtual_office_desks;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.virtual_office_agents;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.virtual_office_runs;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.virtual_office_desk_events;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.virtual_office_knowledge_stations;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.virtual_office_state;
exception when duplicate_object then null; end $$;

-- ── Read grants for realtime RLS checks ──────────────────
-- Realtime impersonates the subscriber (role authenticated) to evaluate the
-- is_org_member policies, which requires table-level SELECT. RLS still
-- scopes every row to the subscriber's own organization; no write grants.
grant select on public.virtual_office_departments,
                 public.virtual_office_rooms,
                 public.virtual_office_desks,
                 public.virtual_office_agents,
                 public.virtual_office_runs,
                 public.virtual_office_desk_events,
                 public.virtual_office_knowledge_stations,
                 public.virtual_office_state
  to authenticated;
