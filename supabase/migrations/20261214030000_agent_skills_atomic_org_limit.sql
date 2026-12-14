-- Enforce the organization-wide skill cap atomically, including concurrent API requests.
-- A per-organization counter row is updated under PostgreSQL row locking; a count-then-insert
-- check in the HTTP handler alone is not safe under concurrent requests.
begin;

lock table public.agent_skills in access exclusive mode;

create table if not exists public.agent_skill_org_capacity (
  org_id text primary key references public.organizations(id) on delete cascade,
  skill_count integer not null default 0 check (skill_count >= 0)
);

insert into public.agent_skill_org_capacity (org_id, skill_count)
select org_id, count(*)::integer
from public.agent_skills
group by org_id
on conflict (org_id) do update
  set skill_count = excluded.skill_count;

alter table public.agent_skill_org_capacity enable row level security;
revoke all on table public.agent_skill_org_capacity from public, anon, authenticated, service_role;
drop policy if exists agent_skill_org_capacity_deny_browser_access on public.agent_skill_org_capacity;
create policy agent_skill_org_capacity_deny_browser_access
  on public.agent_skill_org_capacity
  for all
  to anon, authenticated
  using (false)
  with check (false);

create or replace function public.maintain_agent_skill_org_capacity()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'UPDATE' then
    if new.org_id is distinct from old.org_id then
      raise exception using
        errcode = '23514',
        message = 'Agent skill organization ownership cannot be changed',
        constraint = 'agent_skills_org_immutable';
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    insert into public.agent_skill_org_capacity (org_id, skill_count)
    values (new.org_id, 0)
    on conflict (org_id) do nothing;

    update public.agent_skill_org_capacity
       set skill_count = skill_count + 1
     where org_id = new.org_id
       and skill_count < 50;

    if not found then
      raise exception using
        errcode = '23514',
        message = 'Organization agent skill limit reached',
        constraint = 'agent_skills_org_capacity_limit';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    update public.agent_skill_org_capacity
       set skill_count = greatest(skill_count - 1, 0)
     where org_id = old.org_id;
    return old;
  end if;

  raise exception 'Unsupported agent skill capacity trigger operation';
end;
$$;

revoke all on function public.maintain_agent_skill_org_capacity() from public, anon, authenticated, service_role;

drop trigger if exists agent_skills_capacity_before_write on public.agent_skills;
create trigger agent_skills_capacity_before_write
before insert or update of org_id on public.agent_skills
for each row execute function public.maintain_agent_skill_org_capacity();

drop trigger if exists agent_skills_capacity_after_delete on public.agent_skills;
create trigger agent_skills_capacity_after_delete
after delete on public.agent_skills
for each row execute function public.maintain_agent_skill_org_capacity();

commit;
