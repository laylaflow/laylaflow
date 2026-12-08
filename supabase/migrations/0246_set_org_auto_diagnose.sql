-- 0246_set_org_auto_diagnose.sql
-- Sets exactly one organization setting (autoDiagnose) without touching the rest of organizations.settings, atomically
-- (a client that replaced the whole settings object could wipe other settings or race with another save).
-- Service role only. Rollback: drop function public.set_org_auto_diagnose(text, boolean);

create or replace function public.set_org_auto_diagnose(p_org_id text, p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_enabled is null then raise exception 'p_enabled is required'; end if;
  update organizations
  set settings = coalesce(case when jsonb_typeof(settings) = 'object' then settings else '{}'::jsonb end, '{}'::jsonb)
                 || jsonb_build_object('autoDiagnose', p_enabled),
      updated_at = now()
  where id = p_org_id;
  return found;
end;
$$;

revoke all on function public.set_org_auto_diagnose(text, boolean) from public, anon, authenticated;
grant execute on function public.set_org_auto_diagnose(text, boolean) to service_role;
