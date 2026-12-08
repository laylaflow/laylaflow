-- Atomically cancel an execution and its persisted descendant tree.
-- The root is locked before enumerating descendants. Child creation takes the
-- same parent lock, so a late child cannot commit between tree discovery and
-- cancellation. Descendants are then locked in stable ID order.
create or replace function public.cancel_execution_tree(p_execution_id text)
returns table(execution_id text, previous_status text, changed boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  root_row public.executions%rowtype;
  tree_ids text[];
begin
  -- Serialize against child creation before reading the descendant set.
  select * into root_row
  from public.executions
  where id = p_execution_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'EXECUTION_NOT_FOUND';
  end if;
  if root_row.status not in ('pending', 'running', 'interrupted', 'waiting', 'cancelled', 'timeout') then
    raise exception using errcode = '55000', message = 'EXECUTION_NOT_CANCELLABLE';
  end if;

  with recursive tree(id, project_id, depth, path) as (
    select e.id, e.project_id, 0, array[e.id]::text[]
    from public.executions e
    where e.id = p_execution_id
    union all
    select child.id, child.project_id, parent.depth + 1, parent.path || child.id
    from tree parent
    join public.executions child
      on child.parent_execution_id = parent.id
     and child.project_id = parent.project_id
    where parent.depth < 3
      and not child.id = any(parent.path)
  )
  select array_agg(id order by id) into tree_ids from tree;

  -- Root is already locked. Lock descendants in stable order; all tree
  -- cancellation paths use this root-first ordering.
  perform 1
  from public.executions
  where id = any(coalesce(tree_ids, array[]::text[]))
    and id <> p_execution_id
  order by id
  for update;

  -- Revalidate the root while retaining its lock.
  select * into root_row
  from public.executions
  where id = p_execution_id
  for update;
  if not found or root_row.status not in ('pending', 'running', 'interrupted', 'waiting', 'cancelled', 'timeout') then
    raise exception using errcode = '55000', message = 'EXECUTION_NOT_CANCELLABLE';
  end if;

  -- A node already in flight may have committed an external side effect before
  -- cancellation reached its worker. Preserve that uncertainty explicitly;
  -- never label an interrupted provider operation as a safe retry.
  update public.node_executions
  set status = 'error',
      error = case
        when status = 'running' then jsonb_build_object(
          'code', 'EXECUTION_OUTCOME_UNKNOWN',
          'outcome', 'unknown',
          'retryable', false,
          'message', 'Execution tree was cancelled while this node was running. The external outcome may be committed; reconcile with the provider before retrying.'
        )
        else jsonb_build_object(
          'code', 'EXECUTION_CANCELLED',
          'outcome', 'not_started',
          'retryable', true,
          'message', 'Execution tree was cancelled while this node was waiting. The node was not resumed.'
        )
      end,
      finished_at = now()
  where execution_id = any(coalesce(tree_ids, array[]::text[]))
    and status in ('running', 'waiting');

  return query
  with prior as (
    select e.id, e.status
    from public.executions e
    where e.id = any(coalesce(tree_ids, array[]::text[]))
  ), changed_rows as (
    update public.executions e
    set status = 'cancelled',
        finished_at = coalesce(e.finished_at, now()),
        worker_lease_id = null,
        worker_heartbeat_at = null,
        updated_at = now()
    where e.id = any(coalesce(tree_ids, array[]::text[]))
      and e.status in ('pending', 'running', 'interrupted', 'waiting')
    returning e.id
  )
  select prior.id, prior.status, exists(select 1 from changed_rows c where c.id = prior.id)
  from prior
  order by prior.id;
end;
$$;

revoke all on function public.cancel_execution_tree(text) from public, anon, authenticated;
grant execute on function public.cancel_execution_tree(text) to service_role;


-- Re-run cancellation for timed-out roots whose descendants could not be
-- cancelled during the original timeout transition (e.g. a transient DB outage).
create or replace function public.reconcile_timed_out_execution_trees(p_limit integer default 100)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  root_row record;
  reconciled integer := 0;
begin
  if p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception using errcode = '22023', message = 'INVALID_RECONCILIATION_LIMIT';
  end if;

  for root_row in
    select distinct parent.id
    from public.executions parent
    join public.executions child
      on child.parent_execution_id = parent.id
     and child.project_id = parent.project_id
    where parent.status = 'timeout'
      and child.status in ('pending', 'running', 'interrupted', 'waiting')
    order by parent.id
    limit p_limit
  loop
    perform public.cancel_execution_tree(root_row.id);
    reconciled := reconciled + 1;
  end loop;
  return reconciled;
end;
$$;

revoke all on function public.reconcile_timed_out_execution_trees(integer) from public, anon, authenticated;
grant execute on function public.reconcile_timed_out_execution_trees(integer) to service_role;


-- Catch a child that was inserted after its parent cancellation committed
-- (for example, a stale parent worker racing child creation). The worker's
-- claim path also checks parent state; this sweep is the durable backstop.
create or replace function public.reconcile_cancelled_execution_trees(p_limit integer default 100)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  root_row record;
  reconciled integer := 0;
begin
  if p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception using errcode = '22023', message = 'INVALID_RECONCILIATION_LIMIT';
  end if;

  for root_row in
    select distinct parent.id
    from public.executions parent
    join public.executions child
      on child.parent_execution_id = parent.id
     and child.project_id = parent.project_id
    where parent.status = 'cancelled'
      and child.status in ('pending', 'running', 'interrupted', 'waiting')
    order by parent.id
    limit p_limit
  loop
    perform public.cancel_execution_tree(root_row.id);
    reconciled := reconciled + 1;
  end loop;
  return reconciled;
end;
$$;

revoke all on function public.reconcile_cancelled_execution_trees(integer) from public, anon, authenticated;
grant execute on function public.reconcile_cancelled_execution_trees(integer) to service_role;
