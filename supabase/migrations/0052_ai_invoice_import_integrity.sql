-- Invoice line imports are append-only facts. Re-importing an identical line is
-- idempotent; reusing its identity for different billing data is a hard conflict.
create or replace function public.import_ai_provider_invoice_lines(p_org_id text, p_imported_by uuid, p_lines jsonb)
returns table(imported_count integer, duplicate_count integer)
language plpgsql security definer set search_path = public
as $$
declare
  v_line jsonb;
  v_imported integer := 0;
  v_duplicates integer := 0;
  v_count integer := 0;
  v_rows integer;
  v_existing public.ai_provider_invoice_lines%rowtype;
  v_provider text;
  v_invoice_id text;
  v_line_item_id text;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_amount bigint;
  v_model text;
  v_usage_type text;
  v_quantity numeric;
  v_unit text;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'invoice lines must be an array'; end if;
  v_count := jsonb_array_length(p_lines);
  if v_count < 1 or v_count > 5000 then raise exception 'invoice import must contain 1–5000 lines'; end if;
  if not exists (select 1 from public.organizations where id = p_org_id) then raise exception 'organization not found'; end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    if coalesce(v_line->>'provider','') !~ '^[a-z][a-z0-9_-]{1,39}$'
      or coalesce(v_line->>'invoice_id','') = '' or char_length(v_line->>'invoice_id') > 120
      or coalesce(v_line->>'line_item_id','') = '' or char_length(v_line->>'line_item_id') > 160
      or coalesce(v_line->>'currency','') <> 'USD'
      or char_length(coalesce(v_line->>'model','')) > 200
      or char_length(coalesce(v_line->>'usage_type','')) > 200
      or char_length(coalesce(v_line->>'unit','')) > 40
      or (coalesce(v_line->>'quantity','') <> '' and ((v_line->>'quantity')::numeric < 0 or (v_line->>'quantity')::numeric > 9000000000))
      or coalesce(v_line->>'period_start','') = '' or coalesce(v_line->>'period_end','') = ''
      or (v_line->>'period_end')::timestamptz <= (v_line->>'period_start')::timestamptz
      or coalesce(v_line->>'amount_microusd','') !~ '^-?\d+$'
      or abs((v_line->>'amount_microusd')::numeric) > 1000000000000000 then
      raise exception 'invalid invoice line';
    end if;

    v_provider := v_line->>'provider';
    v_invoice_id := v_line->>'invoice_id';
    v_line_item_id := v_line->>'line_item_id';
    v_period_start := (v_line->>'period_start')::timestamptz;
    v_period_end := (v_line->>'period_end')::timestamptz;
    v_amount := (v_line->>'amount_microusd')::bigint;
    v_model := nullif(v_line->>'model','');
    v_usage_type := nullif(v_line->>'usage_type','');
    v_quantity := nullif(v_line->>'quantity','')::numeric;
    v_unit := nullif(v_line->>'unit','');

    insert into public.ai_provider_invoice_lines (
      org_id, provider, invoice_id, line_item_id, period_start, period_end, currency,
      amount_microusd, model, usage_type, quantity, unit, imported_by
    ) values (
      p_org_id, v_provider, v_invoice_id, v_line_item_id, v_period_start, v_period_end, 'USD',
      v_amount, v_model, v_usage_type, v_quantity, v_unit, p_imported_by
    ) on conflict (org_id, provider, invoice_id, line_item_id) do nothing;
    get diagnostics v_rows = row_count;

    if v_rows = 1 then
      v_imported := v_imported + 1;
    else
      -- Compare after the conflict so concurrent identical imports remain safe.
      select * into v_existing from public.ai_provider_invoice_lines
      where org_id = p_org_id and provider = v_provider
        and invoice_id = v_invoice_id and line_item_id = v_line_item_id
      for key share;
      if not found
        or v_existing.period_start is distinct from v_period_start
        or v_existing.period_end is distinct from v_period_end
        or v_existing.currency is distinct from 'USD'
        or v_existing.amount_microusd is distinct from v_amount
        or v_existing.model is distinct from v_model
        or v_existing.usage_type is distinct from v_usage_type
        or v_existing.quantity is distinct from v_quantity
        or v_existing.unit is distinct from v_unit then
        raise exception 'invoice line identity conflict for provider %, invoice %, line %; use a new line item ID or a credit/adjustment line', v_provider, v_invoice_id, v_line_item_id;
      end if;
      v_duplicates := v_duplicates + 1;
    end if;
  end loop;

  return query select v_imported, v_duplicates;
end;
$$;
revoke all on function public.import_ai_provider_invoice_lines(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.import_ai_provider_invoice_lines(text, uuid, jsonb) to service_role;

create or replace function public.prevent_ai_invoice_line_mutation()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'provider invoice lines are append-only; import a credit or adjustment line instead';
end;
$$;
revoke all on function public.prevent_ai_invoice_line_mutation() from public, anon, authenticated;
drop trigger if exists trg_ai_provider_invoice_lines_append_only on public.ai_provider_invoice_lines;
drop trigger if exists trg_ai_provider_invoice_lines_immutable on public.ai_provider_invoice_lines;
create trigger trg_ai_provider_invoice_lines_immutable
before update on public.ai_provider_invoice_lines
for each row execute function public.prevent_ai_invoice_line_mutation();

comment on function public.import_ai_provider_invoice_lines(text, uuid, jsonb) is
  'Atomic idempotent invoice import. Identical duplicates are counted; conflicting reuse of a line identity aborts the transaction.';
comment on trigger trg_ai_provider_invoice_lines_immutable on public.ai_provider_invoice_lines is
  'Invoice source rows cannot be edited; corrections must be represented as separate credit or adjustment lines. Organization deletion still cascades through its foreign key.';
