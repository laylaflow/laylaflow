import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { AI_INVOICE_CSV_TEMPLATE, parseAiInvoiceCsv } from '@/lib/ai-invoice-csv'
import { mapAnthropicCostReportRows, mapAwsBedrockCostUsageReportCsv, mapOpenAiCostApiReport, mapOpenAiCostExportCsv, mapOpenAiCostExportRows, validateProviderExportTotal } from '@/lib/ai-provider-export-mappers'
import { estimateAiCostMicrousd } from '@/services/ai-pricing'
import { extractAiUsageDetails } from '@/services/ai-budget'

const root = process.cwd()
const header = 'provider,invoice_id,line_item_id,period_start,period_end,currency,amount_usd,model,usage_type,quantity,unit\n'

describe('provider invoice reconciliation', () => {
  test('the downloadable normalized invoice template is valid CSV with parseable dimensions', () => {
    const parsed = parseAiInvoiceCsv(AI_INVOICE_CSV_TEMPLATE)
    expect(parsed.errors).toEqual([])
    expect(parsed.lines[0].dimensions).toEqual({ cache: 'none' })
    expect(parsed.lines[0].tier).toBe('batch')
  })

  test('rejects calendar year zero and out-of-range ISO timezone offsets before database import', () => {
    const yearZero = parseAiInvoiceCsv(
      header + 'openai,inv_bad_year,line_1,0000-01-01,0000-02-01,USD,1.00,model,usage,1,tokens\n',
    )
    expect(yearZero.lines).toEqual([])
    expect(yearZero.errors.join(' ')).toContain('period_start/period_end must be valid')

    const offsetPastMaximum = parseAiInvoiceCsv(
      'provider,invoice_id,line_item_id,period_start,period_end,currency,amount_usd\n' +
      'openai,inv_bad_offset,line_1,2026-10-01T00:00:00+14:01,2026-11-01T00:00:00+14:01,USD,1.00\n',
    )
    expect(offsetPastMaximum.lines).toEqual([])
    expect(offsetPastMaximum.errors.join(' ')).toContain('period_start/period_end must be valid')

    const maximumOffset = parseAiInvoiceCsv(
      'provider,invoice_id,line_item_id,period_start,period_end,currency,amount_usd\n' +
      'openai,inv_valid_offset,line_1,2026-10-01T00:00:00+14:00,2026-11-01T00:00:00+14:00,USD,1.00\n',
    )
    expect(maximumOffset.errors).toEqual([])
    expect(maximumOffset.lines).toHaveLength(1)
  })

  test('parses USD to exact integer micro-dollars and accepts credits', () => {
    const parsed = parseAiInvoiceCsv(header + 'openai,inv_1,line_1,2026-10-01,2026-11-01,USD,12.340001,gpt-4o-mini,input_tokens,1000000,tokens\nopenai,inv_1,line_2,2026-10-01,2026-11-01,USD,-1.250000,gpt-4o-mini,credit,,\n')
    expect(parsed.errors).toEqual([])
    expect(parsed.lines.map(line => line.amount_microusd)).toEqual([12340001, -1250000])
  })

  test('parses optional request IDs without weakening required-column validation', () => {
    const parsed = parseAiInvoiceCsv('provider,invoice_id,line_item_id,request_id,period_start,period_end,currency,amount_usd\nopenai,inv_1,line_1,req_abc,2026-10-01,2026-11-01,USD,1.00\n')
    expect(parsed.errors).toEqual([])
    expect(parsed.lines[0].request_id).toBe('req_abc')
    const legacy = parseAiInvoiceCsv(header + 'openai,inv_1,line_2,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens\n')
    expect(legacy.errors).toEqual([])
    expect(legacy.lines[0].request_id).toBeNull()
  })

  test('rejects whitespace-only provider dimension keys', () => {
    const whitespaceKey = JSON.stringify({ ' ': 1 }).replaceAll('"', '""')
    const parsed = parseAiInvoiceCsv(
      header.trimEnd() + ',dimensions\n' + `openai,inv_1,line_1,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens,"${whitespaceKey}"\n`,
    )
    expect(parsed.lines).toEqual([])
    expect(parsed.errors.join(' ')).toContain('dimensions must contain')
  })

  test('rejects control characters in invoice and line identity fields', () => {
    const invoiceId = parseAiInvoiceCsv(header + 'openai,"inv\nforged",line_1,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens\n')
    expect(invoiceId.lines).toEqual([])
    expect(invoiceId.errors.join(' ')).toContain('invoice_id must contain')

    const lineItemId = parseAiInvoiceCsv(header + 'openai,inv_1,"line\tforged",2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens\n')
    expect(lineItemId.lines).toEqual([])
    expect(lineItemId.errors.join(' ')).toContain('line_item_id must contain')
  })

  test('rejects control characters in provider request IDs before database import', () => {
    const parsed = parseAiInvoiceCsv(
      'provider,invoice_id,line_item_id,request_id,period_start,period_end,currency,amount_usd\n' +
      'openai,inv_1,line_1,"request\nforged",2026-10-01,2026-11-01,USD,1.00\n',
    )
    expect(parsed.lines).toEqual([])
    expect(parsed.errors.join(' ')).toContain('request_id must be at most 200 characters and contain no control characters')
  })

  test('rejects the whole file if a line is invalid or duplicated', () => {
    const parsed = parseAiInvoiceCsv(header + 'openai,inv_1,line_1,2026-10-01,2026-11-01,EUR,1.00,model,usage,1,tokens\n')
    expect(parsed.lines).toEqual([])
    expect(parsed.errors.join(' ')).toContain('Only USD')
    const duplicate = parseAiInvoiceCsv(header + 'openai,inv_1,line_1,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens\nopenai,inv_1,line_1,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens\n')
    expect(duplicate.lines).toEqual([])
    expect(duplicate.errors.join(' ')).toContain('duplicate provider/invoice_id/line_item_id')
  })

  test('retains provider billing tiers, regions, negotiated rates, credits, taxes, and fees', () => {
    const extendedHeader = 'provider,invoice_id,line_item_id,request_id,period_start,period_end,currency,amount_usd,model,usage_type,quantity,unit,billing_category,region,tier,rate_type,description,dimensions\n'
    const parsed = parseAiInvoiceCsv(
      extendedHeader +
      'openai,inv_2,line_usage,req_usage,2026-10-01,2026-11-01,USD,2.500000,gpt-4o-mini,cached_input_tokens,500000,tokens,usage,us-east-1,batch,negotiated,Cached batch input,"{""cache_type"":""read"",""region_code"":""us-east-1""}"\n' +
      'openai,inv_2,line_tax,,2026-10-01,2026-11-01,USD,0.200000,,,,,tax,,,,Sales tax,{}\n' +
      'openai,inv_2,line_fee,,2026-10-01,2026-11-01,USD,0.100000,,,,,fee,,,,Platform fee,{}\n' +
      'openai,inv_2,line_credit,,2026-10-01,2026-11-01,USD,-0.500000,,,,,credit,,,,Service credit,{}\n' +
      'openai,inv_2,line_refund,,2026-10-01,2026-11-01,USD,-0.250000,,,,,refund,,,,Usage refund,{}\n' +
      'openai,inv_2,line_adjustment,,2026-10-01,2026-11-01,USD,0.050000,,,,,adjustment,,,,Billing adjustment,{}\n' +
      'openai,inv_2,line_discount,,2026-10-01,2026-11-01,USD,-0.100000,,,,,discount,,,,Volume discount,{}\n',
    )
    expect(parsed.errors).toEqual([])
    expect(parsed.lines[0]).toMatchObject({
      billing_category: 'usage',
      region: 'us-east-1',
      tier: 'batch',
      rate_type: 'negotiated',
      description: 'Cached batch input',
      dimensions: { cache_type: 'read', region_code: 'us-east-1' },
    })
    expect(parsed.lines.map(line => line.billing_category)).toEqual(['usage', 'tax', 'fee', 'credit', 'refund', 'adjustment', 'discount'])
    expect(parsed.lines.map(line => line.amount_microusd)).toEqual([2500000, 200000, 100000, -500000, -250000, 50000, -100000])
  })

  test('rejects unbounded or non-primitive provider billing dimensions', () => {
    const extendedHeader = header.trimEnd() + ',dimensions\n'
    const nested = parseAiInvoiceCsv(extendedHeader + 'openai,inv_3,line_1,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens,"{""nested"":{""unsafe"":true}}"\n')
    expect(nested.lines).toEqual([])
    expect(nested.errors.join(' ')).toContain('primitive values')

    const emptyKeyDimensions = JSON.stringify({ '': 1 }).replaceAll('"', '""')
    const emptyKey = parseAiInvoiceCsv(
      extendedHeader + `openai,inv_3,line_2,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens,"${emptyKeyDimensions}"\n`,
    )
    expect(emptyKey.lines).toEqual([])
    expect(emptyKey.errors.join(' ')).toContain('primitive values')

    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0058_ai_invoice_billing_dimensions.sql'), 'utf8')
    expect(migration).toContain("where btrim(d.key) = ''")
  })

  test('makes imported invoice facts append-only and rejects conflicting idempotency keys', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0052_ai_invoice_import_integrity.sql'), 'utf8')
    expect(migration).toContain('invoice line identity conflict')
    expect(migration).toContain('v_existing.amount_microusd is distinct from v_amount')
    expect(migration).toContain('v_existing.period_start is distinct from v_period_start')
    expect(migration).toContain('on conflict (org_id, provider, invoice_id, line_item_id) do nothing')
    expect(migration).toContain('before update on public.ai_provider_invoice_lines')
    expect(migration).toContain('import a credit or adjustment line instead')
    expect(migration).toContain('grant execute on function public.import_ai_provider_invoice_lines(text, uuid, jsonb) to service_role')
  })

  test('stores normalized billing dimensions and includes them in import idempotency checks', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0058_ai_invoice_billing_dimensions.sql'), 'utf8')
    for (const column of ['billing_category', 'region', 'tier', 'rate_type', 'description', 'dimensions']) {
      expect(migration).toContain(`add column ${column}`)
      expect(migration).toContain(`v_existing.${column} is distinct from v_${column === 'billing_category' ? 'billing_category' : column}`)
    }
    expect(migration).toContain("'tax','fee','adjustment','discount'")
    expect(migration).toContain('jsonb_typeof(v_dimensions)')
  })

  test('adds exact request attribution and conservative allocation to the new migration', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0055_ai_provider_request_reconciliation.sql'), 'utf8')
    expect(migration).toContain('provider_request_ids text[]')
    expect(migration).toContain('request_id text')
    expect(migration).toContain('v_existing.request_id is distinct from v_request_id')
    expect(migration).toContain('match_count=1')
    expect(migration).toContain('match_count<>1')
    const classification = fs.readFileSync(path.join(root, 'supabase/migrations/0060_ai_invoice_match_classification.sql'), 'utf8')
    expect(classification).toContain('match_count=0')
    expect(classification).toContain('match_count>1')
    expect(classification).toContain('unmatched_actual_microusd')
    expect(classification).toContain('ambiguous_actual_microusd')
    // The v2 reconciliation function is defined by the classification migration (0060), not 0055.
    expect(classification).toContain('get_ai_invoice_request_reconciliation_v2')
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/governance/invoices/route.ts'), 'utf8')
    expect(route).toContain('get_ai_invoice_request_reconciliation_v2')
    expect(route).toContain('unallocatedActualMicrousd')
    expect(route).toContain('unmatchedActualMicrousd')
    expect(route).toContain('ambiguousActualMicrousd')
    const postHandler = route.slice(route.indexOf('async POST'))
    expect(postHandler).toContain("get_ai_invoice_request_reconciliation_v2")
    expect(postHandler).not.toContain("get_ai_invoice_reconciliation")
  })

  test('keeps actual invoice amounts separate from per-run estimates and protects tenant scope', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0043_ai_provider_invoice_reconciliation.sql'), 'utf8')
    expect(migration).toContain('public.ai_provider_invoice_lines')
    expect(migration).toContain('unique (org_id, provider, invoice_id, line_item_id)')
    expect(migration).toContain('public.import_ai_provider_invoice_lines')
    expect(migration).toContain('public.get_ai_invoice_reconciliation')
    expect(migration).toContain('on conflict (org_id, provider, invoice_id, line_item_id) do nothing')
    expect(migration).toContain('revoke all on public.ai_provider_invoice_lines from anon, authenticated')
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/governance/invoices/route.ts'), 'utf8')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain('p_org_id: ctx.orgId')
    const ui = fs.readFileSync(path.join(root, 'src/components/settings/ai-governance-page.tsx'), 'utf8')
    expect(ui).toContain('Provider invoice reconciliation')
    expect(ui).toContain('Actual billed (USD)')
    expect(ui).toContain('Variance (USD)')
  })
})


  test('maps OpenAI native cost CSV as aggregate lines without inventing request IDs', () => {
    const mapped = mapOpenAiCostExportCsv(
      'start_time,end_time,line_item,amount,project_id\n2026-10-01T00:00:00Z,2026-10-02T00:00:00Z, gpt-4o-mini input,1.250000,proj_1\n',
      'openai-invoice-oct', '2026-10-01', '2026-11-01',
    )
    expect(mapped.errors).toEqual([])
    expect(mapped.lines).toHaveLength(1)
    expect(mapped.lines[0]).toMatchObject({provider:'openai',amount_microusd:1250000,request_id:null,model:null,dimensions:{line_item:' gpt-4o-mini input',project_id:'proj_1'}})
    expect(mapped.lines[0].period_start).toBe('2026-10-01T00:00:00.000Z')
    const invalid = mapOpenAiCostExportCsv('start_time,end_time,line_item,amount\n2026-10-01,2026-10-02,input,not-money\n','inv','2026-10-01','2026-11-01')
    expect(invalid.lines).toEqual([])
    expect(invalid.errors.join(' ')).toContain('invalid USD OpenAI cost amount')
  })

  test('keeps native aggregate invoice line identities stable when provider exports reorder rows', () => {
    const openAiRows = [
      { start_time:'2026-10-01T00:00:00Z', end_time:'2026-10-02T00:00:00Z', line_item:'input', amount:'1.250000', project_id:'proj_a' },
      { start_time:'2026-10-02T00:00:00Z', end_time:'2026-10-03T00:00:00Z', line_item:'output', amount:'0.750000', project_id:'proj_a' },
      { start_time:'2026-10-01T00:00:00Z', end_time:'2026-10-02T00:00:00Z', line_item:'input', amount:'1.250000', project_id:'proj_a' },
    ]
    const openAiFirst = mapOpenAiCostExportRows(openAiRows, 'openai-stable-id', '2026-10-01', '2026-11-01')
    const openAiReordered = mapOpenAiCostExportRows([...openAiRows].reverse(), 'openai-stable-id', '2026-10-01', '2026-11-01')
    expect(openAiFirst.errors).toEqual([])
    expect(openAiReordered.errors).toEqual([])
    expect(openAiFirst.lines.map(row => row.line_item_id).sort()).toEqual(openAiReordered.lines.map(row => row.line_item_id).sort())
    expect(new Set(openAiFirst.lines.map(row => row.line_item_id)).size).toBe(3)
    const sameDimensionsDifferentAmounts = [openAiRows[0], { ...openAiRows[2], amount:'1.300000' }]
    const amountOrderedForward = mapOpenAiCostExportRows(sameDimensionsDifferentAmounts, 'openai-amount-order', '2026-10-01', '2026-11-01')
    const amountOrderedReverse = mapOpenAiCostExportRows([...sameDimensionsDifferentAmounts].reverse(), 'openai-amount-order', '2026-10-01', '2026-11-01')
    expect(amountOrderedForward.lines.map(row => row.line_item_id).sort()).toEqual(amountOrderedReverse.lines.map(row => row.line_item_id).sort())
    const revisedOpenAiRows = [
      { ...openAiRows[0], amount:'1.300000' },
      openAiRows[1],
      openAiRows[2],
    ]
    const openAiRevised = mapOpenAiCostExportRows(revisedOpenAiRows, 'openai-stable-id', '2026-10-01', '2026-11-01')
    expect(openAiRevised.errors).toEqual([])
    // The amount is an immutable fact checked by the database, not part of the
    // fallback identity. A revised charge must conflict, not import as new spend.
    expect(openAiFirst.lines.map(row => row.line_item_id).sort()).toEqual(openAiRevised.lines.map(row => row.line_item_id).sort())

    const anthropicRows = [
      { starting_at:'2026-10-01T00:00:00Z', ending_at:'2026-10-02T00:00:00Z', group:{ model:'claude-sonnet-5-5', token_type:'input' }, cost:{ amount:'125.500000', currency:'USD' } },
      { starting_at:'2026-10-02T00:00:00Z', ending_at:'2026-10-03T00:00:00Z', group:{ model:'claude-sonnet-5-5', token_type:'output' }, cost:{ amount:'75.250000', currency:'USD' } },
    ]
    const anthropicFirst = mapAnthropicCostReportRows(anthropicRows, 'anthropic-stable-id', '2026-10-01', '2026-11-01', '2026-11-08T10:00:00Z')
    const anthropicReordered = mapAnthropicCostReportRows([...anthropicRows].reverse(), 'anthropic-stable-id', '2026-10-01', '2026-11-01', '2026-11-09T10:00:00Z')
    expect(anthropicFirst.errors).toEqual([])
    expect(anthropicReordered.errors).toEqual([])
    expect(anthropicFirst.lines.map(row => row.line_item_id).sort()).toEqual(anthropicReordered.lines.map(row => row.line_item_id).sort())
    expect(anthropicFirst.lines[0].dimensions).not.toHaveProperty('data_refreshed_at')
    expect(anthropicReordered.lines[0].dimensions).not.toHaveProperty('data_refreshed_at')

    const awsHeader = [
      'lineItem/LineItemType','lineItem/UnblendedCost','lineItem/CurrencyCode','lineItem/ProductCode',
      'bill/BillingPeriodStartDate','bill/BillingPeriodEndDate','lineItem/UsageStartDate','lineItem/UsageEndDate',
      'lineItem/UsageType','product/region','lineItem/LineItemDescription',
    ].join(',')
    const awsRows = [
      ['Usage','0.0000200000','USD','AmazonBedrock','2026-10-01','2026-11-01','2026-10-02T00:00:00Z','2026-10-02T01:00:00Z','InputTokens','us-east-1','Input token usage'],
      ['Usage','0.0000300000','USD','AmazonBedrock','2026-10-01','2026-11-01','2026-10-02T00:00:00Z','2026-10-02T01:00:00Z','OutputTokens','us-east-1','Output token usage'],
    ]
    const awsFirst = mapAwsBedrockCostUsageReportCsv([awsHeader, ...awsRows.map(row => row.join(','))].join('\n'), 'aws-stable-id', '2026-10-01', '2026-11-01')
    const awsReordered = mapAwsBedrockCostUsageReportCsv([awsHeader, ...[...awsRows].reverse().map(row => row.join(','))].join('\n'), 'aws-stable-id', '2026-10-01', '2026-11-01')
    expect(awsFirst.errors).toEqual([])
    expect(awsReordered.errors).toEqual([])
    expect(awsFirst.lines.map(row => row.line_item_id).sort()).toEqual(awsReordered.lines.map(row => row.line_item_id).sort())

    const apiReport = (rows: Array<Record<string, unknown>>) => ({
      data:[{ start_time:1790812800, end_time:1790899200, results:rows }],
    })
    const apiRows = [
      { amount:{ value:'1.000000', currency:'usd' }, line_item:'input', project_id:'proj_a' },
      { amount:{ value:'2.000000', currency:'usd' }, line_item:'output', project_id:'proj_a' },
    ]
    const apiFirst = mapOpenAiCostApiReport(apiReport(apiRows), 'openai-api-stable-id', '2026-10-01', '2026-11-01')
    const apiReordered = mapOpenAiCostApiReport(apiReport([...apiRows].reverse()), 'openai-api-stable-id', '2026-10-01', '2026-11-01')
    expect(apiFirst.errors).toEqual([])
    expect(apiReordered.errors).toEqual([])
    expect(apiFirst.lines.map(row => row.line_item_id).sort()).toEqual(apiReordered.lines.map(row => row.line_item_id).sort())
  })

  test('rejects malformed supplied OpenAI and Anthropic time buckets instead of silently widening them', () => {
    const invalidOpenAiStart = mapOpenAiCostExportRows([
      { date:'not-a-date', amount:'1.00', line_item:'input' },
    ], 'openai-invalid-time', '2026-10-01', '2026-11-01')
    expect(invalidOpenAiStart.lines).toEqual([])
    expect(invalidOpenAiStart.errors.join(' ')).toContain('invalid USD OpenAI cost amount or out-of-period time bucket')

    const invalidOpenAiEnd = mapOpenAiCostExportRows([
      { start_time:'2026-10-02T00:00:00Z', end_time:'2026-99-99T00:00:00Z', amount:'1.00' },
    ], 'openai-invalid-end', '2026-10-01', '2026-11-01')
    expect(invalidOpenAiEnd.lines).toEqual([])
    expect(invalidOpenAiEnd.errors.join(' ')).toContain('invalid USD OpenAI cost amount or out-of-period time bucket')

    const omittedOpenAiBoundaries = mapOpenAiCostExportRows([
      { amount:'1.00', line_item:'period aggregate' },
    ], 'openai-omitted-time', '2026-10-01', '2026-11-01')
    expect(omittedOpenAiBoundaries.errors).toEqual([])
    expect(omittedOpenAiBoundaries.lines[0]).toMatchObject({
      period_start:'2026-10-01T00:00:00.000Z',
      period_end:'2026-11-01T00:00:00.000Z',
    })

    const invalidAnthropicStart = mapAnthropicCostReportRows([
      { starting_at:'invalid-start', ending_at:'2026-10-02T00:00:00Z', cost:{ amount:'100', currency:'USD' } },
    ], 'anthropic-invalid-time', '2026-10-01', '2026-11-01')
    expect(invalidAnthropicStart.lines).toEqual([])
    expect(invalidAnthropicStart.errors.join(' ')).toContain('invalid Anthropic USD cost amount or out-of-period time bucket')

    const invalidAnthropicEnd = mapAnthropicCostReportRows([
      { starting_at:'2026-10-01T00:00:00Z', ending_at:'invalid-end', cost:{ amount:'100', currency:'USD' } },
    ], 'anthropic-invalid-end', '2026-10-01', '2026-11-01')
    expect(invalidAnthropicEnd.lines).toEqual([])
    expect(invalidAnthropicEnd.errors.join(' ')).toContain('invalid Anthropic USD cost amount or out-of-period time bucket')

    const omittedAnthropicBoundaries = mapAnthropicCostReportRows([
      { cost:{ amount:'100', currency:'USD' }, group:{ cost_type:'tokens' } },
    ], 'anthropic-omitted-time', '2026-10-01', '2026-11-01')
    expect(omittedAnthropicBoundaries.errors).toEqual([])
    expect(omittedAnthropicBoundaries.lines[0]).toMatchObject({
      period_start:'2026-10-01T00:00:00.000Z',
      period_end:'2026-11-01T00:00:00.000Z',
    })
  })

  test('maps Anthropic cost report cent-denominated amounts and grouping dimensions', () => {
    const mapped = mapAnthropicCostReportRows([{
      starting_at:'2026-10-01T00:00:00Z',ending_at:'2026-10-02T00:00:00Z',
      group:{model:'claude-sonnet-4-6',inference_geo:'us',service_tier:'standard',speed:'fast',cost_type:'tokens',token_type:'cache_read_input_tokens'},
      cost:{amount:'125.500000',currency:'USD',list_amount:'150.000000',requests:null},
    }], 'anthropic-oct','2026-10-01','2026-11-01')
    expect(mapped.errors).toEqual([])
    expect(mapped.lines[0]).toMatchObject({provider:'anthropic',amount_microusd:1255000,request_id:null,model:'claude-sonnet-4-6',region:'us',tier:'standard',usage_type:'cache_read_input_tokens'})
    expect(mapped.lines[0].dimensions).toMatchObject({cost_type:'tokens',token_type:'cache_read_input_tokens',service_tier:'standard',speed:'fast',amount_basis:'net_after_discounts_before_credits',discount_included:true,credits_included:false,list_amount_microusd:'1500000'})
  })

  test('maps native AWS Bedrock CUR CSV signed invoice lines with high-precision USD amounts', () => {
    const header = [
      'identity/LineItemId','lineItem/LineItemType','lineItem/UnblendedCost','lineItem/CurrencyCode',
      'lineItem/ProductCode','bill/BillingPeriodStartDate','bill/BillingPeriodEndDate',
      'lineItem/UsageStartDate','lineItem/UsageEndDate','lineItem/UsageType','product/region',
    ].join(',')
    const rows = [
      ['usage-1','Usage','0.0000200000','USD','AmazonBedrock','2026-10-01','2026-11-01','2026-10-02T00:00:00Z','2026-10-02T01:00:00Z','InputTokens','us-east-1'],
      ['fee-1','Fee','0.0000030000','USD','AmazonBedrock','2026-10-01','2026-11-01','2026-10-02T00:00:00Z','2026-10-02T01:00:00Z','PriorityFee','us-east-1'],
      ['tax-1','Tax','0.0000020000','USD','AmazonBedrock','2026-10-01','2026-11-01','2026-10-02T00:00:00Z','2026-10-02T01:00:00Z','Tax','us-east-1'],
      ['discount-1','EdpDiscount','-0.0000040000','USD','AmazonBedrock','2026-10-01','2026-11-01','2026-10-02T00:00:00Z','2026-10-02T01:00:00Z','Discount','us-east-1'],
      ['credit-1','Credit','-0.0000050000','USD','AmazonBedrock','2026-10-01','2026-11-01','2026-10-02T00:00:00Z','2026-10-02T01:00:00Z','Credit','us-east-1'],
      ['adjustment-1','SavingsPlanNegation','0.0000010000','USD','AmazonBedrock','2026-10-01','2026-11-01','2026-10-02T00:00:00Z','2026-10-02T01:00:00Z','Adjustment','us-east-1'],
      ['refund-1','Refund','-0.0000020000','USD','AmazonBedrock','2026-10-01','2026-11-01','2026-10-02T00:00:00Z','2026-10-02T01:00:00Z','Refund','us-east-1'],
      ['other-service','Usage','9.99','USD','AmazonS3','2026-10-01','2026-11-01','2026-10-02T00:00:00Z','2026-10-02T01:00:00Z','Storage','us-east-1'],
    ]
    const mapped = mapAwsBedrockCostUsageReportCsv(
      [header, ...rows.map(row => row.join(','))].join('\n'),
      'aws-bedrock-oct', '2026-10-01', '2026-11-01',
    )
    expect(mapped.errors).toEqual([])
    expect(mapped.lines).toHaveLength(7)
    expect(mapped.lines.reduce((sum, row) => sum + BigInt(row.amount_microusd), 0n).toString()).toBe('15')
    expect(mapped.lines.every(row => row.provider === 'aws_bedrock' && row.request_id === null)).toBe(true)
    expect(mapped.lines.map(row => row.billing_category)).toEqual(['usage','fee','tax','discount','credit','adjustment','refund'])
    expect(mapped.lines[0]).toMatchObject({ line_item_id:'usage-1', region:'us-east-1', amount_microusd:20 })
    expect(validateProviderExportTotal(mapped.lines, '0.000015')?.matches).toBe(true)
  })

  test('maps AWS CUR 2.0 snake_case Data Exports columns', () => {
    const csv = [
      'identity_line_item_id,line_item_line_item_type,line_item_unblended_cost,line_item_currency_code,line_item_product_code,bill_billing_period_start_date,bill_billing_period_end_date,line_item_usage_start_date,line_item_usage_end_date,line_item_usage_type,product_region_code',
      'cur2-bedrock-1,Usage,0.0000150000,USD,AmazonBedrock,2026-10-01,2026-11-01,2026-10-03T00:00:00Z,2026-10-03T01:00:00Z,InputTokens,us-west-2',
    ].join('\n')
    const mapped = mapAwsBedrockCostUsageReportCsv(csv, 'aws-cur2-oct', '2026-10-01', '2026-11-01')
    expect(mapped.errors).toEqual([])
    expect(mapped.lines).toHaveLength(1)
    expect(mapped.lines[0]).toMatchObject({
      provider:'aws_bedrock', line_item_id:'cur2-bedrock-1', amount_microusd:15,
      region:'us-west-2', request_id:null,
    })
  })

  test('excludes AWS products whose product code merely contains the word Bedrock', () => {
    const csv = [
      'lineItem/LineItemType,lineItem/UnblendedCost,lineItem/CurrencyCode,lineItem/ProductCode,bill/BillingPeriodStartDate,bill/BillingPeriodEndDate',
      'Usage,0.25,USD,AmazonBedrock,2026-10-01,2026-11-01',
      'Usage,not-a-cost,USD,NotAmazonBedrock,2026-10-01,2026-11-01',
    ].join('\n')
    const mapped = mapAwsBedrockCostUsageReportCsv(csv, 'aws-exact-product-filter', '2026-10-01', '2026-11-01')
    expect(mapped.errors).toEqual([])
    expect(mapped.lines).toHaveLength(1)
    expect(mapped.lines[0].dimensions.product_code).toBe('AmazonBedrock')
  })

  test('rejects non-USD and out-of-period AWS Bedrock CUR rows rather than partially importing', () => {
    const csv = [
      'lineItem/LineItemType,lineItem/UnblendedCost,lineItem/CurrencyCode,lineItem/ProductCode,bill/BillingPeriodStartDate,bill/BillingPeriodEndDate',
      'Usage,1.00,EUR,AmazonBedrock,2026-10-01,2026-11-01',
    ].join('\n')
    const mapped = mapAwsBedrockCostUsageReportCsv(csv, 'aws-bad', '2026-10-01', '2026-11-01')
    expect(mapped.lines).toEqual([])
    expect(mapped.errors.join(' ')).toContain('invalid USD Bedrock charge')
  })

  test('rejects malformed supplied AWS CUR usage timestamps instead of falling back to billing-period boundaries', () => {
    const header = 'lineItem/LineItemType,lineItem/UnblendedCost,lineItem/CurrencyCode,lineItem/ProductCode,bill/BillingPeriodStartDate,bill/BillingPeriodEndDate,lineItem/UsageStartDate,lineItem/UsageEndDate'
    for (const [label, usageStart, usageEnd] of [
      ['invalid start', '2026-10-99T00:00:00Z', '2026-10-02T01:00:00Z'],
      ['invalid end', '2026-10-02T00:00:00Z', 'not-a-timestamp'],
    ]) {
      const csv = [header, ['Usage','1.00','USD','AmazonBedrock','2026-10-01','2026-11-01',usageStart,usageEnd].join(',')].join('\n')
      const mapped = mapAwsBedrockCostUsageReportCsv(csv, 'aws-malformed-' + label, '2026-10-01', '2026-11-01')
      expect(mapped.lines, label).toEqual([])
      expect(mapped.errors.join(' '), label).toContain('invalid USD Bedrock charge')
    }
  })

  test('allows omitted AWS CUR usage boundaries to use the validated billing period', () => {
    const csv = [
      'lineItem/LineItemType,lineItem/UnblendedCost,lineItem/CurrencyCode,lineItem/ProductCode,bill/BillingPeriodStartDate,bill/BillingPeriodEndDate',
      'Usage,0.25,USD,AmazonBedrock,2026-10-01,2026-11-01',
    ].join('\n')
    const mapped = mapAwsBedrockCostUsageReportCsv(csv, 'aws-period-fallback', '2026-10-01', '2026-11-01')
    expect(mapped.errors).toEqual([])
    expect(mapped.lines[0]).toMatchObject({
      period_start:'2026-10-01T00:00:00.000Z',
      period_end:'2026-11-01T00:00:00.000Z',
    })
  })

  test('rejects OpenAI export CSV rows with mismatched field counts', () => {
    const mapped = mapOpenAiCostExportCsv('start_time,end_time,line_item,amount\n2026-10-01,2026-10-02,usage\n','inv','2026-10-01','2026-11-01')
    expect(mapped.lines).toEqual([])
    expect(mapped.errors).toContain('OpenAI cost CSV rows have inconsistent column counts')
  })


  test('versioned pricing profiles support explicit negotiated and regional SKU rates', () => {
    const standard = estimateAiCostMicrousd({provider:'openai',model:'gpt-4o-mini',inputTokens:1_000_000,outputTokens:0})
    const negotiated = estimateAiCostMicrousd({
      provider:'openai',model:'gpt-4o-mini',inputTokens:1_000_000,outputTokens:0,
      pricingProfile:{id:'enterprise-us-east',version:'2026-10-r2',rates:{inputUsdPerMillion:0.10,outputUsdPerMillion:0.40}},
    })
    expect(standard.costStatus).toBe('priced')
    expect(negotiated.costStatus).toBe('priced')
    expect(negotiated.costMicrousd).toBe(100000)
    expect(negotiated.pricingVersion).toContain('+enterprise-us-east@2026-10-r2')
    expect(negotiated.costMicrousd).toBeLessThan(standard.costMicrousd!)
  })

  test('invalid pricing profile rates fail closed rather than falling back to standard rates', () => {
    const estimate = estimateAiCostMicrousd({
      provider:'openai',model:'gpt-4o-mini',inputTokens:1000,outputTokens:100,
      pricingProfile:{id:'bad-rate',version:'v1',rates:{inputUsdPerMillion:-1}},
    })
    expect(estimate.costMicrousd).toBeNull()
    expect(estimate.costStatus).toBe('usage_incomplete')
  })


