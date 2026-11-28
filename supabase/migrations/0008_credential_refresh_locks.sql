-- Distributed credential refresh lock. Prevents multiple workers/processes
-- from concurrently rotating the same OAuth refresh token.
create table if not exists credential_refresh_locks (
  credential_id text primary key references credentials(id) on delete cascade,
  owner_id uuid not null,
  locked_until timestamptz not null,
  created_at timestamptz not null default now()
);

create or replace function public.try_acquire_credential_refresh_lock(
  p_credential_id text,
  p_owner_id uuid,
  p_ttl_seconds integer default 30
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare acquired boolean;
begin
  insert into credential_refresh_locks(credential_id, owner_id, locked_until)
  values (p_credential_id, p_owner_id, now() + make_interval(secs => greatest(1, p_ttl_seconds)))
  on conflict (credential_id) do update
    set owner_id = excluded.owner_id,
        locked_until = excluded.locked_until
    where credential_refresh_locks.locked_until <= now();

  select exists(
    select 1 from credential_refresh_locks
    where credential_id = p_credential_id
      and owner_id = p_owner_id
      and locked_until > now()
  ) into acquired;
  return acquired;
end;
$$;

create or replace function public.release_credential_refresh_lock(
  p_credential_id text,
  p_owner_id uuid
)
returns void
language sql
security definer
set search_path = public
as $$
  delete from credential_refresh_locks
  where credential_id = p_credential_id and owner_id = p_owner_id;
$$;

alter table credential_refresh_locks enable row level security;

-- Atomically consume an OAuth state to prevent callback replay races.
create or replace function public.consume_oauth_state(p_state text)
returns setof oauth_states
language sql
security definer
set search_path = public
as $$
  delete from oauth_states
  where state = p_state
    and expires_at > now()
  returning *;
$$;
