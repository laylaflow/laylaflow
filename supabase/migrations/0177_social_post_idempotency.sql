-- Idempotent social publish guard: one content fingerprint is reserved for 7 days.
create table if not exists public.social_post_locks (
  content_hash text primary key check (content_hash ~ '^[a-f0-9]{64}$'),
  workspace_id text not null references public.projects(id) on delete cascade,
  platform varchar(32) not null,
  account_id varchar(128) not null,
  run_id text not null references public.executions(id) on delete cascade,
  node_id varchar(128) not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days'
);

create index if not exists idx_social_post_locks_expires_at
  on public.social_post_locks (expires_at);

alter table public.social_post_locks enable row level security;
revoke all on table public.social_post_locks from public, anon, authenticated;
grant select, insert, update, delete on table public.social_post_locks to service_role;

create or replace function public.claim_social_post_lock(
  p_content_hash text,
  p_workspace_id text,
  p_platform text,
  p_account_id text,
  p_run_id text,
  p_node_id text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inserted integer;
begin
  if p_content_hash is null or p_content_hash !~ '^[a-f0-9]{64}$'
     or p_workspace_id is null or p_run_id is null
     or p_platform is null or length(p_platform) > 32
     or p_account_id is null or length(p_account_id) < 1 or length(p_account_id) > 128
     or p_node_id is null or length(p_node_id) < 1 or length(p_node_id) > 128 then
    raise exception 'invalid social post lock input';
  end if;

  delete from public.social_post_locks
  where content_hash = p_content_hash and expires_at <= now();

  insert into public.social_post_locks (
    content_hash, workspace_id, platform, account_id, run_id, node_id, created_at, expires_at
  ) values (
    p_content_hash, p_workspace_id, lower(p_platform), p_account_id, p_run_id, p_node_id, now(), now() + interval '7 days'
  )
  on conflict (content_hash) do nothing;

  get diagnostics v_inserted = row_count;
  return v_inserted = 1;
end;
$$;

revoke all on function public.claim_social_post_lock(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.claim_social_post_lock(text, text, text, text, text, text) to service_role;
