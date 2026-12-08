-- Structural assertions for the Paystack webhook replay guard.
do $$
begin
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'paystack_webhook_events') then
    raise exception 'FAIL: public.paystack_webhook_events must exist';
  end if;
  if not exists (select 1 from pg_class where oid = 'public.paystack_webhook_events'::regclass and relrowsecurity) then
    raise exception 'FAIL: paystack_webhook_events must have row level security enabled';
  end if;
  if has_table_privilege('anon', 'public.paystack_webhook_events', 'select')
    or has_table_privilege('anon', 'public.paystack_webhook_events', 'insert')
    or has_table_privilege('anon', 'public.paystack_webhook_events', 'update')
    or has_table_privilege('anon', 'public.paystack_webhook_events', 'delete')
    or has_table_privilege('authenticated', 'public.paystack_webhook_events', 'select')
    or has_table_privilege('authenticated', 'public.paystack_webhook_events', 'insert')
    or has_table_privilege('authenticated', 'public.paystack_webhook_events', 'update')
    or has_table_privilege('authenticated', 'public.paystack_webhook_events', 'delete') then
    raise exception 'FAIL: anon and authenticated must have no privileges on paystack_webhook_events';
  end if;
  if not has_table_privilege('service_role', 'public.paystack_webhook_events', 'insert')
    or not has_table_privilege('service_role', 'public.paystack_webhook_events', 'select')
    or not has_table_privilege('service_role', 'public.paystack_webhook_events', 'delete') then
    raise exception 'FAIL: service_role must have insert, select and delete on paystack_webhook_events';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.paystack_webhook_events'::regclass and contype = 'u'
      and pg_get_constraintdef(oid) ilike '%event_hash%'
  ) then
    raise exception 'FAIL: the unique constraint on event_hash is missing';
  end if;
end $$;

-- A replayed delivery has the same event hash: the second insert must fail, which is
-- what the webhook route treats as "already seen" (answer 200, do not process again).
do $$
begin
  insert into public.paystack_webhook_events (event_hash) values ('replay-guard-test-hash');
  begin
    insert into public.paystack_webhook_events (event_hash) values ('replay-guard-test-hash');
    raise exception 'FAIL: inserting the same event_hash twice must fail';
  exception
    when unique_violation then
      -- expected: the unique constraint rejects the replay
      null;
  end;
  delete from public.paystack_webhook_events where event_hash = 'replay-guard-test-hash';
end $$;

do $$ begin raise notice 'PASS: paystack webhook replay guard (table, RLS, privileges, unique event_hash, replay rejected)'; end $$;
