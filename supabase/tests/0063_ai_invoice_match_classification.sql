-- Run against a disposable local Supabase/PostgreSQL database after all migrations.
-- Verifies exact, unmatched and ambiguous invoice-line attribution and net billing totals.
begin;
do $$
declare
  v_org text := 'test-ai-invoice-v2-' || replace(gen_random_uuid()::text, '-', '');
  v_row record;
begin
  insert into public.organizations(id,name,slug) values(v_org,'AI invoice classification test',v_org);
  insert into public.ai_budget_reservations(
    run_id,org_id,reserved_tokens,actual_tokens,status,created_at,provider,model,
    input_tokens,output_tokens,estimated_cost_microusd,pricing_catalog_version,cost_status,finalized_at,provider_request_ids
  ) values
    ('v2-exact-'||v_org,v_org,100,100,'completed','2026-10-10T12:00:00Z','openai','gpt-4o-mini',80,20,100,'test-v1','priced','2026-10-10T12:00:01Z',array['req-exact']::text[]),
    ('v2-ambiguous-a-'||v_org,v_org,100,100,'completed','2026-10-11T12:00:00Z','openai','gpt-4o-mini',80,20,100,'test-v1','priced','2026-10-11T12:00:01Z',array['req-ambiguous']::text[]),
    ('v2-ambiguous-b-'||v_org,v_org,100,100,'completed','2026-10-11T12:01:00Z','openai','gpt-4o-mini',80,20,100,'test-v1','priced','2026-10-11T12:01:01Z',array['req-ambiguous']::text[]);
  perform public.import_ai_provider_invoice_lines(v_org,null,jsonb_build_array(
    jsonb_build_object('provider','openai','invoice_id','inv-v2','line_item_id','exact','request_id','req-exact','period_start','2026-10-01T00:00:00Z','period_end','2026-11-01T00:00:00Z','currency','USD','amount_microusd','1000000'),
    jsonb_build_object('provider','openai','invoice_id','inv-v2','line_item_id','unmatched','request_id','req-not-found','period_start','2026-10-01T00:00:00Z','period_end','2026-11-01T00:00:00Z','currency','USD','amount_microusd','200000'),
    jsonb_build_object('provider','openai','invoice_id','inv-v2','line_item_id','ambiguous','request_id','req-ambiguous','period_start','2026-10-01T00:00:00Z','period_end','2026-11-01T00:00:00Z','currency','USD','amount_microusd','300000'),
    jsonb_build_object('provider','openai','invoice_id','inv-v2','line_item_id','credit','period_start','2026-10-01T00:00:00Z','period_end','2026-11-01T00:00:00Z','currency','USD','amount_microusd','-50000','billing_category','credit')
  ));
  select * into v_row from public.get_ai_invoice_request_reconciliation_v2(v_org);
  if v_row.matched_actual_microusd::numeric <> 1000000
    or v_row.unmatched_actual_microusd::numeric <> 150000
    or v_row.ambiguous_actual_microusd::numeric <> 300000
    or v_row.unallocated_actual_microusd::numeric <> 450000
    or v_row.matched_request_lines <> 1
    or v_row.unmatched_request_lines <> 2
    or v_row.ambiguous_request_lines <> 1 then
    raise exception 'v2 invoice classification mismatch: matched %, unmatched %, ambiguous %, unallocated %, lines %/%/%',
      v_row.matched_actual_microusd,v_row.unmatched_actual_microusd,v_row.ambiguous_actual_microusd,
      v_row.unallocated_actual_microusd,v_row.matched_request_lines,v_row.unmatched_request_lines,v_row.ambiguous_request_lines;
  end if;
  if v_row.actual_cost_microusd::numeric <> 1450000 then
    raise exception 'signed credits must be included once in actual total, got %',v_row.actual_cost_microusd;
  end if;
end $$;
rollback;
