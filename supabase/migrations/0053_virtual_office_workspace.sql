-- Organization-scoped virtual office workspace.
-- Durable desk placement is versioned in Postgres; presence and cursor previews
-- are ephemeral Supabase Realtime messages and are never persisted.
create table if not exists public.virtual_offices (
  id uuid primary key default gen_random_uuid(),
  org_id text not null unique references public.organizations(id) on delete cascade,
  name text not null default 'Virtual Office',
  revision bigint not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.virtual_office_desks (
  id text primary key default ('desk-' || replace(gen_random_uuid()::text, '-', '')),
  office_id uuid not null references public.virtual_offices(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  member_id text not null references public.organization_members(id) on delete cascade,
  assigned_workflow_id text references public.workflows(id) on delete set null,
  position_x integer not null default 0 check (position_x between 0 and 11),
  position_y integer not null default 0 check (position_y between 0 and 99),
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (office_id, member_id),
  unique (office_id, position_x, position_y)
);

create index if not exists idx_virtual_offices_org on public.virtual_offices(org_id);
create index if not exists idx_virtual_office_desks_org on public.virtual_office_desks(org_id, office_id);
create index if not exists idx_virtual_office_desks_member on public.virtual_office_desks(member_id);

drop trigger if exists trg_virtual_offices_updated_at on public.virtual_offices;
create trigger trg_virtual_offices_updated_at
before update on public.virtual_offices
for each row execute function public.set_updated_at();

drop trigger if exists trg_virtual_office_desks_updated_at on public.virtual_office_desks;
create trigger trg_virtual_office_desks_updated_at
before update on public.virtual_office_desks
for each row execute function public.set_updated_at();

alter table public.virtual_offices enable row level security;
alter table public.virtual_office_desks enable row level security;
revoke all on public.virtual_offices, public.virtual_office_desks from public, anon, authenticated;
grant all on public.virtual_offices, public.virtual_office_desks to service_role;

create or replace function public.ensure_virtual_office_desks(p_org_id text)
returns integer
language plpgsql
security definer
set search_path = public
as $ensure$
declare
  v_office public.virtual_offices%rowtype;
  v_member record;
  v_x integer;
  v_y integer;
  v_placed boolean;
  v_created integer := 0;
begin
  select * into v_office
  from public.virtual_offices
  where org_id = p_org_id
  for update;
  if not found then raise exception 'Virtual office not found' using errcode = 'P0002'; end if;

  for v_member in
    select id from public.organization_members
    where org_id = p_org_id and status = 'active' and user_id is not null
    order by created_at, id
  loop
    if exists (
      select 1 from public.virtual_office_desks
      where office_id = v_office.id and member_id = v_member.id
    ) then
      continue;
    end if;

    v_placed := false;
    for v_y in 0..99 loop
      for v_x in 0..11 loop
        if not exists (
          select 1 from public.virtual_office_desks
          where office_id = v_office.id
            and position_x = v_x and position_y = v_y
        ) then
          insert into public.virtual_office_desks (
            office_id, org_id, member_id, position_x, position_y
          ) values (
            v_office.id, p_org_id, v_member.id, v_x, v_y
          );
          v_placed := true;
          v_created := v_created + 1;
          exit;
        end if;
      end loop;
      exit when v_placed;
    end loop;

    if not v_placed then raise exception 'Virtual office grid is full' using errcode = '54000'; end if;
  end loop;

  return v_created;
end;
$ensure$;

revoke all on function public.ensure_virtual_office_desks(text) from public, anon, authenticated;
grant execute on function public.ensure_virtual_office_desks(text) to service_role;

create or replace function public.update_virtual_office_desk(
  p_org_id text,
  p_desk_id text,
  p_expected_revision integer,
  p_position_x integer,
  p_position_y integer,
  p_assigned_workflow_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_office public.virtual_offices%rowtype;
  v_desk public.virtual_office_desks%rowtype;
begin
  if p_position_x < 0 or p_position_x > 11 or p_position_y < 0 or p_position_y > 99 then
    raise exception 'Desk position is outside the supported workspace grid' using errcode = '22023';
  end if;

  select * into v_office from public.virtual_offices where org_id = p_org_id for update;
  if not found then raise exception 'Virtual office not found' using errcode = 'P0002'; end if;

  select * into v_desk
  from public.virtual_office_desks
  where id = p_desk_id and office_id = v_office.id and org_id = p_org_id
  for update;
  if not found then raise exception 'Desk not found' using errcode = 'P0002'; end if;

  if v_desk.revision <> p_expected_revision then
    raise exception 'Desk was changed by another session; reload and retry' using errcode = '40001';
  end if;

  if p_assigned_workflow_id is not null and not exists (
    select 1 from public.workflows w
    join public.projects p on p.id = w.project_id
    where w.id = p_assigned_workflow_id and p.org_id = p_org_id
  ) then
    raise exception 'Assigned workflow does not belong to this organization' using errcode = '42501';
  end if;

  update public.virtual_office_desks
  set position_x = p_position_x, position_y = p_position_y,
      assigned_workflow_id = p_assigned_workflow_id, revision = revision + 1
  where id = p_desk_id returning * into v_desk;

  update public.virtual_offices set revision = revision + 1 where id = v_office.id;

  return jsonb_build_object(
    'id', v_desk.id, 'memberId', v_desk.member_id,
    'positionX', v_desk.position_x, 'positionY', v_desk.position_y,
    'revision', v_desk.revision, 'assignedWorkflowId', v_desk.assigned_workflow_id,
    'officeRevision', v_office.revision + 1
  );
end;
$$;

revoke all on function public.update_virtual_office_desk(text, text, integer, integer, integer, text) from public, anon, authenticated;
grant execute on function public.update_virtual_office_desk(text, text, integer, integer, integer, text) to service_role;

drop policy if exists "virtual office members can receive realtime" on realtime.messages;
create policy "virtual office members can receive realtime"
on realtime.messages for select to authenticated
using (
  extension in ('broadcast', 'presence')
  and exists (
    select 1 from public.organization_members m
    where m.user_id = auth.uid() and m.status = 'active'
      and realtime.topic() = 'virtual-office:' || m.org_id
  )
);

drop policy if exists "virtual office members can publish realtime" on realtime.messages;
create policy "virtual office members can publish realtime"
on realtime.messages for insert to authenticated
with check (
  extension in ('broadcast', 'presence')
  and exists (
    select 1 from public.organization_members m
    where m.user_id = auth.uid() and m.status = 'active'
      and realtime.topic() = 'virtual-office:' || m.org_id
  )
);

comment on table public.virtual_offices is 'One shared spatial office per organization; durable state only.';
comment on table public.virtual_office_desks is 'Organization-scoped member desks with optimistic revision checks.';
