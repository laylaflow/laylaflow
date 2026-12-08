-- Structural guard for migration 0124. The real transaction and race tests live in
-- scripts/test-agent-proposals-sql.sh and must be run on its disposable PostgreSQL database.
do $$
declare
  definition text;
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.agent_action_execution_events'::regclass
       and conname = 'agent_action_execution_events_event_type_check'
       and pg_get_constraintdef(oid) like '%revoked%'
  ) then
    raise exception 'The append-only proposal ledger must accept revoked events';
  end if;

  if to_regprocedure('public.revoke_agent_action_proposal(uuid,text,uuid,text)') is null then
    raise exception 'The atomic agent proposal revocation RPC is missing';
  end if;

  definition := pg_get_functiondef('public.revoke_agent_action_proposal(uuid,text,uuid,text)'::regprocedure);
  if position('for update' in lower(definition)) = 0
     or position('proposal_row.status <> ''approved''' in definition) = 0
     or position('proposal_row.execution_status <> ''not_started''' in definition) = 0
     or position('set status = ''cancelled''' in definition) = 0
     or position('''revoked''' in definition) = 0
     or position('PROPOSAL_REVOKED' in definition) = 0 then
    raise exception 'Revocation must lock, fence approved/unclaimed state, cancel and append its ledger event';
  end if;

  if has_function_privilege('anon', 'public.revoke_agent_action_proposal(uuid,text,uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public.revoke_agent_action_proposal(uuid,text,uuid,text)', 'execute')
     or not has_function_privilege('service_role', 'public.revoke_agent_action_proposal(uuid,text,uuid,text)', 'execute') then
    raise exception 'Revocation RPC must be executable only by service_role';
  end if;
end $$;
