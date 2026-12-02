-- cancel_execution_tree: qualify the node_executions columns in its UPDATE.
--
-- The function returns a table with a column called execution_id, which PostgreSQL treats as a variable inside
-- the function body, so the unqualified `where execution_id = ...` was ambiguous and the call failed with
-- "column reference \"execution_id\" is ambiguous". Logic is unchanged from migration 0120; only the node
-- update's columns are qualified through an alias.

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
  update public.node_executions ne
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
  where ne.execution_id = any(coalesce(tree_ids, array[]::text[]))
    and ne.status in ('running', 'waiting');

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
