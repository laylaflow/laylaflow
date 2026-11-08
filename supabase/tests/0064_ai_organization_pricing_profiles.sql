-- Run against disposable local Supabase/PostgreSQL after migrations.
begin;
do $$
declare
  v_org text := 'test-ai-pricing-profile-' || replace(gen_random_uuid()::text,'-','');
  v_row record;
  v_rejected boolean := false;
begin
  insert into public.organizations(id,name,slug) values(v_org,'Pricing profile test',v_org);
  insert into public.ai_pricing_profiles(
    org_id,profile_id,profile_version,provider,model,region,tier,rate_type,
    effective_from,effective_to,rates
  ) values
    (v_org,'enterprise','v1','gemini','gemini-2.5-flash',null,null,null,
     '2026-01-01T00:00:00Z','2026-07-01T00:00:00Z','{"inputUsdPerMillion":0.10,"outputUsdPerMillion":0.40}'::jsonb),
    (v_org,'enterprise','v2','gemini','gemini-2.5-flash',null,null,null,
     '2026-07-01T00:00:00Z','2027-01-01T00:00:00Z','{"inputUsdPerMillion":0.08,"outputUsdPerMillion":0.32}'::jsonb),
    (v_org,'openai-default','v1','openai','gpt-4o-mini',null,null,null,
     '2026-01-01T00:00:00Z','2027-01-01T00:00:00Z','{"inputUsdPerMillion":0.09,"outputUsdPerMillion":0.30}'::jsonb),
    (v_org,'enterprise-us-east','v1','openai','gpt-4o-mini','us-east-1','batch','negotiated',
     '2026-01-01T00:00:00Z','2027-01-01T00:00:00Z','{"inputUsdPerMillion":0.05,"outputUsdPerMillion":0.20}'::jsonb);

  select * into v_row from public.get_ai_pricing_profile(v_org,'gemini','gemini-2.5-flash',null,null,null,'2026-06-01T00:00:00Z');
  if v_row.profile_id <> 'enterprise' or v_row.profile_version <> 'v1' or v_row.rates->>'inputUsdPerMillion' <> '0.10' then
    raise exception 'historical organization pricing version was not selected: %',row_to_json(v_row);
  end if;
  select * into v_row from public.get_ai_pricing_profile(v_org,'gemini','gemini-2.5-flash',null,null,null,'2026-10-01T00:00:00Z');
  if v_row.profile_id <> 'enterprise' or v_row.profile_version <> 'v2' or v_row.rates->>'inputUsdPerMillion' <> '0.08' then
    raise exception 'latest effective organization pricing version was not selected: %',row_to_json(v_row);
  end if;

  select * into v_row from public.get_ai_pricing_profile(v_org,'openai','gpt-4o-mini',null,null,null,'2026-10-01T00:00:00Z');
  if v_row.scope_required is distinct from true then raise exception 'missing region/tier metadata must require an exact scoped pricing profile'; end if;

  select * into v_row from public.get_ai_pricing_profile(v_org,'openai','gpt-4o-mini','us-east-1','batch','negotiated','2026-10-01T00:00:00Z');
  if v_row.profile_id <> 'enterprise-us-east' or v_row.rates->>'inputUsdPerMillion' <> '0.05' then
    raise exception 'regional/tier negotiated rate was not selected: %',row_to_json(v_row);
  end if;

  select count(*) into v_row from public.get_ai_pricing_profile(v_org,'openai','gpt-4o-mini','eu-west-1','batch','negotiated','2026-10-01T00:00:00Z');
  if v_row.count <> 0 then raise exception 'pricing lookup must not wildcard-match an unconfigured region'; end if;

  begin
    insert into public.ai_pricing_profiles(
      org_id,profile_id,profile_version,provider,model,region,tier,rate_type,effective_from,effective_to,rates
    ) values(v_org,'duplicate-start','v1','openai','gpt-4o-mini','us-east-1','batch','negotiated','2026-01-01T00:00:00Z','2026-08-01T00:00:00Z','{"inputUsdPerMillion":0.01}'::jsonb);
  exception when others then
    if sqlerrm not like '%distinct effective start times%' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'duplicate effective start time was accepted'; end if;

  -- A different start time is not enough: overlapping intervals for the same
  -- exact provider/model/region/tier/rate-type scope must also be rejected.
  v_rejected := false;
  begin
    insert into public.ai_pricing_profiles(
      org_id,profile_id,profile_version,provider,model,region,tier,rate_type,
      effective_from,effective_to,rates
    ) values(v_org,'overlap','v1','openai','gpt-4o-mini','us-east-1','batch','negotiated',
      '2026-06-01T00:00:00Z','2026-09-01T00:00:00Z','{"inputUsdPerMillion":0.04,"outputUsdPerMillion":0.18}'::jsonb);
  exception when others then
    if sqlerrm not like '%effective periods overlap%' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'overlapping pricing period was accepted'; end if;

  v_rejected := false;
  begin
    insert into public.ai_pricing_profiles(
      org_id,profile_id,profile_version,provider,model,effective_from,rates
    ) values(v_org,'invalid-rate','v1','openai','gpt-4o-mini','2026-02-01T00:00:00Z','{"inputUsdPerMillion":-0.01}'::jsonb);
  exception when others then
    if sqlerrm not like '%bounded non-negative%' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'negative pricing rate was accepted'; end if;

  v_rejected := false;
  begin
    update public.ai_pricing_profiles set rates='{"inputUsdPerMillion":0.01}'::jsonb
    where org_id=v_org and profile_id='enterprise' and profile_version='v1';
  exception when others then
    if sqlerrm not like '%immutable%' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'pricing profile mutation was accepted'; end if;
end $$;
rollback;
