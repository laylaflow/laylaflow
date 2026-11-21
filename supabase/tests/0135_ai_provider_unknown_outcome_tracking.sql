-- Unknown provider outcomes remain explicitly marked on reserved rows and
-- cannot be represented without a timestamp.
DO $$
DECLARE
  v_org text := 'provider-unknown-' || replace(gen_random_uuid()::text, '-', '');
  v_run text := 'unknown-' || replace(gen_random_uuid()::text, '-', '');
  rejected boolean := false;
BEGIN
  insert into public.organizations(id,name,slug) values(v_org,'Provider outcome test',v_org);
  insert into public.ai_budget_reservations(run_id,org_id,reserved_tokens,status)
    values(v_run,v_org,100,'reserved');

  update public.ai_budget_reservations
    set provider_outcome='unknown', provider_outcome_unknown_at=now()
    where org_id=v_org and run_id=v_run and status='reserved';
  if not exists (
    select 1 from public.ai_budget_reservations
    where org_id=v_org and run_id=v_run and status='reserved'
      and provider_outcome='unknown' and provider_outcome_unknown_at is not null
  ) then raise exception 'unknown provider outcome was not retained'; end if;

  rejected := false;
  begin
    update public.ai_budget_reservations
      set provider_outcome='known', provider_outcome_unknown_at=now()
      where org_id=v_org and run_id=v_run;
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'known provider outcome must not retain unknown timestamp'; end if;

  if has_table_privilege('authenticated','public.ai_budget_reservations','SELECT')
     or has_table_privilege('anon','public.ai_budget_reservations','SELECT') then
    raise exception 'browser roles must not read provider billing reservations';
  end if;
  delete from public.ai_budget_reservations where org_id=v_org;
  delete from public.organizations where id=v_org;
END $$;
