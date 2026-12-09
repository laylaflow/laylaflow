-- 20261209000400_sensitive_column_backfill_rpc.sql
-- Compare-and-set backfill for legacy plaintext JSONB values. The caller
-- encrypts with DATA_ENCRYPTION_KEY in the application; this function only
-- writes an envelope when the original value is still unchanged.
create or replace function public.backfill_sensitive_column_batch(
  p_table text,
  p_column text,
  p_rows jsonb
)
returns table(updated_count integer, skipped_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_id text;
  v_ciphertext text;
  v_expected jsonb;
  v_row_count integer;
begin
  if p_table is null or p_column is null then
    raise exception 'sensitive table and column are required';
  end if;

  if not (
    (p_table = 'executions' and p_column in ('trigger_data', 'context', 'error'))
    or (p_table = 'node_executions' and p_column in ('input', 'output', 'error'))
    or (p_table = 'audit_logs' and p_column = 'metadata')
    or (p_table = 'virtual_office_runs' and p_column in ('context', 'job'))
    or (p_table = 'office_run_steps' and p_column in ('input', 'output'))
  ) then
    raise exception 'unsupported sensitive column';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'backfill rows must be a JSON array';
  end if;
  if jsonb_array_length(p_rows) < 1 or jsonb_array_length(p_rows) > 100 then
    raise exception 'backfill batch must contain between 1 and 100 rows';
  end if;

  updated_count := 0;
  skipped_count := 0;

  for v_item in select value from jsonb_array_elements(p_rows)
  loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or not (v_item ? 'id')
      or not (v_item ? 'expected')
      or jsonb_typeof(v_item->'id') is distinct from 'string'
      or jsonb_typeof(v_item->'ciphertext') is distinct from 'string' then
      raise exception 'invalid sensitive-column backfill row';
    end if;

    v_id := v_item->>'id';
    v_ciphertext := v_item->>'ciphertext';
    v_expected := v_item->'expected';
    if (
      (p_table in ('virtual_office_runs', 'office_run_steps') and v_id !~ '^[A-Za-z0-9_-]{1,128}
    if v_row_count = 1 then
      updated_count := updated_count + 1;
    else
      skipped_count := skipped_count + 1;
    end if;
  end loop;

  return next;
end;
$$;

revoke all on function public.backfill_sensitive_column_batch(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.backfill_sensitive_column_batch(text, text, jsonb)
  to service_role;

comment on function public.backfill_sensitive_column_batch(text, text, jsonb)
  is 'Compare-and-set backfill for legacy plaintext sensitive JSONB columns; caller supplies AES-256-GCM envelopes.';
)
      or (p_table not in ('virtual_office_runs', 'office_run_steps') and v_id !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}
    if v_row_count = 1 then
      updated_count := updated_count + 1;
    else
      skipped_count := skipped_count + 1;
    end if;
  end loop;

  return next;
end;
$$;

revoke all on function public.backfill_sensitive_column_batch(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.backfill_sensitive_column_batch(text, text, jsonb)
  to service_role;

comment on function public.backfill_sensitive_column_batch(text, text, jsonb)
  is 'Compare-and-set backfill for legacy plaintext sensitive JSONB columns; caller supplies AES-256-GCM envelopes.';
)
      or v_ciphertext !~ '^v1:[0-9a-f]{8}:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+
    if v_row_count = 1 then
      updated_count := updated_count + 1;
    else
      skipped_count := skipped_count + 1;
    end if;
  end loop;

  return next;
end;
$$;

revoke all on function public.backfill_sensitive_column_batch(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.backfill_sensitive_column_batch(text, text, jsonb)
  to service_role;

comment on function public.backfill_sensitive_column_batch(text, text, jsonb)
  is 'Compare-and-set backfill for legacy plaintext sensitive JSONB columns; caller supplies AES-256-GCM envelopes.';

    ) then
      raise exception 'invalid sensitive-column backfill payload';
    end if;

    -- Office run identifiers are prefixed text primary keys; the other
    -- sensitive tables use UUID primary keys. Preserve index-backed equality.
    if p_table in ('virtual_office_runs', 'office_run_steps') then
      execute format(
        'update public.%I set %I = to_jsonb($1::text) where id = $2::text and %I is not distinct from $3',
        p_table, p_column, p_column
      ) using v_ciphertext, v_id, v_expected;
    else
      execute format(
        'update public.%I set %I = to_jsonb($1::text) where id = $2::uuid and %I is not distinct from $3',
        p_table, p_column, p_column
      ) using v_ciphertext, v_id, v_expected;
    end if;

    get diagnostics v_row_count = row_count;
    if v_row_count = 1 then
      updated_count := updated_count + 1;
    else
      skipped_count := skipped_count + 1;
    end if;
  end loop;

  return next;
end;
$$;

revoke all on function public.backfill_sensitive_column_batch(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.backfill_sensitive_column_batch(text, text, jsonb)
  to service_role;

comment on function public.backfill_sensitive_column_batch(text, text, jsonb)
  is 'Compare-and-set backfill for legacy plaintext sensitive JSONB columns; caller supplies AES-256-GCM envelopes.';
