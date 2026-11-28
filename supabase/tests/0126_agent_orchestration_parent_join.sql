-- Structural database contract for durable parent/child orchestration.
-- Runtime lease races are additionally exercised by the worker integration suite.
DO $$
DECLARE
  transition_def text;
  cancel_def text;
  child_enqueue_def text;
  reconcile_def text;
  expire_def text;
  claim_def text;
  constraint_def text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'agent_orchestration_nodes'
       AND column_name = 'deadline_at' AND data_type = 'timestamp with time zone'
  ) THEN
    RAISE EXCEPTION 'Durable nodes must persist an absolute deadline';
  END IF;

  SELECT pg_get_constraintdef(oid) INTO constraint_def
    FROM pg_constraint
   WHERE conrelid = 'public.agent_orchestration_nodes'::regclass
     AND conname = 'agent_orchestration_nodes_state_check';
  IF constraint_def IS NULL OR position('waiting_for_children' in constraint_def) = 0 THEN
    RAISE EXCEPTION 'The node state contract must include waiting_for_children';
  END IF;

  IF to_regprocedure('public.enqueue_agent_orchestration_child(text,text,text,text,uuid,integer,integer,text,timestamptz,text,uuid,bigint)') IS NULL
     OR to_regprocedure('public.read_agent_orchestration_child_node(text,text,text,uuid,text,uuid,bigint)') IS NULL
     OR to_regprocedure('public.consume_agent_orchestration_tool_call(text,text,text,uuid,text,text,uuid,bigint,integer)') IS NULL
     OR to_regprocedure('public.expire_agent_orchestration_deadlines(integer)') IS NULL
     OR to_regprocedure('public.wake_waiting_agent_orchestration_parents(integer)') IS NULL THEN
    RAISE EXCEPTION 'A durable child, tool-ledger, deadline, or parent-wake RPC is missing';
  END IF;

  IF has_function_privilege('anon', 'public.enqueue_agent_orchestration_child(text,text,text,text,uuid,integer,integer,text,timestamptz,text,uuid,bigint)', 'execute')
     OR has_function_privilege('authenticated', 'public.enqueue_agent_orchestration_child(text,text,text,text,uuid,integer,integer,text,timestamptz,text,uuid,bigint)', 'execute')
     OR NOT has_function_privilege('service_role', 'public.enqueue_agent_orchestration_child(text,text,text,text,uuid,integer,integer,text,timestamptz,text,uuid,bigint)', 'execute') THEN
    RAISE EXCEPTION 'Child enqueue must be service-role only';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.agent_orchestration_tool_calls'::regclass
       AND contype = 'p'
       AND pg_get_constraintdef(oid) LIKE '%root_run_id, run_id, tool_call_id%'
  ) THEN
    RAISE EXCEPTION 'The root-wide tool ledger must be idempotent per run and provider tool-call id';
  END IF;

  transition_def := pg_get_functiondef('public.transition_agent_orchestration_node(text,text,uuid,bigint,text,text)'::regprocedure);
  IF position('v_root_run_id' in transition_def) = 0
     OR position('FOR UPDATE' in transition_def) = 0
     OR position('provider_call_state = ''in_flight''' in transition_def) = 0
     OR position('THEN ''provider_outcome_unknown''' in transition_def) = 0
     OR position('cancel_requested_at IS NULL' in transition_def) = 0
     OR position('WITH RECURSIVE descendants' in transition_def) = 0
     OR position('AGENT_PARENT_TERMINAL' in transition_def) = 0 THEN
    RAISE EXCEPTION 'Transitions must lock the root first and never release an in-flight provider request as a known failure';
  END IF;

  cancel_def := pg_get_functiondef('public.request_agent_orchestration_cancel(text,text,uuid)'::regprocedure);
  IF position('FOR UPDATE' in cancel_def) = 0
     OR position('WITH RECURSIVE root' in cancel_def) < position('FOR UPDATE' in cancel_def)
     OR position('provider_call_state = ''in_flight''' in cancel_def) = 0 THEN
    RAISE EXCEPTION 'Tree cancellation must lock the root before enumerating descendants and preserve provider uncertainty';
  END IF;

  child_enqueue_def := pg_get_functiondef('public.enqueue_agent_orchestration_child(text,text,text,text,uuid,integer,integer,text,timestamptz,text,uuid,bigint)'::regprocedure);
  IF position('WHERE root.run_id = p_root_run_id' in child_enqueue_def) = 0
     OR position('FOR UPDATE' in child_enqueue_def) = 0
     OR position('WHERE parent.run_id = p_parent_run_id' in child_enqueue_def) = 0
     OR position('parent.lease_generation' in child_enqueue_def) = 0
     OR position('p_deadline_at > v_parent.deadline_at' in child_enqueue_def) = 0 THEN
    RAISE EXCEPTION 'Child enqueue must lock root and parent and fence the current lease and inherited deadline';
  END IF;

  reconcile_def := pg_get_functiondef('public.reconcile_agent_orchestration_leases(integer)'::regprocedure);
  IF position('v_root_ids' in reconcile_def) = 0
     OR position('FOR UPDATE' in reconcile_def) = 0
     OR position('FOR UPDATE' in reconcile_def) > position('WITH stale' in reconcile_def) THEN
    RAISE EXCEPTION 'Lease reconciliation must use root-first lock ordering';
  END IF;

  expire_def := pg_get_functiondef('public.expire_agent_orchestration_deadlines(integer)'::regprocedure);
  IF position('deadline_at <= v_now' in expire_def) = 0
     OR position('FOR UPDATE' in expire_def) = 0
     OR position('FOR UPDATE' in expire_def) > position('RETURN QUERY' in expire_def)
     OR position('provider_call_state = ''in_flight''' in expire_def) = 0
     OR position('THEN ''provider_outcome_unknown''' in expire_def) = 0 THEN
    RAISE EXCEPTION 'Deadline expiry must lock roots first and never replay an in-flight provider request';
  END IF;

  claim_def := pg_get_functiondef('public.claim_agent_orchestration_node(text,integer)'::regprocedure);
  IF position('SET state = ''cancelled''' in claim_def) > 0
     OR position('SET state = ''provider_outcome_unknown''' in claim_def) > 0 THEN
    RAISE EXCEPTION 'Claim must not sweep unrelated nodes outside the root-ordered reconciler';
  END IF;

  IF to_regprocedure('public.wake_waiting_agent_orchestration_parents(integer)') IS NULL THEN
    RAISE EXCEPTION 'The reconciler must have a parent wake operation';
  END IF;
END $$;
