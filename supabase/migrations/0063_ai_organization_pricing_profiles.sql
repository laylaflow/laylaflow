-- Organization-scoped, effective-dated pricing profiles.
-- Rates are USD per million tokens; records are append-only and service-role only.
create table if not exists public.ai_pricing_profiles (
  id bigint generated always as identity primary key,
  org_id text not null references public.organizations(id) on delete cascade,
  profile_id text not null check (profile_id ~ '^[A-Za-z0-9._:-]{1,100}$'),
  profile_version text not null check (profile_version ~ '^[A-Za-z0-9._:-]{1,100}$'),
  provider text not null check (provider in ('openai','anthropic','gemini')),
  model text not null check (length(model) between 1 and 120),
  region text,
  tier text,
  rate_type text,
  effective_from timestamptz not null,
  effective_to timestamptz,
  rates jsonb not null check (jsonb_typeof(rates)='object' and rates <> '{}'::jsonb),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint ai_pricing_profiles_valid_period check (effective_to is null or effective_to > effective_from),
  constraint ai_pricing_profiles_version_unique unique (org_id,profile_id,profile_version),
  constraint ai_pricing_profiles_scope_lengths check (
    (region is null or length(region) between 1 and 80) and
    (tier is null or length(tier) between 1 and 80) and
    (rate_type is null or length(rate_type) between 1 and 80)
  ),
  constraint ai_pricing_profiles_rate_keys check (
    rates - array[
      'inputUsdPerMillion','outputUsdPerMillion','cachedInputUsdPerMillion',
      'cacheWrite5mInputUsdPerMillion','cacheWrite1hInputUsdPerMillion',
      'cacheWrite30mInputUsdPerMillion','cacheWrite12hInputUsdPerMillion',
      'longContextThreshold','longContextInputUsdPerMillion','longContextOutputUsdPerMillion',
      'longContextCachedInputUsdPerMillion','longContextCacheWrite5mInputUsdPerMillion',
      'longContextCacheWrite1hInputUsdPerMillion','longContextCacheWrite30mInputUsdPerMillion',
      'longContextCacheWrite12hInputUsdPerMillion'
    ]::text[] = '{}'::jsonb
  )
);

create index if not exists ai_pricing_profiles_lookup_idx
  on public.ai_pricing_profiles(org_id,provider,model,effective_from desc);

create or replace function public.validate_ai_pricing_profile_insert()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
as $$
declare
  v_key text;
  v_value jsonb;
  v_lock_key bigint;
