-- Run against a disposable local Supabase/PostgreSQL database after migrations.
-- This test creates only transactional fixtures and rolls them back.
begin;
do $$
declare
  v_org text := 'test-ai-invoice-' || replace(gen_random_uuid()::text, '-', '');
  v_first record;
  v_repeat record;
  v_recon record;
  v_request_recon record;
  v_large_recon record;
  v_usage_summary record;
  v_recent_usage record;
  v_lines jsonb;
begin
  insert into public.organizations (id, name, slug)
  values (v_org, 'AI invoice reconciliation test', v_org);

  v_lines := jsonb_build_array(
    jsonb_build_object('provider','openai','invoice_id','invoice-test-1','line_item_id','usage-1','request_id','req-invoice-match-1','period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z','currency','USD','amount_microusd','1250000','model','gpt-4o-mini','usage_type','cached_input_tokens','quantity','1000000','unit','tokens','billing_category','usage','region','us-east-1','tier','batch','rate_type','negotiated','description','Cached batch input','dimensions',jsonb_build_object('cache_type','read','priority','standard')),
    jsonb_build_object('provider','openai','invoice_id','invoice-test-1','line_item_id','credit-1','period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z','currency','USD','amount_microusd','-250000','model',null,'usage_type','credit','quantity',null,'unit',null,'billing_category','credit'),
    jsonb_build_object('provider','openai','invoice_id','invoice-test-1','line_item_id','ambiguous-1','request_id','req-ambiguous-1','period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z','currency','USD','amount_microusd','50000','model','gpt-4o-mini','usage_type','input_tokens','quantity','100','unit','tokens'),
    jsonb_build_object('provider','openai','invoice_id','invoice-test-1','line_item_id','tax-1','period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z','currency','USD','amount_microusd','20000','usage_type','tax','billing_category','tax','description','Sales tax'),
    jsonb_build_object('provider','openai','invoice_id','invoice-test-1','line_item_id','fee-1','period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z','currency','USD','amount_microusd','10000','usage_type','fee','billing_category','fee','description','Platform fee'),
    jsonb_build_object('provider','openai','invoice_id','invoice-test-1','line_item_id','refund-1','period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z','currency','USD','amount_microusd','-30000','usage_type','refund','billing_category','refund','description','Usage refund'),
    jsonb_build_object('provider','openai','invoice_id','invoice-test-1','line_item_id','adjustment-1','period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z','currency','USD','amount_microusd','5000','usage_type','adjustment','billing_category','adjustment','description','Billing adjustment'),
    jsonb_build_object('provider','openai','invoice_id','invoice-test-1','line_item_id','discount-1','period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z','currency','USD','amount_microusd','-10000','usage_type','discount','billing_category','discount','description','Volume discount')
  );

  select * into v_first from public.import_ai_provider_invoice_lines(v_org, null, v_lines);
  if v_first.imported_count <> 8 or v_first.duplicate_count <> 0 then
    raise exception 'first invoice import expected 8 inserted/0 duplicate, got %/%', v_first.imported_count, v_first.duplicate_count;
  end if;
  select * into v_repeat from public.import_ai_provider_invoice_lines(v_org, null, v_lines);
  if v_repeat.imported_count <> 0 or v_repeat.duplicate_count <> 8 then
    raise exception 'repeat invoice import expected 0 inserted/8 duplicate, got %/%', v_repeat.imported_count, v_repeat.duplicate_count;
  end if;
  if (select count(*) from public.ai_provider_invoice_lines where org_id = v_org) <> 8 then
    raise exception 'idempotent import must leave exactly eight invoice lines';
  end if;
  if not exists (
    select 1 from public.ai_provider_invoice_lines
    where org_id = v_org and line_item_id = 'usage-1'
      and billing_category = 'usage' and region = 'us-east-1'
      and tier = 'batch' and rate_type = 'negotiated'
      and dimensions->>'cache_type' = 'read'
  ) then
    raise exception 'provider billing tier, region, negotiated rate, and dimensions were not persisted';
  end if;
  if not exists (
    select 1 from public.ai_provider_invoice_lines
    where org_id = v_org and line_item_id = 'credit-1' and billing_category = 'credit'
  ) then
    raise exception 'credit billing category was not persisted';
  end if;
  if (select count(*) from public.ai_provider_invoice_lines where org_id = v_org and billing_category in ('tax','fee')) <> 2 then
    raise exception 'tax and fee invoice line categories were not persisted';
  end if;
  if (select count(*) from public.ai_provider_invoice_lines where org_id = v_org and billing_category in ('refund','adjustment','discount')) <> 3 then
    raise exception 'refund, adjustment, and discount invoice line categories were not persisted';
  end if;
  begin
    perform public.import_ai_provider_invoice_lines(v_org, null, jsonb_build_array(
      jsonb_build_object('provider','openai','invoice_id','invoice-test-1','line_item_id','usage-1','request_id','req-invoice-match-1','period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z','currency','USD','amount_microusd','1250000','model','gpt-4o-mini','usage_type','cached_input_tokens','quantity','1000000','unit','tokens','billing_category','usage','region','us-east-1','tier','priority','rate_type','negotiated','description','Cached batch input','dimensions',jsonb_build_object('cache_type','read','priority','standard'))
    ));
    raise exception 'reusing an invoice line ID with a different tier must fail';
  exception when others then
    if sqlerrm not like 'invoice line identity conflict%' then raise; end if;
  end;

  begin
    perform public.import_ai_provider_invoice_lines(v_org, null, jsonb_build_array(
      jsonb_build_object(
        'provider','openai','invoice_id',('invoice-' || chr(10) || 'forged'),'line_item_id','line-control',
        'period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z',
        'currency','USD','amount_microusd','100'
      )
    ));
    raise exception 'invoice identity containing a control character was accepted';
  exception when others then
    if sqlerrm <> 'invalid invoice line' then raise; end if;
  end;

  begin
    perform public.import_ai_provider_invoice_lines(v_org, null, jsonb_build_array(
      jsonb_build_object(
        'provider','openai','invoice_id','invoice-control','line_item_id',('line-' || chr(9) || 'forged'),
        'period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z',
        'currency','USD','amount_microusd','100'
      )
    ));
    raise exception 'line item identity containing a control character was accepted';
  exception when others then
    if sqlerrm <> 'invalid invoice line' then raise; end if;
  end;

  begin
    perform public.import_ai_provider_invoice_lines(v_org, null, jsonb_build_array(
      jsonb_build_object(
        'provider','openai','invoice_id','invoice-request-control','line_item_id','line-request-control',
        'request_id',('request-' || chr(10) || 'forged'),
        'period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z',
        'currency','USD','amount_microusd','100'
      )
    ));
    raise exception 'request ID containing a control character was accepted';
  exception when others then
    if sqlerrm <> 'invalid invoice line' then raise; end if;
  end;

  begin
    perform public.import_ai_provider_invoice_lines(v_org, null, jsonb_build_array(
      jsonb_build_object(
        'provider','openai','invoice_id','invoice-space-dimension','line_item_id','space-key',
        'period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z',
        'currency','USD','amount_microusd','100','dimensions',jsonb_build_object('   ', 1)
      )
    ));
    raise exception 'whitespace-only provider dimension key was accepted';
  exception when others then
    if sqlerrm <> 'invalid invoice line' then raise; end if;
  end;

  begin
    perform public.import_ai_provider_invoice_lines(v_org, null, jsonb_build_array(
      jsonb_build_object(
        'provider','openai','invoice_id','invoice-invalid-dimension','line_item_id','empty-key',
        'period_start','2026-10-01T00:00:00.000Z','period_end','2026-11-01T00:00:00.000Z',
        'currency','USD','amount_microusd','100','dimensions',jsonb_build_object('', 1)
      )
    ));
    raise exception 'empty provider dimension key was accepted';
  exception when others then
    if sqlerrm <> 'invalid invoice line' then raise; end if;
  end;


  insert into public.ai_budget_reservations (
    run_id, org_id, reserved_tokens, actual_tokens, status, created_at,
    provider, model, input_tokens, output_tokens, estimated_cost_microusd,
    pricing_catalog_version, cost_status, finalized_at, provider_request_ids
  ) values (
    'invoice-test-priced-' || v_org, v_org, 1000, 1000, 'completed',
    '2026-10-15T12:00:00Z', 'openai', 'gpt-4o-mini', 800, 200, 750,
    'test-pricing-version', 'priced', '2026-10-15T12:00:01Z', array['req-invoice-match-1']::text[]
  );
  -- Two reservations deliberately claim the same provider request ID. The
  -- invoice line must remain unallocated rather than guessing which run paid it.
  insert into public.ai_budget_reservations (
    run_id, org_id, reserved_tokens, actual_tokens, status, created_at,
    provider, model, input_tokens, output_tokens, estimated_cost_microusd,
    pricing_catalog_version, cost_status, finalized_at, provider_request_ids
  ) values
    ('invoice-test-ambiguous-a-' || v_org, v_org, 100, 100, 'completed',
     '2026-10-17T12:00:00Z', 'openai', 'gpt-4o-mini', 80, 20, 75,
     'test-pricing-version', 'priced', '2026-10-17T12:00:01Z', array['req-ambiguous-1']::text[]),
    ('invoice-test-ambiguous-b-' || v_org, v_org, 100, 100, 'completed',
     '2026-10-17T12:01:00Z', 'openai', 'gpt-4o-mini', 80, 20, 75,
     'test-pricing-version', 'priced', '2026-10-17T12:01:01Z', array['req-ambiguous-1']::text[]);
  insert into public.ai_budget_reservations (
    run_id, org_id, reserved_tokens, actual_tokens, status, created_at,
    provider, model, cost_status, finalized_at
  ) values (
    'invoice-test-unpriced-' || v_org, v_org, 500, 500, 'completed',
    '2026-10-16T12:00:00Z', 'openai', 'unknown-model', 'unpriced_model', '2026-10-16T12:00:01Z'
  );

  select * into v_recon from public.get_ai_invoice_reconciliation(v_org);
  if v_recon.actual_cost_microusd::numeric <> 1045000 then
    raise exception 'actual invoice sum should include credits, taxes, fees, and ambiguous charges and equal 1045000 micro-USD, got %', v_recon.actual_cost_microusd;
  end if;
  if v_recon.estimated_cost_microusd::numeric <> 900 then
    raise exception 'catalog estimate should remain separate from invoice actuals, got %', v_recon.estimated_cost_microusd;
  end if;
  if v_recon.variance_microusd::numeric <> 1044100 then
    raise exception 'variance expected 1044100 micro-USD, got %', v_recon.variance_microusd;
  end if;
  if v_recon.unpriced_runs <> 1 then
    raise exception 'expected exactly one unpriced run, got %', v_recon.unpriced_runs;
  end if;

  select * into v_request_recon from public.get_ai_invoice_request_reconciliation(v_org);
  if v_request_recon.matched_actual_microusd::numeric <> 1250000
    or v_request_recon.unallocated_actual_microusd::numeric <> -205000
    or v_request_recon.matched_request_lines <> 1
    or v_request_recon.unallocated_request_lines <> 7 then
    raise exception 'request allocation expected 1250000 matched / -205000 unallocated (credits, refunds, adjustments, discounts, taxes, fees, and ambiguous request), got % / % across % / % lines',
      v_request_recon.matched_actual_microusd, v_request_recon.unallocated_actual_microusd,
      v_request_recon.matched_request_lines, v_request_recon.unallocated_request_lines;
  end if;
  if v_request_recon.matched_estimated_microusd::numeric <> 750
    or v_request_recon.unmatched_estimated_microusd::numeric <> 150 then
    raise exception 'only the uniquely matched run estimate should be allocated; ambiguous run estimates remain unmatched, got % / %',
      v_request_recon.matched_estimated_microusd, v_request_recon.unmatched_estimated_microusd;
  end if;
  if exists (select 1 from public.ai_provider_invoice_lines where org_id <> v_org and invoice_id = 'invoice-test-1') then
    raise exception 'invoice records must be tenant scoped';
  end if;

  -- A valid aggregate can exceed bigint even when every individual line is bounded.
  -- Numeric aggregation must preserve the total instead of overflowing.
  insert into public.ai_provider_invoice_lines (
    org_id, provider, invoice_id, line_item_id, period_start, period_end, currency, amount_microusd
  )
  select v_org, 'test_gateway', 'large-invoice', 'line-' || n,
    '2026-10-01T00:00:00Z'::timestamptz, '2026-11-01T00:00:00Z'::timestamptz,
    'USD', 1000000000000000::bigint
  from generate_series(1, 10000) as n;

  select * into v_large_recon
  from public.get_ai_invoice_reconciliation(v_org)
  where provider = 'test_gateway';
  if v_large_recon.actual_cost_microusd::numeric <> 10000000000000000000::numeric then
    raise exception 'large invoice aggregate must remain exact beyond bigint: %', v_large_recon.actual_cost_microusd;
  end if;

  -- PostgREST must return per-run and aggregate costs as text, never JSON numbers.
  insert into public.ai_budget_reservations (
    run_id, org_id, reserved_tokens, actual_tokens, status, created_at,
    provider, model, input_tokens, output_tokens, estimated_cost_microusd,
    pricing_catalog_version, cost_status, finalized_at
  ) values (
    'invoice-test-large-cost-' || v_org, v_org, 1, 1, 'completed', now(),
    'openai', 'test-large-cost', 1, 0, 9007199254740993::bigint,
    'test-pricing-version', 'priced', now()
  );
  select * into v_usage_summary from public.get_ai_budget_usage(v_org);
  if v_usage_summary.estimated_cost_microusd <> '9007199254740993' then
    raise exception 'usage summary must preserve exact micro-USD as text: %', v_usage_summary.estimated_cost_microusd;
  end if;
  select * into v_recent_usage
  from public.get_ai_budget_recent_usage(v_org, date_trunc('day', now() at time zone 'utc') at time zone 'utc')
  where run_id = 'invoice-test-large-cost-' || v_org;
  if v_recent_usage.estimated_cost_microusd <> '9007199254740993' then
    raise exception 'recent usage must preserve exact micro-USD as text: %', v_recent_usage.estimated_cost_microusd;
  end if;
end $$;
rollback;