test('provider export total validation uses exact signed micro-USD and catches discrepancies', () => {
  const mapped = mapOpenAiCostExportRows([
    {line_item:'usage',amount:'10.25',date:'2026-10-01'},
    {line_item:'credit',amount:'-0.25',date:'2026-10-01'},
  ],'inv','2026-10-01','2026-11-01')
  expect(mapped.errors).toEqual([])
  const exact = validateProviderExportTotal(mapped.lines,'10.00')
  expect(exact).toMatchObject({lineTotalMicrousd:'10000000',expectedTotalMicrousd:'10000000',differenceMicrousd:'0',matches:true})
  const mismatch = validateProviderExportTotal(mapped.lines,'10.01')
  expect(mismatch?.differenceMicrousd).toBe('10000')
  expect(mismatch?.matches).toBe(false)
})


test('invoice API exposes native OpenAI and Anthropic export import formats', () => {
  const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/governance/invoices/route.ts'), 'utf8')
  expect(route).toContain("format === 'openai_cost_json'")
  expect(route).toContain("format === 'openai_cost_csv'")
  expect(route).toContain("format === 'anthropic_cost_json'")
  expect(route).toContain('mapOpenAiCostExportCsv')
  expect(route).toContain('mapAnthropicCostReportRows')
  expect(route).toContain('expectedExportTotalUsd')
  expect(route).toContain('validateProviderExportTotal')
  expect(route).toContain('p_lines: lines')
})