begin
  for v_key,v_value in select key,value from jsonb_each(new.rates) loop
    if jsonb_typeof(v_value) <> 'number' or (v_value #>> '{}')::numeric < 0 or (v_value #>> '{}')::numeric > 1000000000 then
      raise exception 'pricing profile rates must be bounded non-negative JSON numbers';
    end if;
    if v_key='longContextThreshold' and (v_value #>> '{}')::numeric <> trunc((v_value #>> '{}')::numeric) then
      raise exception 'longContextThreshold must be an integer';
    end if;
  end loop;
  v_lock_key := hashtextextended(
    new.org_id || '|' || new.provider || '|' || new.model || '|' ||
    coalesce(new.region,'<null>') || '|' || coalesce(new.tier,'<null>') || '|' || coalesce(new.rate_type,'<null>'),0
  );
  perform pg_advisory_xact_lock(v_lock_key);
  if exists (
    select 1 from public.ai_pricing_profiles p
    where p.org_id=new.org_id and p.provider=new.provider and p.model=new.model
      and p.region is not distinct from new.region
      and p.tier is not distinct from new.tier
      and p.rate_type is not distinct from new.rate_type
      and p.effective_from=new.effective_from
  ) then
    raise exception 'pricing profile versions for the same scope must have distinct effective start times';
  end if;
  -- Effective intervals are half-open [from, to). Adjacent versions may meet
  -- at a boundary, but no two versions for one exact billing scope may overlap.
  if exists (
    select 1 from public.ai_pricing_profiles p
    where p.org_id=new.org_id and p.provider=new.provider and p.model=new.model
      and p.region is not distinct from new.region
      and p.tier is not distinct from new.tier
      and p.rate_type is not distinct from new.rate_type
      and (new.effective_to is null or p.effective_from < new.effective_to)
      and (p.effective_to is null or new.effective_from < p.effective_to)
  ) then
    raise exception 'effective periods overlap for the same exact pricing scope';
  end if;
  return new;
end;
$$;

create trigger ai_pricing_profiles_validate_insert
before insert on public.ai_pricing_profiles
for each row execute function public.validate_ai_pricing_profile_insert();

create or replace function public.reject_ai_pricing_profile_mutation()
returns trigger language plpgsql set search_path=pg_catalog
as $$ begin
  if tg_op='DELETE' and pg_trigger_depth()>1 then return old; end if;
  raise exception 'pricing profiles are immutable; insert a new version';
end $$;

create trigger ai_pricing_profiles_immutable
before update or delete on public.ai_pricing_profiles
for each row execute function public.reject_ai_pricing_profile_mutation();

alter table public.ai_pricing_profiles enable row level security;
revoke all on public.ai_pricing_profiles from public,anon,authenticated;
grant select,insert on public.ai_pricing_profiles to service_role;
grant usage,select on sequence public.ai_pricing_profiles_id_seq to service_role;

revoke all on function public.validate_ai_pricing_profile_insert() from public,anon,authenticated;
revoke all on function public.reject_ai_pricing_profile_mutation() from public,anon,authenticated;

drop function if exists public.get_ai_pricing_profile(text,text,text,text,text,text,timestamptz);
create function public.get_ai_pricing_profile(
  p_org_id text,p_provider text,p_model text,p_region text default null,
  p_tier text default null,p_rate_type text default null,p_at timestamptz default now()
) returns table(profile_id text,profile_version text,rates jsonb,scope_required boolean)
language plpgsql security definer set search_path=pg_catalog,public
as $$
declare v_count integer;
begin
  -- If an organization has active regional/tier/rate-type profiles but the
  -- provider response did not report those dimensions, do not silently choose
  -- a null-scope/default rate for an unknown billing context.
  if exists (
    select 1 from public.ai_pricing_profiles q
    where q.org_id=p_org_id and q.provider=p_provider and q.model=p_model
      and q.effective_from<=p_at and (q.effective_to is null or p_at<q.effective_to)
      and ((q.region is not null and p_region is null)
        or (q.tier is not null and p_tier is null)
        or (q.rate_type is not null and p_rate_type is null))
  ) then
    return query select null::text,null::text,null::jsonb,true;
    return;
  end if;

  select count(*) into v_count from public.ai_pricing_profiles p
  where p.org_id=p_org_id and p.provider=p_provider and p.model=p_model
    and p.region is not distinct from p_region
    and p.tier is not distinct from p_tier
    and p.rate_type is not distinct from p_rate_type
    and p.effective_from = (
      select max(q.effective_from) from public.ai_pricing_profiles q
      where q.org_id=p_org_id and q.provider=p_provider and q.model=p_model
        and q.region is not distinct from p_region
        and q.tier is not distinct from p_tier
        and q.rate_type is not distinct from p_rate_type
        and q.effective_from<=p_at and (q.effective_to is null or p_at<q.effective_to)
    );
  if v_count>1 then raise exception 'multiple pricing profile versions share the latest effective start; refusing ambiguous pricing'; end if;
  return query select p.profile_id,p.profile_version,p.rates,false
    from public.ai_pricing_profiles p
    where p.org_id=p_org_id and p.provider=p_provider and p.model=p_model
      and p.region is not distinct from p_region
      and p.tier is not distinct from p_tier
      and p.rate_type is not distinct from p_rate_type
      and p.effective_from<=p_at and (p.effective_to is null or p_at<p.effective_to)
    order by p.effective_from desc limit 1;
end;
$$;
revoke all on function public.get_ai_pricing_profile(text,text,text,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.get_ai_pricing_profile(text,text,text,text,text,text,timestamptz) to service_role;
