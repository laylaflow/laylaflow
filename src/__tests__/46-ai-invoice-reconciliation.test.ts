import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { parseAiInvoiceCsv } from '@/lib/ai-invoice-csv'

const root = process.cwd()
const header = 'provider,invoice_id,line_item_id,period_start,period_end,currency,amount_usd,model,usage_type,quantity,unit\n'

describe('provider invoice reconciliation', () => {
  test('parses USD to exact integer micro-dollars and accepts credits', () => {
    const parsed = parseAiInvoiceCsv(header + 'openai,inv_1,line_1,2026-10-01,2026-11-01,USD,12.340001,gpt-4o-mini,input_tokens,1000000,tokens\nopenai,inv_1,line_2,2026-10-01,2026-11-01,USD,-1.250000,gpt-4o-mini,credit,,\n')
    expect(parsed.errors).toEqual([])
    expect(parsed.lines.map(line => line.amount_microusd)).toEqual([12340001, -1250000])
  })

  test('parses optional request IDs without weakening required-column validation', () => {
    const parsed = parseAiInvoiceCsv('provider,invoice_id,line_item_id,request_id,period_start,period_end,currency,amount_usd\\nopenai,inv_1,line_1,req_abc,2026-10-01,2026-11-01,USD,1.00\\n')
    expect(parsed.errors).toEqual([])
    expect(parsed.lines[0].request_id).toBe('req_abc')
    const legacy = parseAiInvoiceCsv(header + 'openai,inv_1,line_2,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens\\n')
    expect(legacy.errors).toEqual([])
    expect(legacy.lines[0].request_id).toBeNull()
  })

  test('rejects the whole file if a line is invalid or duplicated', () => {
    const parsed = parseAiInvoiceCsv(header + 'openai,inv_1,line_1,2026-10-01,2026-11-01,EUR,1.00,model,usage,1,tokens\n')
    expect(parsed.lines).toEqual([])
    expect(parsed.errors.join(' ')).toContain('Only USD')
    const duplicate = parseAiInvoiceCsv(header + 'openai,inv_1,line_1,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens\nopenai,inv_1,line_1,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens\n')
    expect(duplicate.lines).toEqual([])
    expect(duplicate.errors.join(' ')).toContain('duplicate provider/invoice_id/line_item_id')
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

  test('adds exact request attribution and conservative allocation to the new migration', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0055_ai_provider_request_reconciliation.sql'), 'utf8')
    expect(migration).toContain('provider_request_ids text[]')
    expect(migration).toContain('request_id text')
    expect(migration).toContain('v_existing.request_id is distinct from v_request_id')
    expect(migration).toContain('match_count=1')
    expect(migration).toContain('match_count<>1')
    expect(migration).toContain('get_ai_invoice_request_reconciliation')
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/governance/invoices/route.ts'), 'utf8')
    expect(route).toContain('get_ai_invoice_request_reconciliation')
    expect(route).toContain('unallocatedActualMicrousd')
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