test('provider native amounts convert to micro-USD using exact decimal arithmetic', () => {
  const openai = mapOpenAiCostExportRows([{amount:'0.000001',date:'2026-10-01'}],'inv','2026-10-01','2026-11-01')
  expect(openai.lines[0].amount_microusd).toBe(1)
  const anthropic = mapAnthropicCostReportRows([{
    starting_at:'2026-10-01T00:00:00Z',ending_at:'2026-10-02T00:00:00Z',
    cost:{amount:'0.000100',currency:'USD'},group:{cost_type:'tokens'},
  }],'inv','2026-10-01','2026-11-01')
  expect(anthropic.lines[0].amount_microusd).toBe(1)
})


test('organization pricing profiles are immutable, scoped, effective-dated and service-role only', () => {
  const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0063_ai_organization_pricing_profiles.sql'), 'utf8')
  expect(migration).toContain('create table if not exists public.ai_pricing_profiles')
  expect(migration).toContain('enable row level security')
  expect(migration).toContain('revoke all on public.ai_pricing_profiles from public,anon,authenticated')
  expect(migration).toContain('grant select,insert on public.ai_pricing_profiles to service_role')
  expect(migration).toContain('effective periods overlap')
  expect(migration).toContain('pricing profiles are immutable')
  expect(migration).toContain('get_ai_pricing_profile')
  expect(migration).toContain('scope_required boolean')
  // The sentence wraps across two comment lines in the migration.
  expect(migration).toContain('do not silently choose')
  expect(migration).toContain('a null-scope/default rate for an unknown billing context')
})

