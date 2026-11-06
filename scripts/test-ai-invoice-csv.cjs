/* Runtime validation for normalized provider invoice CSV; runs with Node + TypeScript. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'src/lib/ai-invoice-csv.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
const sandbox = { exports: {} }
vm.runInNewContext(compiled, sandbox, { filename: 'src/lib/ai-invoice-csv.ts' })
const { parseAiInvoiceCsv, AI_INVOICE_CSV_TEMPLATE } = sandbox.exports
const header = 'provider,invoice_id,line_item_id,period_start,period_end,currency,amount_usd,model,usage_type,quantity,unit\n'
const templateResult = parseAiInvoiceCsv(AI_INVOICE_CSV_TEMPLATE)
assert.equal(templateResult.errors.length, 0, 'normalized invoice template must parse')
assert.equal(templateResult.lines[0].dimensions.cache, 'none')

const valid = header + 'openai,inv_1,line_1,2026-10-01,2026-11-01,USD,12.340001,gpt-4o-mini,input_tokens,1000000,tokens\n'
let parsed = parseAiInvoiceCsv(valid)
assert.equal(parsed.errors.length, 0)
assert.equal(parsed.lines.length, 1)
assert.equal(parsed.lines[0].amount_microusd, 12340001)
assert.equal(parsed.lines[0].period_start, '2026-10-01T00:00:00.000Z')
parsed = parseAiInvoiceCsv(valid + 'openai,inv_1,line_2,2026-10-01,2026-11-01,USD,-1.250000,gpt-4o-mini,credit,,\n')
assert.equal(parsed.errors.length, 0)
assert.equal(parsed.lines[1].amount_microusd, -1250000)
parsed = parseAiInvoiceCsv(header + 'openai,inv_1,line_1,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens\nopenai,inv_1,line_1,2026-10-01,2026-11-01,USD,2.00,model,usage,1,tokens\n')
assert.match(parsed.errors.join('\n'), /duplicate provider\/invoice_id\/line_item_id/)
for (const [name, row, expected] of [
  ['non-USD', 'openai,inv_1,line_1,2026-10-01,2026-11-01,EUR,1.00,model,usage,1,tokens', /Only USD/],
  ['too many decimals', 'openai,inv_1,line_1,2026-10-01,2026-11-01,USD,1.0000001,model,usage,1,tokens', /amount_usd/],
  ['invalid calendar date', 'openai,inv_1,line_1,2026-02-31,2026-11-01,USD,1.00,model,usage,1,tokens', /period_start/],
  ['reversed period', 'openai,inv_1,line_1,2026-11-01,2026-10-01,USD,1.00,model,usage,1,tokens', /period_start/],
  ['malformed columns', 'openai,inv_1,line_1,2026-10-01,2026-11-01,USD,1.00,model', /expected 11 columns/],
]) {
  parsed = parseAiInvoiceCsv(header + row + '\n')
  assert.match(parsed.errors.join('\n'), expected, name)
  assert.equal(parsed.lines.length, 0, `${name} must not yield partial import lines`)
}
parsed = parseAiInvoiceCsv('provider,provider,invoice_id,line_item_id,period_start,period_end,currency,amount_usd\nopenai,openai,inv,line,2026-10-01,2026-11-01,USD,1.00\n')
assert.match(parsed.errors.join('\n'), /duplicate column names/)
parsed = parseAiInvoiceCsv('provider,invoice_id\nopenai,inv\n')
assert.match(parsed.errors.join('\n'), /Missing required columns/)
parsed = parseAiInvoiceCsv(header + 'openai,"inv,with,commas",line_1,2026-10-01,2026-11-01,USD,1.00,"gpt-4o-mini",input_tokens,1,tokens\n')
assert.equal(parsed.errors.length, 0)
assert.equal(parsed.lines[0].invoice_id, 'inv,with,commas')
for (const [name, row, expected] of [
  ['characters after quoted field', 'openai,\"inv_1\"suffix,line_1,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens', /Unexpected character after closing quote/],
  ['quote inside unquoted field', 'openai,inv_\"1,line_1,2026-10-01,2026-11-01,USD,1.00,model,usage,1,tokens', /Unexpected quote inside an unquoted field/],
  ['timezone-less timestamp', 'openai,inv_1,line_1,2026-10-01T00:00:00,2026-11-01T00:00:00,USD,1.00,model,usage,1,tokens', /period_start\/period_end must be valid/],
  ['invalid timestamp calendar date', 'openai,inv_1,line_1,2026-02-31T00:00:00Z,2026-11-01T00:00:00Z,USD,1.00,model,usage,1,tokens', /period_start\/period_end must be valid/],
  ['invalid timestamp offset', 'openai,inv_1,line_1,2026-10-01T00:00:00+25:00,2026-11-01T00:00:00Z,USD,1.00,model,usage,1,tokens', /period_start\/period_end must be valid/],
]) {
  parsed = parseAiInvoiceCsv(header + row + '\n')
  assert.match(parsed.errors.join('\n'), expected, name)
  assert.equal(parsed.lines.length, 0, `${name} must reject the complete file`)
}
parsed = parseAiInvoiceCsv(header + 'openai,inv_1,line_1,2026-10-01T01:00:00+01:00,2026-11-01T00:00:00Z,USD,1.00,model,usage,1,tokens\n')
assert.equal(parsed.errors.length, 0, 'valid timezone offsets must be accepted')
assert.equal(parsed.lines[0].period_start, '2026-10-01T00:00:00.000Z')

const extendedHeader = 'provider,invoice_id,line_item_id,request_id,period_start,period_end,currency,amount_usd,model,usage_type,quantity,unit,billing_category,region,tier,rate_type,description,dimensions\\n'
parsed = parseAiInvoiceCsv(extendedHeader + 'openai,inv_2,line_1,req_1,2026-10-01,2026-11-01,USD,2.50,gpt-4o-mini,cached_input_tokens,500000,tokens,usage,us-east-1,batch,negotiated,Cached batch input,"{""cache_type"":""read"",""region_code"":""us-east-1""}"\\n')
assert.equal(parsed.errors.length, 0)
assert.equal(parsed.lines[0].billing_category, 'usage')
assert.equal(parsed.lines[0].tier, 'batch')
assert.equal(parsed.lines[0].rate_type, 'negotiated')
assert.equal(parsed.lines[0].dimensions.cache_type, 'read')
parsed = parseAiInvoiceCsv(extendedHeader + 'openai,inv_2,line_tax,,2026-10-01,2026-11-01,USD,0.20,,,,,tax,,,,Sales tax,{}\\n')
assert.equal(parsed.errors.length, 0)
assert.equal(parsed.lines[0].billing_category, 'tax')
parsed = parseAiInvoiceCsv(extendedHeader + 'openai,inv_2,line_bad,,2026-10-01,2026-11-01,USD,0.20,,,,,usage,,,,Bad dimensions,"{""nested"":{""unsafe"":true}}"\\n')
assert.match(parsed.errors.join('\\n'), /primitive values/)
assert.equal(parsed.lines.length, 0)

console.log('AI invoice CSV runtime checks passed (strict quoting, timezone validation, and atomic rejection included).')
