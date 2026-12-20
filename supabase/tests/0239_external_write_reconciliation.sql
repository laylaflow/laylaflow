-- Migration 0239: exact node-execution binding for safe external-write reconciliation.
begin;
do $$
declare
  has_column boolean;
  six_arg_exists boolean;
begin
  select exists(select 1 from information_schema.columns
    where table_schema='public' and table_name='external_write_ledger' and column_name='node_execution_id')
    into has_column;
  if not has_column then raise exception 'external_write_ledger.node_execution_id missing'; end if;

  select exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='claim_external_write' and p.pronargs=6)
    into six_arg_exists;
  if not six_arg_exists then raise exception 'six-argument claim_external_write missing'; end if;

  if not has_function_privilege('service_role','public.claim_external_write(text,text,text,text,text,text)','EXECUTE') then
    raise exception 'service_role cannot execute six-argument claim';
  end if;
  if has_function_privilege('authenticated','public.claim_external_write(text,text,text,text,text,text)','EXECUTE')
    or has_function_privilege('anon','public.claim_external_write(text,text,text,text,text,text)','EXECUTE') then
    raise exception 'browser role can execute six-argument claim';
  end if;
end;
$$;
rollback;
