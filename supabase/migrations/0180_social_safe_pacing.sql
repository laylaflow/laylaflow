-- Safe Pacing: atomic per-account daily social publish reservations.
create table if not exists public.social_post_daily_usage (
  project_id text not null references public.projects(id) on delete cascade,
  platform varchar(32) not null,
  account_id varchar(128) not null,
  usage_date date not null,
  usage_count integer not null default 0 check (usage_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (project_id, platform, account_id, usage_date)
);

create table if not exists public.social_post_daily_claims (
  project_id text not null references public.projects(id) on delete cascade,
  platform varchar(32) not null,
  account_id varchar(128) not null,
  usage_date date not null,
  execution_id text not null references public.executions(id) on delete cascade,
  node_id varchar(128) not null,
  created_at timestamptz not null default now(),
  primary key (project_id, platform, account_id, usage_date, execution_id, node_id)
);

create index if not exists social_post_daily_usage_updated_idx
  on public.social_post_daily_usage (updated_at);
create index if not exists social_post_daily_claims_created_idx
  on public.social_post_daily_claims (created_at);

alter table public.social_post_daily_usage enable row level security;
alter table public.social_post_daily_claims enable row level security;
revoke all on table public.social_post_daily_usage from public, anon, authenticated;
revoke all on table public.social_post_daily_claims from public, anon, authenticated;
grant select, insert, update, delete on table public.social_post_daily_usage to service_role;
grant select, insert, update, delete on table public.social_post_daily_claims to service_role;

create or replace function public.reserve_social_daily_post(
  p_project_id text,
  p_platform text,
  p_account_id text,
  p_usage_date date,
  p_daily_cap integer,
  p_execution_id text,
  p_node_id text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_usage integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_project_id is null or length(p_project_id) < 1
     or p_platform is null or length(p_platform) < 1 or length(p_platform) > 32
     or p_account_id is null or length(p_account_id) < 1 or length(p_account_id) > 128
     or p_execution_id is null or length(p_execution_id) < 1
     or p_node_id is null or length(p_node_id) < 1 or length(p_node_id) > 128
     or p_daily_cap is null or p_daily_cap < 1 or p_daily_cap > 200 then
    raise exception 'invalid social daily cap reservation input';
  end if;
  if p_usage_date is distinct from (now() at time zone 'utc')::date then
    raise exception 'social daily cap reservation date must be the current UTC date';
  end if;

  insert into public.social_post_daily_usage(project_id, platform, account_id, usage_date, usage_count)
  values (p_project_id, lower(p_platform), p_account_id, p_usage_date, 0)
  on conflict (project_id, platform, account_id, usage_date) do nothing;

  select usage_count into v_usage
  from public.social_post_daily_usage
  where project_id = p_project_id and platform = lower(p_platform)
    and account_id = p_account_id and usage_date = p_usage_date
  for update;

  if exists (
    select 1 from public.social_post_daily_claims
    where project_id = p_project_id and platform = lower(p_platform)
      and account_id = p_account_id and usage_date = p_usage_date
      and execution_id = p_execution_id and node_id = p_node_id
  ) then
    return true;
  end if;

  if v_usage >= p_daily_cap then
    return false;
  end if;

  update public.social_post_daily_usage
  set usage_count = usage_count + 1, updated_at = now()
  where project_id = p_project_id and platform = lower(p_platform)
    and account_id = p_account_id and usage_date = p_usage_date;

  insert into public.social_post_daily_claims(
    project_id, platform, account_id, usage_date, execution_id, node_id
  ) values (
    p_project_id, lower(p_platform), p_account_id, p_usage_date, p_execution_id, p_node_id
  );

  return true;
end;
$$;

revoke all on function public.reserve_social_daily_post(text,text,text,date,integer,text,text) from public, anon, authenticated;
grant execute on function public.reserve_social_daily_post(text,text,text,date,integer,text,text) to service_role;

do $$
begin
  if to_regclass('public.social_post_daily_usage') is null then raise exception 'FAIL: social_post_daily_usage table is missing'; end if;
  if to_regclass('public.social_post_daily_claims') is null then raise exception 'FAIL: social_post_daily_claims table is missing'; end if;
  if not (select relrowsecurity from pg_class where oid = 'public.social_post_daily_usage'::regclass) then raise exception 'FAIL: daily usage RLS is disabled'; end if;
  if not (select relrowsecurity from pg_class where oid = 'public.social_post_daily_claims'::regclass) then raise exception 'FAIL: daily claims RLS is disabled'; end if;
  if has_table_privilege('authenticated', 'public.social_post_daily_usage', 'select') then raise exception 'FAIL: authenticated can read social daily usage'; end if;
  if has_table_privilege('authenticated', 'public.social_post_daily_claims', 'select') then raise exception 'FAIL: authenticated can read social daily claims'; end if;
  if not has_function_privilege('service_role', 'public.reserve_social_daily_post(text,text,text,date,integer,text,text)', 'execute') then raise exception 'FAIL: service_role cannot reserve social daily posts'; end if;
end $$;