test('pricing profile API reports overlapping effective periods as a scope conflict', () => {
  const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/governance/pricing-profiles/route.ts'), 'utf8')
  expect(route).toContain('effective periods overlap')
  expect(route).toContain('effective periods must not overlap')
})

test('budget settlement selects an exact organization pricing profile and persists its version', () => {
  const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
  expect(budget).toContain("rpc('get_ai_pricing_profile'")
  expect(budget).toContain('p_org_id: orgId')
  expect(budget).toContain('p_region: pricingRegion ?? null')
  expect(budget).toContain('p_tier: pricingTier ?? null')
  expect(budget).toContain('p_rate_type: pricingRateType ?? null')
  expect(budget).toContain('p_pricing_catalog_version: status ===')
  expect(budget).toContain('Organization AI pricing is unavailable; cost finalization was blocked')
})

test('provider usage can carry validated regional, processing-tier and rate-type attribution', () => {
  const usage = extractAiUsageDetails({service_tier:'batch',inference_geo:'us-east-1',rate_type:'negotiated',usage:{
    prompt_tokens:1000,completion_tokens:100,
  }})
  expect(usage).toMatchObject({pricingRegion:'us-east-1',pricingTier:'batch',pricingRateType:'negotiated'})
  const malformed = extractAiUsageDetails({usage:{prompt_tokens:1000,completion_tokens:100,pricingRegion:'bad\nregion'}})
  expect(malformed.usageReported).toBe(false)
})

