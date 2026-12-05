-- Self-healing queue: automatic, bounded replay of dead-lettered executions.
--
-- 0110 dead-letters a pending execution that was republished too many times
-- without a worker ever claiming it (reason 'queue_republish_limit'). Such a
-- row never started: it has no started_at and no node_executions, so no step
-- ran and no provider side effect happened. Replaying it is therefore safe,
-- and doing it automatically means a transient Redis/worker outage no longer
-- leaves runs failed until an operator notices.
--
-- Safety rules enforced inside the RPC, under row locks:
--   * only reason 'queue_republish_limit' (never any other failure);
--   * only rows that never started and have no node_executions;
--   * at most p_max_replays automatic replays per execution, then the row
--     stays dead-lettered for a human;
--   * exponential backoff between automatic replays: base * 2^replays,
--     capped at one hour.
-- Rows that ran any step are never touched here: replaying them could repeat
-- side effects, so they keep using the explicit replay endpoints.

alter table public.executions
  add column if not exists dead_letter_auto_replays integer not null default 0,
  add column if not exists dead_letter_last_replay_at timestamptz;

comment on column public.executions.dead_letter_auto_replays is
  'How many times the worker automatically replayed this execution after a queue_republish_limit dead-letter. Bounded by auto_replay_dead_letters(p_max_replays).';
comment on column public.executions.dead_letter_last_replay_at is
  'When the execution was last automatically replayed from the dead-letter state.';

create or replace function public.auto_replay_dead_letters(
  p_max_replays integer default 3,
  p_base_backoff_seconds integer default 300,
  p_limit integer default 25
)
returns table (id text, replay_number integer)
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_max_replays is null or p_max_replays < 0 then p_max_replays := 3; end if;
  if p_base_backoff_seconds is null or p_base_backoff_seconds < 10 then p_base_backoff_seconds := 300; end if;
  if p_limit is null or p_limit < 1 then p_limit := 25; end if;
  if p_limit > 200 then p_limit := 200; end if;

  return query
  with candidates as (
    select e.id
    from public.executions e
    where e.status = 'failed'
      and e.dead_letter_reason = 'queue_republish_limit'
      and e.started_at is null
      and e.dead_letter_auto_replays < p_max_replays
      and e.finished_at is not null
      and e.finished_at <= now() - make_interval(
        secs => least(p_base_backoff_seconds * power(2, e.dead_letter_auto_replays), 3600)
      )
      and not exists (
        select 1 from public.node_executions n where n.execution_id = e.id
      )
    order by e.finished_at asc
    limit p_limit
    for update of e skip locked
  )
  update public.executions x
    set status = 'pending',
        dead_letter_reason = null,
        error = null,
        finished_at = null,
        queue_republish_count = 0,
        queue_deferred_at = null,
        worker_lease_id = null,
        worker_heartbeat_at = null,
        dead_letter_auto_replays = x.dead_letter_auto_replays + 1,
        dead_letter_last_replay_at = now(),
        updated_at = now()
  from candidates c
  where x.id = c.id
  returning x.id, x.dead_letter_auto_replays;
end;
$$;

revoke all on function public.auto_replay_dead_letters(integer, integer, integer) from public, anon, authenticated;
grant execute on function public.auto_replay_dead_letters(integer, integer, integer) to service_role;
