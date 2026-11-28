-- PayPal managed webhook metadata must be present, indexed, and linked to
-- the existing project-scoped encrypted credentials vault.
do $$
declare
  v_webhook_id boolean;
  v_credential_id boolean;
  v_unique_index boolean;
  v_fk boolean;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'webhooks' and column_name = 'paypal_webhook_id' and data_type = 'text'
  ) into v_webhook_id;
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'webhooks' and column_name = 'paypal_credential_id' and data_type = 'text'
  ) into v_credential_id;
  select exists (
    select 1 from pg_indexes
    where schemaname = 'public' and tablename = 'webhooks'
      and indexname = 'idx_webhooks_paypal_webhook_id'
      and indexdef ilike '%unique%'
  ) into v_unique_index;
  select exists (
    select 1
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_attribute a on a.attrelid = t.oid and a.attnum = any(c.conkey)
    join pg_class rt on rt.oid = c.confrelid
    where t.relnamespace = 'public'::regnamespace
      and t.relname = 'webhooks'
      and a.attname = 'paypal_credential_id'
      and rt.relnamespace = 'public'::regnamespace
      and rt.relname = 'credentials'
      and c.contype = 'f'
      and c.confdeltype = 'n'
  ) into v_fk;
  if not v_webhook_id or not v_credential_id or not v_unique_index or not v_fk then
    raise exception 'PayPal managed webhook schema is incomplete (webhook_id %, credential_id %, unique_index %, credential_fk_set_null %)',
      v_webhook_id, v_credential_id, v_unique_index, v_fk;
  end if;
end $$;