test('conflicting or malformed provider token aliases are treated as incomplete billing evidence', () => {
  const conflicting = extractAiUsageDetails({usage:{
    prompt_tokens:1000,
    promptTokens:1200,
    completion_tokens:100,
    total_tokens:1100,
    usageReported:true,
  }})
  expect(conflicting.usageReported).toBe(false)
  expect(conflicting.inputTokens).toBeNull()
  expect(conflicting.outputTokens).toBeNull()

  const malformed = extractAiUsageDetails({usage:{
    prompt_tokens:1000,
    input_tokens:'not-a-number',
    completion_tokens:100,
    usageReported:true,
  }})
  expect(malformed.usageReported).toBe(false)
  expect(malformed.inputTokens).toBeNull()
})

test('provider total tokens must equal the reported input and output counters', () => {
  const consistent = extractAiUsageDetails({usage:{
    prompt_tokens:12, completion_tokens:8, total_tokens:20, usageReported:true,
  }})
  expect(consistent).toMatchObject({usageReported:true,inputTokens:12,outputTokens:8})

  const understated = extractAiUsageDetails({usage:{
    prompt_tokens:12, completion_tokens:8, total_tokens:5, usageReported:true,
  }})
  expect(understated).toMatchObject({usageReported:false,inputTokens:null,outputTokens:null})

  const overstated = extractAiUsageDetails({usage:{
    prompt_tokens:12, completion_tokens:8, totalTokens:25, usageReported:true,
  }})
  expect(overstated).toMatchObject({usageReported:false,inputTokens:null,outputTokens:null})
})

