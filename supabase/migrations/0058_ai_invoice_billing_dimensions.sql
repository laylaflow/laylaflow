-- Preserve provider-specific billing dimensions in normalized invoice facts.
-- This supports explicit usage tiers, regional rates, negotiated rates, credits,
-- refunds, taxes, fees, and adjustments without pretending to parse unknown
-- provider-native CSV schemas. Real provider exports still require validation.
alter table public.ai_provider_invoice_lines
  add column billing_category text not null default 'usage',
  add column region text,
  add column tier text,
  add column rate_type text,
  add column description text,
  add column dimensions jsonb not null default '{}'::jsonb;

alter table public.ai_provider_invoice_lines
  add constraint ai_provider_invoice_billing_category_check
    check (billing_category in ('usage','credit','refund','tax','fee','adjustment','discount')),
  add constraint ai_provider_invoice_region_length_check
    check (region is null or char_length(region) <= 80),
  add constraint ai_provider_invoice_tier_length_check
    check (tier is null or char_length(tier) <= 120),
  add constraint ai_provider_invoice_rate_type_length_check
    check (rate_type is null or char_length(rate_type) <= 80),
  add constraint ai_provider_invoice_description_length_check
    check (description is null or char_length(description) <= 500),
  add constraint ai_provider_invoice_dimensions_object_check
    check (jsonb_typeof(dimensions) = 'object');

create index if not exists idx_ai_invoice_billing_dimensions
  on public.ai_provider_invoice_lines(org_id, provider, billing_category, period_start);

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
  v_request_id text;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_amount bigint;
  v_model text;
  v_usage_type text;
  v_quantity numeric;
  v_unit text;
  v_billing_category text;
  v_region text;
  v_tier text;
  v_rate_type text;
  v_description text;
  v_dimensions jsonb;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'invoice lines must be an array'; end if;
  v_count := jsonb_array_length(p_lines);
  if v_count < 1 or v_count > 5000 then raise exception 'invoice import must contain 1–5000 lines'; end if;
  if not exists (select 1 from public.organizations where id = p_org_id) then raise exception 'organization not found'; end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_billing_category := coalesce(nullif(v_line->>'billing_category',''), 'usage');
    v_region := nullif(v_line->>'region','');
    v_tier := nullif(v_line->>'tier','');
    v_rate_type := nullif(v_line->>'rate_type','');
    v_description := nullif(v_line->>'description','');
    v_dimensions := coalesce(v_line->'dimensions', '{}'::jsonb);

    if coalesce(v_line->>'provider','') !~ '^[a-z][a-z0-9_-]{1,39}$'
      or coalesce(v_line->>'invoice_id','') = '' or char_length(v_line->>'invoice_id') > 120 or v_line->>'invoice_id' ~ '[[:cntrl:]]'
      or coalesce(v_line->>'line_item_id','') = '' or char_length(v_line->>'line_item_id') > 160 or v_line->>'line_item_id' ~ '[[:cntrl:]]'
      or (coalesce(v_line->>'request_id','') <> '' and (char_length(v_line->>'request_id') > 200 or v_line->>'request_id' ~ '[[:cntrl:]]'))
      or coalesce(v_line->>'currency','') <> 'USD'
      or char_length(coalesce(v_line->>'model','')) > 200
      or char_length(coalesce(v_line->>'usage_type','')) > 200
      or char_length(coalesce(v_line->>'unit','')) > 40
      or (coalesce(v_line->>'quantity','') <> '' and ((v_line->>'quantity')::numeric < 0 or (v_line->>'quantity')::numeric > 9000000000))
      or coalesce(v_line->>'period_start','') = '' or coalesce(v_line->>'period_end','') = ''
      or (v_line->>'period_end')::timestamptz <= (v_line->>'period_start')::timestamptz
      or coalesce(v_line->>'amount_microusd','') !~ '^-?\d+$'
      or abs((v_line->>'amount_microusd')::numeric) > 1000000000000000
      or v_billing_category not in ('usage','credit','refund','tax','fee','adjustment','discount')
      or (v_region is not null and char_length(v_region) > 80)
      or (v_tier is not null and char_length(v_tier) > 120)
      or (v_rate_type is not null and char_length(v_rate_type) > 80)
      or (v_description is not null and char_length(v_description) > 500)
      -- Parentheses are required: PL/pgSQL ends an IF condition at the first THEN, including the one inside a bare CASE.
      or (case when jsonb_typeof(v_dimensions) = 'object' then (
        (select count(*) from jsonb_each(v_dimensions)) > 30
        or exists (
          select 1 from jsonb_each(v_dimensions) d
          where btrim(d.key) = '' or char_length(d.key) > 80
            or jsonb_typeof(d.value) not in ('string','number','boolean','null')
            or char_length(coalesce(d.value #>> '{}','')) > 300
        )
      ) else true end) then
      raise exception 'invalid invoice line';
    end if;

    v_provider := v_line->>'provider';
    v_invoice_id := v_line->>'invoice_id';
    v_line_item_id := v_line->>'line_item_id';
    v_request_id := nullif(v_line->>'request_id','');
    v_period_start := (v_line->>'period_start')::timestamptz;
    v_period_end := (v_line->>'period_end')::timestamptz;
    v_amount := (v_line->>'amount_microusd')::bigint;
    v_model := nullif(v_line->>'model','');
    v_usage_type := nullif(v_line->>'usage_type','');
    v_quantity := nullif(v_line->>'quantity','')::numeric;
    v_unit := nullif(v_line->>'unit','');

    insert into public.ai_provider_invoice_lines (
      org_id, provider, invoice_id, line_item_id, request_id, period_start, period_end, currency,
      amount_microusd, model, usage_type, quantity, unit, billing_category,
      region, tier, rate_type, description, dimensions, imported_by
    ) values (
      p_org_id, v_provider, v_invoice_id, v_line_item_id, v_request_id, v_period_start, v_period_end, 'USD',
      v_amount, v_model, v_usage_type, v_quantity, v_unit, v_billing_category,
      v_region, v_tier, v_rate_type, v_description, v_dimensions, p_imported_by
    ) on conflict (org_id, provider, invoice_id, line_item_id) do nothing;
    get diagnostics v_rows = row_count;

    if v_rows = 1 then
      v_imported := v_imported + 1;
    else
      select * into v_existing from public.ai_provider_invoice_lines
      where org_id = p_org_id and provider = v_provider
        and invoice_id = v_invoice_id and line_item_id = v_line_item_id
      for key share;
      if not found
        or v_existing.request_id is distinct from v_request_id
        or v_existing.period_start is distinct from v_period_start
        or v_existing.period_end is distinct from v_period_end
        or v_existing.currency is distinct from 'USD'
        or v_existing.amount_microusd is distinct from v_amount
        or v_existing.model is distinct from v_model
        or v_existing.usage_type is distinct from v_usage_type
        or v_existing.quantity is distinct from v_quantity
        or v_existing.unit is distinct from v_unit
        or v_existing.billing_category is distinct from v_billing_category
        or v_existing.region is distinct from v_region
        or v_existing.tier is distinct from v_tier
        or v_existing.rate_type is distinct from v_rate_type
        or v_existing.description is distinct from v_description
        or v_existing.dimensions is distinct from v_dimensions then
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

comment on column public.ai_provider_invoice_lines.billing_category is
  'Normalized provider billing class: usage, credit, refund, tax, fee, adjustment, or discount.';
comment on column public.ai_provider_invoice_lines.dimensions is
  'Bounded provider-specific primitive billing dimensions retained verbatim after normalization; never used to guess request attribution.';
