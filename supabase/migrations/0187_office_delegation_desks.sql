-- Delegated sub-agents get their own desks near their parent agent's desk,
-- plus per-specialist model preference on office agent roles.

ALTER TABLE public.virtual_office_agent_desks
  ADD COLUMN IF NOT EXISTS parent_run_id text;

CREATE INDEX IF NOT EXISTS virtual_office_agent_desks_parent_idx
  ON public.virtual_office_agent_desks (org_id, parent_run_id)
  WHERE parent_run_id IS NOT NULL;

ALTER TABLE public.office_agent_roles
  ADD COLUMN IF NOT EXISTS preferred_model text CHECK (preferred_model IS NULL OR char_length(preferred_model) BETWEEN 1 AND 120),
  ADD COLUMN IF NOT EXISTS preferred_provider text CHECK (preferred_provider IS NULL OR preferred_provider IN ('openai', 'anthropic')),
  ADD COLUMN IF NOT EXISTS use_preferred_model boolean NOT NULL DEFAULT false;

-- The old 5-argument overload is dropped: the new version has a default for p_parent_run_id, so keeping both
-- would make every call without a parent ambiguous (PostgREST cannot choose between them).
DROP FUNCTION IF EXISTS public.provision_agent_desk(text,text,text,text,text);

-- Replace desk provisioning with a parent-aware version.
--   Without a parent: placed near the launching member's human desk (as before).
--   With a parent:    placed near the parent agent desk so a manager and their
--                     sub-agents sit together on the floor; falls back to the
--                     member desk when the parent desk is missing.
CREATE OR REPLACE FUNCTION public.provision_agent_desk(
  p_org_id text,
  p_agent_run_id text,
  p_member_id text,
  p_model text,
  p_provider text,
  p_parent_run_id text DEFAULT NULL
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_office public.virtual_offices%rowtype;
  v_anchor_x integer;
  v_anchor_y integer;
  v_x integer;
  v_y integer;
  v_placed boolean := false;
  v_adjacent_x integer[];
  v_adjacent_y integer[];
  v_id text;
  v_is_child boolean := p_parent_run_id is not null and p_parent_run_id <> '';
begin
  -- Lock the office row.
  select * into v_office from public.virtual_offices where org_id = p_org_id for update;
  if not found then raise exception 'Virtual office not found' using errcode = 'P0002'; end if;

  -- Check if this agent run already has a desk (idempotent).
  if exists (select 1 from public.virtual_office_agent_desks where office_id = v_office.id and agent_run_id = p_agent_run_id) then
    return jsonb_build_object('ok', true, 'already_provisioned', true);
  end if;

  -- Children anchor on their parent agent desk; roots anchor on the member's desk.
  if v_is_child then
    select position_x, position_y into v_anchor_x, v_anchor_y
    from public.virtual_office_agent_desks
    where office_id = v_office.id and agent_run_id = p_parent_run_id
    for update;
    if not found then
      -- Parent desk missing (e.g. provisioned before this migration): fall back to the member desk.
      select position_x, position_y into v_anchor_x, v_anchor_y
      from public.virtual_office_desks
      where office_id = v_office.id and member_id = p_member_id
      for update;
    end if;
  else
    select position_x, position_y into v_anchor_x, v_anchor_y
    from public.virtual_office_desks
    where office_id = v_office.id and member_id = p_member_id
    for update;
  end if;
  if not found then
    raise exception 'Member has no human desk in this office' using errcode = 'P0002';
  end if;

  -- Try adjacent cells first: right, below, left, above.
  v_adjacent_x := array[v_anchor_x + 1, v_anchor_x, v_anchor_x - 1, v_anchor_x];
  v_adjacent_y := array[v_anchor_y, v_anchor_y + 1, v_anchor_y, v_anchor_y - 1];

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
    position_x, position_y, status, parent_run_id
  ) values (
    v_id, v_office.id, p_org_id, p_agent_run_id, p_member_id, p_model, p_provider,
    v_x, v_y, 'active', case when v_is_child then p_parent_run_id else null end
  );

  return jsonb_build_object('ok', true, 'id', v_id, 'position_x', v_x, 'position_y', v_y);
end;
$$;

REVOKE ALL ON FUNCTION public.provision_agent_desk(text,text,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_agent_desk(text,text,text,text,text,text) TO service_role;