test('a requested regional or tier-specific rate cannot silently fall back to standard catalog pricing', () => {
  const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
  expect(budget).toContain('Do not silently use standard pricing when a region/tier-specific rate was requested')
  expect(budget).toContain('requiresScopedPricingProfile')
  expect(budget).toContain("!['standard','default'].includes(pricingTier.toLowerCase())")
})

test('pricing profile API is owner/admin-only and inserts immutable scoped versions', () => {
  const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/governance/pricing-profiles/route.ts'), 'utf8')
  expect(route).toContain("requireOrgRole(ctx, ['owner','admin'])")
  expect(route).toContain("from('ai_pricing_profiles')")
  expect(route).toContain('profile_version:version')
  expect(route).toContain('readTextBodyLimited(req, 32_000)')
  expect(route).toContain('parseIsoTimestamp')
  expect(route).toContain('effective_from:effectiveFrom.toISOString()')
})


test('negotiated profiles cannot silently inherit standard cache or long-context prices', () => {
  const missingCacheRate = estimateAiCostMicrousd({
    provider:'openai',model:'gpt-4o-mini',inputTokens:1000,outputTokens:100,
    cacheReadInputTokens:100,
    pricingProfile:{id:'negotiated-no-cache',version:'v1',rates:{inputUsdPerMillion:0.10,outputUsdPerMillion:0.40}},
  })
  expect(missingCacheRate.costMicrousd).toBeNull()
  expect(missingCacheRate.costStatus).toBe('usage_incomplete')
})

test('embedding pricing profiles override the embedding SKU independently', () => {
  const estimate = estimateAiCostMicrousd({
    provider:'anthropic',model:'claude-sonnet-4-6',inputTokens:1000,outputTokens:100,
    embeddingModel:'text-embedding-3-small',embeddingTokens:1_000_000,
    pricingProfile:{id:'chat-negotiated',version:'v1',rates:{inputUsdPerMillion:1,outputUsdPerMillion:5}},
    embeddingPricingProfile:{id:'embedding-negotiated',version:'v2',rates:{inputUsdPerMillion:0.01}},
  })
  expect(estimate.costStatus).toBe('priced')
  expect(estimate.pricingVersion).toContain('chat-negotiated@v1')
  expect(estimate.pricingVersion).toContain('embedding-negotiated@v2')
  expect(estimate.costMicrousd).toBe(11500)
})


test('third-party provider charges, fees, discounts and credits remain signed and are counted once', () => {
  const csv = [
    'provider,invoice_id,line_item_id,period_start,period_end,currency,amount_usd,billing_category,description',
    'aws_bedrock,aws-oct,usage,2026-10-01,2026-11-01,USD,1.000000,usage,Model inference',
    'aws_bedrock,aws-oct,markup,2026-10-01,2026-11-01,USD,0.100000,fee,Cloud provider markup',
    'aws_bedrock,aws-oct,discount,2026-10-01,2026-11-01,USD,-0.050000,discount,Committed-use discount',
    'aws_bedrock,aws-oct,credit,2026-10-01,2026-11-01,USD,-0.200000,credit,Invoice credit',
  ].join('\n') + '\n'
  const parsed = parseAiInvoiceCsv(csv)
  expect(parsed.errors).toEqual([])
  expect(parsed.lines.every(line => line.provider === 'aws_bedrock')).toBe(true)
  expect(parsed.lines.map(line => line.billing_category)).toEqual(['usage','fee','discount','credit'])
  expect(validateProviderExportTotal(parsed.lines,'0.85')).toMatchObject({lineTotalMicrousd:'850000',matches:true})
})


test('maps OpenAI native Costs API daily buckets, USD amounts and billing dimensions', () => {
  const mapped = mapOpenAiCostApiReport({
    data:[{start_time:1790812800,end_time:1790899200,results:[{
      amount:{value:1.234567,currency:'usd'},
      line_item:'gpt-4o-mini, input tokens',project_id:'proj_abc',api_source:'agents_api',api_key_id:'key_1',
    }]}],
  },'openai-api-oct','2026-10-01','2026-11-01')
  expect(mapped.errors).toEqual([])
  expect(mapped.lines).toHaveLength(1)
  expect(mapped.lines[0]).toMatchObject({provider:'openai',amount_microusd:1234567,request_id:null})
  expect(mapped.lines[0].dimensions).toMatchObject({line_item:'gpt-4o-mini, input tokens',project_id:'proj_abc',api_source:'agents_api',api_key_id:'key_1'})
})


