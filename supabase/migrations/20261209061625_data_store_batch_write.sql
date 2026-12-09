-- 20261209061625_data_store_batch_write.sql
-- Atomic multi-row writes for the Data Stores API. The per-store advisory lock
-- serializes batch writes with the existing single-row writer. The exception
-- block creates a subtransaction: any failed row rolls back every prior row
-- in this batch, including expiry cleanup performed by data_store_write.

create or replace function public.data_store_write_batch(
  p_store_id text,
  p_rows jsonb,
  p_max_rows integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_entry jsonb;
  v_result jsonb;
  v_failure jsonb := null;
  v_rows jsonb := '[]'::jsonb;
  v_key text;
begin
  if p_store_id is null or length(p_store_id) < 1
     or jsonb_typeof(p_rows) is distinct from 'array'
     or jsonb_array_length(p_rows) < 1
     or jsonb_array_length(p_rows) > 100 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_BATCH');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_store_id, 776433));

  begin
    for v_entry in select value from jsonb_array_elements(p_rows)
    loop
      if jsonb_typeof(v_entry) <> 'object'
         or jsonb_typeof(v_entry -> 'key') is distinct from 'string'
         or not (v_entry ? 'value') then
        v_failure := jsonb_build_object('ok', false, 'code', 'INVALID_BATCH');
        raise exception 'invalid data store batch row';
      end if;

      v_key := btrim(v_entry ->> 'key');
      if length(v_key) < 1 or length(v_key) > 200
         or octet_length((v_entry -> 'value')::text) > 32768 then
        v_failure := jsonb_build_object('ok', false, 'code', 'INVALID_BATCH');
        raise exception 'invalid data store batch row';
      end if;

      v_result := public.data_store_write(
        p_store_id,
        v_key,
        v_entry -> 'value',
        least(greatest(coalesce(p_max_rows, 5000), 1), 5000)
      );

      if coalesce((v_result ->> 'ok')::boolean, false) is not true then
        v_failure := v_result;
        raise exception 'data store batch row write failed';
      end if;

      v_rows := v_rows || jsonb_build_array(v_result -> 'row');
    end loop;
  exception when others then
    return coalesce(v_failure, jsonb_build_object('ok', false, 'code', 'STORE_WRITE_FAILED'));
  end;

  return jsonb_build_object('ok', true, 'rows', v_rows);
end;
$$;

revoke all on function public.data_store_write_batch(text, jsonb, integer) from public, anon, authenticated;
grant execute on function public.data_store_write_batch(text, jsonb, integer) to service_role;
