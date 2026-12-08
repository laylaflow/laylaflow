-- Event triggers (polling, migration 0113): per-node polling state with
-- claim/fencing semantics mirrored from workflow_schedules.
--
-- Layer 1: structural assertions (table shape, bounds, unique constraint,
--   claim RPC signature, grants, RLS enabled).
-- Layer 2: functional assertions —
--   fresh claim returns only due enabled rows and stamps the claim,
--   claimed rows are not reclaimed (skip locked within a poll cycle),
--   abandoned claims older than five minutes are recovered with a new token,
--   commit fencing: a stale token can change nothing,
--   unique (workflow_id, node_id) is enforced.

-- ── Layer 1: structure ──────────────────────────────────────────────────────

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'workflow_event_triggers'
      and column_name = 'poll_interval_seconds' and column_default = '300'
  ) then
    raise exception 'FAIL: workflow_event_triggers.poll_interval_seconds must exist with default 300';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'workflow_event_triggers'
      and column_name = 'consecutive_failures' and column_default = '0'
  ) then
    raise exception 'FAIL: workflow_event_triggers.consecutive_failures must exist with default 0';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.workflow_event_triggers'::regclass
      and contype = 'c' and pg_get_constraintdef(oid) like '%poll_interval_seconds%'
      and pg_get_constraintdef(oid) like '%60%' and pg_get_constraintdef(oid) like '%3600%'
  ) then
    raise exception 'FAIL: poll_interval_seconds must be bounded between 60 and 3600';
  end if;
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'claim_due_event_triggers' and p.pronargs = 1
  ) then
    raise exception 'FAIL: public.claim_due_event_triggers(integer) must exist';
  end if;
  if not has_function_privilege('service_role', 'public.claim_due_event_triggers(integer)', 'execute') then
    raise exception 'FAIL: service_role must be able to execute claim_due_event_triggers';
  end if;
  if has_function_privilege('anon', 'public.claim_due_event_triggers(integer)', 'execute')
     or has_function_privilege('authenticated', 'public.claim_due_event_triggers(integer)', 'execute') then
    raise exception 'FAIL: anon/authenticated must not be able to execute claim_due_event_triggers';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.workflow_event_triggers'::regclass) then
    raise exception 'FAIL: row level security must be enabled on workflow_event_triggers';
  end if;
  if exists (
    select 1 from information_schema.table_privileges
    where table_schema = 'public' and table_name = 'workflow_event_triggers'
      and grantee in ('anon', 'authenticated') and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'SELECT')
  ) then
    raise exception 'FAIL: anon/authenticated must hold no table privileges on workflow_event_triggers';
  end if;
end $$;

-- ── Layer 2: functional claim semantics ─────────────────────────────────────

insert into public.organizations (id, name, slug) values ('et-org', 'Event Trigger Org', 'et-org-slug');
insert into public.projects (id, name, org_id) values ('et-proj', 'Event Trigger Project', 'et-org');
insert into public.workflows (id, name, project_id) values ('et-wf', 'Event Trigger Workflow', 'et-proj');
insert into public.credentials (id, project_id, integration_id, name, encrypted_data, auth_type, is_valid)
values ('et-cred', 'et-proj', 'gmail', 'Gmail polling credential', 'enc', 'oauth2', true);

-- Two enabled triggers: one due now, one far in the future; plus one disabled row.
insert into public.workflow_event_triggers (id, workflow_id, org_id, node_id, integration, event, credential_id, config, enabled, next_poll_at)
values
  ('et-due', 'et-wf', 'et-org', 'node-gmail', 'gmail', 'new_email', 'et-cred', '{"query": "is:unread"}'::jsonb, true, now() - interval '1 minute'),
  ('et-future', 'et-wf', 'et-org', 'node-sheets', 'google_sheets', 'new_row', null, '{"spreadsheetId": "abc"}'::jsonb, true, now() + interval '1 hour'),
  ('et-off', 'et-wf', 'et-org', 'node-github', 'github', 'new_issue', null, '{"repo": "owner/name"}'::jsonb, false, null);

do $$
declare
  v_claimed record;
  v_token uuid;