test('AI governance UI exposes native provider imports and organization pricing profiles', () => {
  const page = fs.readFileSync(path.join(root, 'src/components/settings/ai-governance-page.tsx'), 'utf8')
  expect(page).toContain('Organization pricing profiles')
  expect(page).toContain('Add pricing version')
  expect(page).toContain('openai_cost_csv')
  expect(page).toContain('openai_cost_json')
  expect(page).toContain('anthropic_cost_json')
  expect(page).toContain('expectedExportTotalUsd')
  expect(page).toContain('Service period end (exclusive)')
})


test('native provider API imports reject incomplete paginated reports', () => {
  const openai = mapOpenAiCostApiReport({has_more:true,data:[{start_time:1790812800,end_time:1790899200,results:[]}]},'inv','2026-10-01','2026-11-01')
  expect(openai.lines).toEqual([])
  expect(openai.errors.join(' ')).toContain('all pages are combined')
  const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/governance/invoices/route.ts'), 'utf8')
  expect(route).toContain('Anthropic Analytics Cost report is paginated')
  expect(route).toContain('data_refreshed_at')
  expect(route).toContain('seven days after the exclusive service-period end')
})


test('long-context negotiated profiles require explicit long-context input and output rates', () => {
  const incomplete = estimateAiCostMicrousd({
    provider:'anthropic',model:'claude-haiku-5-5',inputTokens:100_001,outputTokens:1,
    pricingProfile:{id:'long-context',version:'v1',rates:{inputUsdPerMillion:1,outputUsdPerMillion:5}},
  })
  expect(incomplete.costStatus).toBe('usage_incomplete')
  const complete = estimateAiCostMicrousd({
    provider:'anthropic',model:'claude-haiku-5-5',inputTokens:100_001,outputTokens:1,
    pricingProfile:{id:'long-context',version:'v2',rates:{inputUsdPerMillion:1,outputUsdPerMillion:5,longContextInputUsdPerMillion:2,longContextOutputUsdPerMillion:8}},
  })
  expect(complete.costStatus).toBe('priced')
  expect(complete.costMicrousd).toBe(200010)
})


test('integration and workflow connector settlement preserve provider pricing scope metadata', () => {
  const integrations = fs.readFileSync(path.join(root, 'src/services/integration-manager.ts'), 'utf8')
  const nodes = fs.readFileSync(path.join(root, 'src/services/node-executors/integrations.ts'), 'utf8')
  const execution = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
  // The call is multi-line now and adds trusted pricing scope fields, but still spreads the record and passes usage.
  expect(integrations).toMatch(/extractAiUsageDetails\(\{\s*\.\.\.record,[\s\S]*?\n\s*usage,\s*\}\)/)
  expect(integrations).toContain('pricingRegion: cacheDetails.pricingRegion')
  // Multi-line now; usage is the Gemini-normalized counters, and trusted pricing scope is passed alongside.
  expect(nodes).toMatch(/extractAiUsageDetails\(\{\s*\.\.\.responseData,\s*\.\.\.result\.output,[\s\S]*?usage: normalizedUsage,\s*\}\)/)
  expect(nodes).toContain('pricingTier: cacheDetails.pricingTier')
  expect(execution).toContain('extractAiUsageDetails(result.output)')
})


test('agent provider responses retain pricing dimensions through ReAct aggregation and budget finalization', () => {
  const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
  const audit = fs.readFileSync(path.join(root, 'src/services/agent-run-audit.ts'), 'utf8')
  const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
  expect(orchestrator).toContain('readProviderPricingDimension(usage.pricingRegion, usage.inference_geo, data.pricingRegion, data.inference_geo, config.trustedPricingRegion)')
  expect(orchestrator).toContain('pricingScopeConsistent')
  expect(orchestrator).toContain('pricingRegion, pricingTier, pricingRateType')
  expect(audit).toContain('pricingRegion: params.pricingRegion')
  expect(audit).toContain('allowServerPricingScopeFallback?: boolean')
  expect(audit).toContain('allowServerPricingScopeFallback: params.allowServerPricingScopeFallback')
  expect(route).toContain('pricingRateType: result.totalTokens.pricingRateType')
})


test('RAG embedding and completion pricing scopes must agree before settlement', () => {
  const rag = fs.readFileSync(path.join(root, 'src/services/rag-service.ts'), 'utf8')
  const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
  expect(rag).toContain('pricingRegion:pricingRegion ?? null')
  expect(rag).toContain('pricingTier:pricingTier ?? null')
  expect(rag).toContain('readEmbeddingPricingDimension(usage.pricingRegion, usage.inference_geo, data.pricingRegion, data.inference_geo, config.trustedPricingRegion)')
  // The deployment-scope variable name is built per provider (FLOWPILOT_AI_<PROVIDER>_PRICING_<DIMENSION>).
  // Embedding scope comes only from the explicit trusted credential configuration, never from deployment env.
  expect(rag).not.toContain('FLOWPILOT_AI_')
  expect(rag).not.toContain('process.env')
  expect(orchestrator).toContain('embeddingPricingScopeMatches')
  expect(orchestrator).toContain('embedding.usageTokens !== null')
  expect(orchestrator).toContain('usageReported: response.usage.usageReported && embedding.usageTokens !== null && embeddingPricingScopeMatches')
})


test('all governed AI routes pass provider pricing scope into durable budget settlement', () => {
  const files = [
    'src/app/api/v1/knowledge-base/route.ts',
    'src/app/api/v1/ai/rag/query/route.ts',
    'src/app/api/v1/ai/workflows/explain/route.ts',
    'src/app/api/v1/ai/workflows/generate/route.ts',
    'src/app/api/v1/ai/executions/debug/route.ts',
  ]
  for (const file of files) {
    const source = fs.readFileSync(path.join(root,file),'utf8')
    expect(source).toContain('pricingRegion:')
    expect(source).toContain('pricingTier:')
    expect(source).toContain('pricingRateType:')
  }
  const ingestion = fs.readFileSync(path.join(root,'src/services/knowledge-base-ingestion.ts'),'utf8')
  expect(ingestion).toContain('pricingScopeConsistent')
  expect(ingestion).toContain('pricingRegion, pricingTier, pricingRateType')
})


test('standard/default service tiers retain standard catalog fallback when no scoped profile applies', () => {
  const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
  expect(budget).toContain("(pricingTier && !['standard','default'].includes(pricingTier.toLowerCase()))")
  expect(budget).toContain("(pricingRateType && !['standard','default'].includes(pricingRateType.toLowerCase()))")
})


test('Anthropic legacy cost-report buckets are flattened with their UTC bucket boundaries', () => {
  const route = fs.readFileSync(path.join(root,'src/app/api/v1/ai/governance/invoices/route.ts'),'utf8')
  const mapper = fs.readFileSync(path.join(root,'src/lib/ai-provider-export-mappers.ts'),'utf8')
  expect(route).toContain('bucket.results.map')
  expect(route).toContain('starting_at:bucket.starting_at')
  expect(route).toContain('ending_at:bucket.ending_at')
  expect(mapper).toContain("row.group && typeof row.group==='object'?row.group:row")
})

