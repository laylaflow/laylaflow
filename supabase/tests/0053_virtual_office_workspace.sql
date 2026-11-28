-- Structural/security assertions for the Virtual Office migration.
do $$
declare
  office_rls boolean;
  desk_rls boolean;
begin
  if to_regclass('public.virtual_offices') is null then
    raise exception 'virtual_offices table was not created';
  end if;
  if to_regclass('public.virtual_office_desks') is null then
    raise exception 'virtual_office_desks table was not created';
  end if;
  select relrowsecurity into office_rls from pg_class where oid = 'public.virtual_offices'::regclass;
  select relrowsecurity into desk_rls from pg_class where oid = 'public.virtual_office_desks'::regclass;
  if not office_rls or not desk_rls then
    raise exception 'Virtual Office tables must have RLS enabled';
  end if;
  if has_table_privilege('authenticated', 'public.virtual_offices', 'SELECT')
     or has_table_privilege('authenticated', 'public.virtual_office_desks', 'SELECT') then
    raise exception 'Authenticated clients must not bypass the organization-scoped API for table reads';
  end if;
  if not has_table_privilege('service_role', 'public.virtual_offices', 'SELECT')
     or not has_table_privilege('service_role', 'public.virtual_office_desks', 'SELECT') then
    raise exception 'Service role must retain server-side table access';
  end if;
  if to_regprocedure('public.ensure_virtual_office_desks(text)') is null
     or to_regprocedure('public.update_virtual_office_desk(text,text,integer,integer,integer,text)') is null then
    raise exception 'Virtual Office transactional functions are missing';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.virtual_office_desks'::regclass
      and contype = 'u'
      and pg_get_constraintdef(oid) ilike '%office_id, position_x, position_y%'
  ) then
    raise exception 'Desk positions must be unique within an office';
  end if;

  if lower(pg_get_functiondef('public.update_virtual_office_desk(text,text,integer,integer,integer,text)'::regprocedure))
       ~ 'from public[.]virtual_offices[^;]*for update' then
    raise exception 'Independent desk updates must not serialize on the office row';
  end if;
  if has_function_privilege('authenticated', 'public.ensure_virtual_office_desks(text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.update_virtual_office_desk(text,text,integer,integer,integer,text)', 'EXECUTE') then
    raise exception 'Authenticated clients must not call privileged Virtual Office functions directly';
  end if;
  if not has_function_privilege('service_role', 'public.ensure_virtual_office_desks(text)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.update_virtual_office_desk(text,text,integer,integer,integer,text)', 'EXECUTE') then
    raise exception 'Service role must be able to call Virtual Office functions';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'realtime' and tablename = 'messages'
      and policyname = 'virtual office members can receive realtime'
  ) or not exists (
    select 1 from pg_policies
    where schemaname = 'realtime' and tablename = 'messages'
      and policyname = 'virtual office members can publish realtime'
  ) then
    raise exception 'Organization-scoped private Realtime policies are missing';
  end if;
end;
$$;

select 'virtual office migration security assertions passed' as result;