begin
  -- claim_due_event_triggers is service-role-only (0113 guard via
  -- auth.role(), which reads request.jwt.claim.role). Mimic the real caller
  -- — PostgREST executing as the service_role JWT claim (same pattern as
  -- 0072_purge_expired_agent_memories.sql).
  perform set_config('request.jwt.claim.role', 'service_role', true);
  -- Fresh claim: the due row is returned with a claim token; the future and
  -- disabled rows are not.
  select * into v_claimed from public.claim_due_event_triggers(50) where id = 'et-due';
  if not found or v_claimed.claim_token is null then
    raise exception 'FAIL: a due enabled trigger must be claimed with a claim token';
  end if;
  if exists (select 1 from public.claim_due_event_triggers(50) where id in ('et-future', 'et-off')) then
    raise exception 'FAIL: future and disabled triggers must not be claimed';
  end if;
  v_token := v_claimed.claim_token;
  if (select claimed_at from public.workflow_event_triggers where id = 'et-due') is null
     or (select claim_token from public.workflow_event_triggers where id = 'et-due') is distinct from v_token then
    raise exception 'FAIL: the claim must be stamped on the row with the returned token';
  end if;

  -- Skip locked: a freshly claimed row is not reclaimed by another worker.
  if exists (select 1 from public.claim_due_event_triggers(50) where id = 'et-due') then
    raise exception 'FAIL: a claimed trigger must not be reclaimed while its claim is fresh';
  end if;

  -- Fencing: a commit presenting the wrong (stale) token must change nothing.
  update public.workflow_event_triggers
    set cursor = '{"tampered": true}'::jsonb, claimed_at = null, claim_token = null
    where id = 'et-due' and org_id = 'et-org' and claim_token = '11111111-1111-1111-1111-111111111111'::uuid;
  if (select claim_token from public.workflow_event_triggers where id = 'et-due') is distinct from v_token then
    raise exception 'FAIL: a stale claim token must not be able to release or rewrite the claim';
  end if;
  if (select cursor from public.workflow_event_triggers where id = 'et-due') is not null then
    raise exception 'FAIL: a stale claim token must not be able to advance the cursor';
  end if;

  -- The rightful token commits the cursor and releases the claim.
  update public.workflow_event_triggers
    set cursor = '{"at": 1}'::jsonb, next_poll_at = now() + interval '5 minutes',
        claimed_at = null, claim_token = null, last_polled_at = now()
    where id = 'et-due' and org_id = 'et-org' and claim_token = v_token;
  if (select claim_token from public.workflow_event_triggers where id = 'et-due') is not null
     or (select cursor from public.workflow_event_triggers where id = 'et-due') is distinct from '{"at": 1}'::jsonb then
    raise exception 'FAIL: the rightful claim token must commit the cursor and release the claim';
  end if;

  -- Abandoned claim recovery: a claim older than five minutes is reclaimed
  -- with a fresh token.
  update public.workflow_event_triggers
    set next_poll_at = now() - interval '1 minute', claimed_at = now() - interval '6 minutes', claim_token = v_token
    where id = 'et-due';
  if not exists (select 1 from public.claim_due_event_triggers(50) where id = 'et-due') then
    raise exception 'FAIL: an abandoned claim older than five minutes must be recovered';
  end if;
  if (select claim_token from public.workflow_event_triggers where id = 'et-due') is null
     or (select claim_token from public.workflow_event_triggers where id = 'et-due') = v_token then
    raise exception 'FAIL: recovery must issue a fresh claim token';
  end if;
end $$;

-- unique(workflow_id, node_id): a second row for the same node is rejected.
do $$
begin
  begin
    insert into public.workflow_event_triggers (id, workflow_id, org_id, node_id, integration, event, enabled)
    values ('et-duplicate', 'et-wf', 'et-org', 'node-gmail', 'gmail', 'new_email', true);
    raise exception 'FAIL: a duplicate (workflow_id, node_id) row must be rejected';
  exception when unique_violation then
    -- expected
  end;
end $$;

-- Config bounds: the interval check rejects out-of-range values.
do $$
begin
  begin
    insert into public.workflow_event_triggers (id, workflow_id, org_id, node_id, integration, event, poll_interval_seconds)
    values ('et-fast', 'et-wf', 'et-org', 'node-fast', 'github', 'new_issue', 30);
    raise exception 'FAIL: poll_interval_seconds below 60 must be rejected';
  exception when check_violation then
    -- expected
  end;
  begin
    insert into public.workflow_event_triggers (id, workflow_id, org_id, node_id, integration, event, poll_interval_seconds)
    values ('et-slow', 'et-wf', 'et-org', 'node-slow', 'github', 'new_issue', 7200);
    raise exception 'FAIL: poll_interval_seconds above 3600 must be rejected';
  exception when check_violation then
    -- expected
  end;
end $$;

delete from public.workflow_event_triggers where workflow_id = 'et-wf';
delete from public.credentials where id = 'et-cred';
delete from public.workflows where id = 'et-wf';
delete from public.projects where id = 'et-proj';
delete from public.organizations where id = 'et-org';

do $$ begin raise notice 'PASS: event triggers (structure/bounds/grants/RLS, fresh claim, skip locked, stale-token fencing, five-minute claim recovery, unique constraint)'; end $$;
