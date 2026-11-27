-- Token health metadata and reconnect state must exist and be indexed.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='credentials' and column_name='token_expires_at'
  ) then raise exception 'FAIL: credentials.token_expires_at is missing'; end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='credentials' and column_name='expiry_alert_sent_7d'
  ) then raise exception 'FAIL: credentials.expiry_alert_sent_7d is missing'; end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='credentials' and column_name='expiry_alert_sent_24h'
  ) then raise exception 'FAIL: credentials.expiry_alert_sent_24h is missing'; end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='credentials' and column_name='token_refresh_error'
  ) then raise exception 'FAIL: credentials.token_refresh_error is missing'; end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='oauth_states' and column_name='reconnect_credential_id'
  ) then raise exception 'FAIL: OAuth state reconnect credential binding is missing'; end if;
  if not exists (
    select 1 from pg_indexes
    where schemaname='public' and tablename='credentials' and indexdef ilike '%token_expires_at%'
  ) then raise exception 'FAIL: token expiry index is missing'; end if;
end;
$$;

select 'token health schema assertions passed' as result;
