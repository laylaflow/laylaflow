-- Start a parallel BRANCH wave atomically. Branch waves carry provider side
-- effects (HTTP, messaging, spreadsheets, connector actions, sandboxed code),
-- so this RPC admits exactly the engine's branch-wave allowlist on top of the
-- local pure transforms. Inserting the complete running set under one parent
-- lease prevents partial wave starts after lease replacement; the engine
-- commits every member honestly in canonical node-ID order afterwards.
create or replace function public.begin_branch_node_executions(
  p_execution_id text,
  p_worker_id uuid,
  p_node_ids text[],
  p_node_execution_ids text[],
  p_node_types text[],
  p_node_inputs jsonb[]
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  execution_row public.executions%rowtype;
  item_count integer;
  index_value integer;
begin
  item_count := coalesce(array_length(p_node_ids, 1), 0);
  if p_worker_id is null
     or item_count < 2
     or item_count > 8
     or coalesce(array_length(p_node_execution_ids, 1), 0) <> item_count
     or coalesce(array_length(p_node_types, 1), 0) <> item_count
     or coalesce(array_length(p_node_inputs, 1), 0) <> item_count then
    raise exception using errcode = '22023', message = 'BRANCH_WAVE_INVALID';
  end if;

  if exists (
    select 1 from unnest(p_node_ids) as ids(node_id)
    where ids.node_id is null or length(ids.node_id) < 1 or length(ids.node_id) > 200
  ) or (select count(distinct ids.node_id) from unnest(p_node_ids) as ids(node_id)) <> item_count then
    raise exception using errcode = '22023', message = 'BRANCH_WAVE_NODE_IDS_INVALID';
  end if;

  select * into execution_row
  from public.executions
  where id = p_execution_id
  for update;

  if not found
     or execution_row.status <> 'running'
     or execution_row.worker_lease_id is distinct from p_worker_id then
    return false;
  end if;

  update public.executions
  set current_node_id = p_node_ids[1],
      updated_at = now()
  where id = p_execution_id
    and status = 'running'
    and worker_lease_id = p_worker_id;

  if not found then return false; end if;

  for index_value in 1..item_count loop
    if p_node_execution_ids[index_value] is null
       or length(p_node_execution_ids[index_value]) < 1
       or length(p_node_execution_ids[index_value]) > 200
       or p_node_types[index_value] is null
       or p_node_types[index_value] not in (
         'formula', 'condition', 'merge', 'router',
         'code', 'javascript', 'python', 'mapper', 'aggregator', 'convert',
         'http_request', 'slack_message', 'whatsapp_message', 'gmail_send',
         'spreadsheet', 'github', 'calendar_event', 'zendesk_ticket',
         'freshdesk_ticket', 'helpscout_conversation',
         'custom_connector', 'integration_action'
       ) then
      raise exception using errcode = '22023', message = 'BRANCH_WAVE_NODE_TYPE_INVALID';
    end if;

    insert into public.node_executions(
      id, execution_id, node_id, node_type, status, input, output,
      started_at, retry_count, max_retries, worker_lease_id
    ) values (
      p_node_execution_ids[index_value], p_execution_id, p_node_ids[index_value],
      p_node_types[index_value], 'running',
      coalesce(p_node_inputs[index_value], '{}'::jsonb), '{}'::jsonb,
      now(), 0, 3, p_worker_id
    );
  end loop;

  return true;
end;
$$;

revoke all on function public.begin_branch_node_executions(text, uuid, text[], text[], text[], jsonb[]) from public, anon, authenticated;
grant execute on function public.begin_branch_node_executions(text, uuid, text[], text[], text[], jsonb[]) to service_role;
