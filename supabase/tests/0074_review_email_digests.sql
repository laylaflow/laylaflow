-- Structural assertions for reviewer email digests.
do $$
begin
  if not exists (select 1 from pg_class where oid='public.review_notification_state'::regclass and relrowsecurity) then
    raise exception 'row level security must be enabled on review_notification_state';
  end if;
  if has_table_privilege('authenticated', 'public.review_notification_state', 'select') or has_table_privilege('anon', 'public.review_notification_state', 'select') then
    raise exception 'review_notification_state must not be readable by clients';
  end if;
  if has_function_privilege('authenticated', 'public.claim_review_digests(interval,integer)', 'execute')
     or has_function_privilege('anon', 'public.claim_review_digests(interval,integer)', 'execute')
     or has_function_privilege('authenticated', 'public.release_review_digest(text,uuid,timestamptz)', 'execute') then
    raise exception 'digest functions must be service_role only';
  end if;
  if position('on conflict' in lower(pg_get_functiondef('public.claim_review_digests(interval,integer)'::regprocedure))) = 0 then
    raise exception 'claiming must be an atomic upsert';
  end if;
end $$;
