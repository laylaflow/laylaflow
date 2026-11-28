do $$
declare
  v_column boolean;
  v_default boolean;
  v_not_null boolean;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'webhooks'
      and column_name = 'paypal_sandbox' and data_type = 'boolean'
  ) into v_column;
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'webhooks'
      and column_name = 'paypal_sandbox' and column_default in ('false', 'false::boolean')
  ) into v_default;
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'webhooks'
      and column_name = 'paypal_sandbox' and is_nullable = 'NO'
  ) into v_not_null;
  if not v_column or not v_default or not v_not_null then
    raise exception 'PayPal environment metadata must be boolean NOT NULL DEFAULT false (column %, default %, not_null %)',
      v_column, v_default, v_not_null;
  end if;
end $$;