test('trusted server pricing scope fills provider omissions without trusting client fields', () => {
  const names = [
    'FLOWPILOT_AI_OPENAI_PRICING_REGION',
    'FLOWPILOT_AI_OPENAI_PRICING_TIER',
    'FLOWPILOT_AI_OPENAI_PRICING_RATE_TYPE',
  ] as const
  const previous = names.map(name => process.env[name])
  try {
    process.env[names[0]] = 'us-east-1'
    process.env[names[1]] = 'batch'
    process.env[names[2]] = 'standard'
    const resolved = extractAiUsageDetails({
      provider: 'openai',
      clientRegion: 'client-controlled-region',
      usage: { prompt_tokens: 100, completion_tokens: 20, usageReported: true },
    })
    expect(resolved).toMatchObject({
      pricingRegion: 'us-east-1',
      pricingTier: 'batch',
      pricingRateType: 'standard',
      usageReported: true,
    })
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name]
      else process.env[name] = previous[index]
    })
  }
})


test('provider pricing scope disagreement and malformed aliases fail closed', () => {
  const name = 'FLOWPILOT_AI_ANTHROPIC_PRICING_REGION'
  const previous = process.env[name]
  try {
    process.env[name] = 'us-east-1'
    const mismatch = extractAiUsageDetails({
      provider: 'anthropic',
      usage: { input_tokens: 100, output_tokens: 20, inference_geo: 'eu-west-1' },
    })
    expect(mismatch.usageReported).toBe(false)
    expect(mismatch.pricingRegion).toBeNull()

    const conflictingAliases = extractAiUsageDetails({
      provider: 'anthropic',
      usage: { input_tokens: 100, output_tokens: 20, pricingRegion: 'us-east-1', inference_geo: 'eu-west-1' },
    })
    expect(conflictingAliases.usageReported).toBe(false)
    expect(conflictingAliases.pricingRegion).toBeNull()
  } finally {
    if (previous === undefined) delete process.env[name]
    else process.env[name] = previous
  }
})


test('workflow provider executors normalize cache and pricing scope before budget settlement', () => {
  const nodes = fs.readFileSync(path.join(root, 'src/services/node-executors/ai.ts'), 'utf8')
  expect(nodes).toContain('extractAiUsageDetails({ ...data, provider, usage: u })')
  expect(nodes).toContain('cacheWrite5mInputTokens: pricing.cacheWrite5mInputTokens')
  expect(nodes).toContain('pricingRateType: pricing.pricingRateType')
})

test('Anthropic workflow settlement counts cache reads and writes without dropping cache price dimensions', () => {
  const nodes = fs.readFileSync(path.join(root, 'src/services/node-executors/ai.ts'), 'utf8')
  expect(nodes).toContain('const anthropicTotal = BigInt(inputTokens) + BigInt(outputTokens)')
  expect(nodes).toContain('BigInt(pricing.cacheReadInputTokens ?? 0)')
  expect(nodes).toContain('BigInt(pricing.cacheWrite5mInputTokens ?? 0)')
  expect(nodes).toContain('BigInt(pricing.cacheWrite1hInputTokens ?? 0)')
})

test('tenant AI credentials accept encrypted trusted billing scope while BYOK remains isolated', () => {
  const credentialRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/credentials/route.ts'), 'utf8')
  const credentialUi = fs.readFileSync(path.join(root, 'src/components/integrations/credentials-page.tsx'), 'utf8')
  const agentRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
  const integration = fs.readFileSync(path.join(root, 'src/services/integration-manager.ts'), 'utf8')
  const nodes = fs.readFileSync(path.join(root, 'src/services/node-executors/integrations.ts'), 'utf8')
  expect(credentialRoute).toContain('trustedPricingRegion')
  expect(credentialRoute).toContain('Trusted AI pricing scope is supported only')
  expect(credentialUi).toContain('Trusted billing scope (optional)')
  expect(credentialUi).toContain('trustedPricingRateType')
  expect(agentRoute).toContain('allowServerPricingScopeFallback: false')
  expect(integration).toContain('allowServerPricingScopeFallback: false')
  expect(integration).toContain('trustedPricingRegion: credentialConfig.trustedPricingRegion')
  expect(nodes).toContain('allowServerPricingScopeFallback: false')
  expect(nodes).toContain('trustedPricingRegion: credentialConfig.trustedPricingRegion')
  expect(nodes).toContain('executeCustomConnectorAiAware(target, requestInit, requestBody, String(orgId || \'\'), credentialVault || {})')
})

test('tenant credential scope is honored while deployment scope is blocked for BYOK paths', () => {
  const name = 'FLOWPILOT_AI_OPENAI_PRICING_REGION'
  const previous = process.env[name]
  try {
    process.env[name] = 'us-east-1'
    const byok = extractAiUsageDetails({
      provider: 'openai',
      allowServerPricingScopeFallback: false,
      usage: { prompt_tokens: 10, completion_tokens: 5, usageReported: true },
    })
    expect(byok.pricingRegion).toBeNull()
    expect(byok.usageReported).toBe(true)

    const tenantCredential = extractAiUsageDetails({
      provider: 'openai',
      allowServerPricingScopeFallback: false,
      trustedPricingRegion: 'eu-west-1',
      usage: { prompt_tokens: 10, completion_tokens: 5, usageReported: true },
    })
    expect(tenantCredential.pricingRegion).toBe('eu-west-1')
    expect(tenantCredential.usageReported).toBe(true)
  } finally {
    if (previous === undefined) delete process.env[name]
    else process.env[name] = previous
  }
})



test('provider cost CSV parsers reject malformed quoting and preserve valid escaped fields', () => {
  const malformedAfterQuote = mapOpenAiCostExportCsv(
    'line_item,amount\\n"input"x,1.00\\n',
    'openai-malformed-after-quote', '2026-10-01', '2026-11-01',
  )
  expect(malformedAfterQuote.lines).toEqual([])
  expect(malformedAfterQuote.errors.join(' ')).toContain('characters after a closing quote')

  const quoteInsideUnquoted = mapOpenAiCostExportCsv(
    'line_item,amount\\ngpt"4o,1.00\\n',
    'openai-malformed-unquoted-quote', '2026-10-01', '2026-11-01',
  )
  expect(quoteInsideUnquoted.lines).toEqual([])
  expect(quoteInsideUnquoted.errors.join(' ')).toContain('quote inside an unquoted field')

  const validEscaped = mapOpenAiCostExportCsv(
    'line_item,amount\\n"gpt-4o-mini, ""cached"" input",1.00\\n',
    'openai-valid-escaped-quote', '2026-10-01', '2026-11-01',
  )
  expect(validEscaped.errors).toEqual([])
  expect(validEscaped.lines[0].dimensions.line_item).toBe('gpt-4o-mini, "cached" input')

  const malformedAws = mapAwsBedrockCostUsageReportCsv(
    'lineItem/LineItemType,lineItem/UnblendedCost,lineItem/CurrencyCode,lineItem/ProductCode,bill/BillingPeriodStartDate,bill/BillingPeriodEndDate,lineItem/UsageType\\n' +
    'Usage,1.00,USD,AmazonBedrock,2026-10-01,2026-11-01,Input"Tokens\\n',
    'aws-malformed-quote', '2026-10-01', '2026-11-01',
  )
  expect(malformedAws.lines).toEqual([])
  expect(malformedAws.errors.join(' ')).toContain('quote inside an unquoted field')
})
