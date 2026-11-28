import { createHash } from 'node:crypto'
import type { AiInvoiceLine } from '@/lib/ai-invoice-csv'

export interface ProviderExportMappingResult { lines: AiInvoiceLine[]; errors: string[] }
type Primitive = string | number | boolean | null
type JsonRecord = Record<string, unknown>

function csvRows(text: string): { rows: string[][]; error: string | null } {
 const rows: string[][] = []
 let row: string[] = []
 let field = ''
 let quoted = false
 let closedQuote = false

 for (let i = 0; i < text.length; i++) {
  const ch = text[i]
  if (quoted) {
   if (ch === '"' && text[i + 1] === '"') {
    field += '"'
    i++
   } else if (ch === '"') {
    quoted = false
    closedQuote = true
   } else {
    field += ch
   }
   continue
  }

  if (closedQuote && ch !== ',' && ch !== '\n' && ch !== '\r') {
   return { rows: [], error: 'CSV contains characters after a closing quote' }
  }
  if (ch === '"') {
   if (field.length !== 0 || closedQuote) return { rows: [], error: 'CSV contains a quote inside an unquoted field' }
   quoted = true
  } else if (ch === ',') {
   row.push(field)
   field = ''
   closedQuote = false
  } else if (ch === '\n' || ch === '\r') {
   if (ch === '\r' && text[i + 1] === '\n') i++
   row.push(field)
   if (row.some(value => value.trim())) rows.push(row)
   row = []
   field = ''
   closedQuote = false
  } else {
   field += ch
  }
 }

 if (quoted) return { rows: [], error: 'OpenAI cost CSV has an unterminated quoted field' }
 if (field.length || row.length || closedQuote) {
  row.push(field)
  if (row.some(value => value.trim())) rows.push(row)
 }
 return { rows, error: null }
}

export function mapOpenAiCostExportCsv(csv: string, invoiceId: string, periodStart: string, periodEnd: string): ProviderExportMappingResult {
 if(typeof csv!=='string'||csv.length>2_000_000)return {lines:[],errors:['OpenAI cost CSV is empty or exceeds 2 MB']}
 const parsed=csvRows(csv.replace(/^\uFEFF/,''));if(parsed.error)return {lines:[],errors:[parsed.error]}
 if(parsed.rows.length<2)return {lines:[],errors:['OpenAI cost CSV must contain headers and data rows']}
 const headers=parsed.rows[0].map(v=>v.trim().toLowerCase());if(new Set(headers).size!==headers.length)return {lines:[],errors:['OpenAI cost CSV has duplicate headers']}
 if(parsed.rows.slice(1).some(cells=>cells.length!==headers.length))return {lines:[],errors:['OpenAI cost CSV rows have inconsistent column counts']}
 const records=parsed.rows.slice(1).map(cells=>Object.fromEntries(headers.map((h,i)=>[h,cells[i]])))
 return mapOpenAiCostExportRows(records,invoiceId,periodStart,periodEnd)
}

function iso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    const epochDate = new Date(value * 1000)
    return Number.isFinite(epochDate.getTime()) ? epochDate.toISOString() : null
  }
  if (typeof value !== 'string' || !value.trim()) return null
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value)
  const dateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  if (!dateOnly && !dateTime) return null
  const datePart = value.slice(0,10)
  const calendar = new Date(datePart + 'T00:00:00Z')
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0,10) !== datePart) return null
  if (dateTime) {
    const offset = /(Z|[+-](\d{2}):(\d{2}))$/.exec(value)
    if (!offset || (offset[2] && (Number(offset[2]) > 14 || Number(offset[3]) > 59 || (Number(offset[2]) === 14 && Number(offset[3]) !== 0)))) return null
  }
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}
function isMissingTimestamp(value: unknown): boolean {
 return value === undefined || value === null || value === ''
}
function nextUtcDay(value: string): string | null {
 const date=new Date(value);if(!Number.isFinite(date.getTime()))return null
 date.setUTCDate(date.getUTCDate()+1);return date.toISOString()
}
function amountMicrousd(value: unknown, divisor = 1): number | null {
  if ((typeof value !== 'string' && typeof value !== 'number') || ![1, 100].includes(divisor)) return null
  const raw = String(value).trim()
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d{1,6}))?$/.exec(raw)
  if (!match) return null
  const whole = BigInt(match[2])
  if (whole > 1_000_000_000n) return null
  const fraction = match[3] ?? ''
  const denominator = 10n ** BigInt(fraction.length)
  const numerator = (whole * denominator + BigInt(fraction || '0')) * 1_000_000n
  const scaledDenominator = denominator * BigInt(divisor)
  const rounded = (numerator + scaledDenominator / 2n) / scaledDenominator
  const signed = match[1] === '-' ? -rounded : rounded
  return signed <= BigInt(Number.MAX_SAFE_INTEGER) && signed >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(signed) : null
}
function safeDimensions(input: Record<string, unknown>): Record<string, Primitive> {
  return Object.fromEntries(Object.entries(input).filter(([,v]) => v === null || ['string','number','boolean'].includes(typeof v))
    .map(([k,v]) => [k, typeof v === 'string' ? v.slice(0,300) : v as Primitive]).slice(0,30))
}
/**
 * Provider aggregate exports often omit a stable line ID. Do not derive the
 * import identity from row position or amount: reordering must not duplicate
 * charges, and a revised amount for the same billing dimensions must collide
 * with the existing identity so the immutable import RPC rejects the change.
 *
 * Identical dimensions are grouped and sorted by amount before assigning an
 * occurrence suffix. This preserves a deterministic ID set for indistinguishable
 * repeated rows and gives revised rows the same ordinal identity when possible.
 */
function stableLineIds(
  prefix: string,
  entries: Array<{ dimensions: Record<string, Primitive>; amountMicrousd: number }>,
): string[] {
  const groups = new Map<string, Array<{ index: number; amountMicrousd: number }>>()
  for (const [index, entry] of entries.entries()) {
    const canonicalDimensions = Object.keys(entry.dimensions).sort().map(key => [key, entry.dimensions[key]])
    const fingerprint = createHash('sha256').update(JSON.stringify(canonicalDimensions)).digest('hex').slice(0, 48)
    const group = groups.get(fingerprint) ?? []
    group.push({ index, amountMicrousd: entry.amountMicrousd })
    groups.set(fingerprint, group)
  }
  const ids = new Array<string>(entries.length)
  for (const [fingerprint, group] of groups) {
    group.sort((a, b) => a.amountMicrousd - b.amountMicrousd)
    group.forEach((entry, ordinal) => {
      ids[entry.index] = `${prefix}_${fingerprint}_${ordinal + 1}`
    })
  }
  return ids
}
function line(params: { provider:string; invoiceId:string; id:string; start:string; end:string; amount:number; model?:string|null; usageType?:string|null; region?:string|null; tier?:string|null; description?:string|null; dimensions?:Record<string,Primitive>; category?:AiInvoiceLine['billing_category'] }): AiInvoiceLine {
 return { provider:params.provider, invoice_id:params.invoiceId, line_item_id:params.id, request_id:null, period_start:params.start, period_end:params.end, currency:'USD', amount_microusd:params.amount, model:params.model??null, usage_type:params.usageType??null, quantity:null, unit:null, billing_category:params.category??'usage', region:params.region??null, tier:params.tier??null, rate_type:null, description:params.description??null, dimensions:params.dimensions??{} }
}

/** Maps OpenAI Usage Dashboard Cost CSV rows (daily, grouped by line item).
 * Cost export amounts are authoritative aggregate costs; it contains no per-request ID.
 */
export function mapOpenAiCostExportRows(rows: JsonRecord[], invoiceId: string, periodStart: string, periodEnd: string): ProviderExportMappingResult {
 const start=iso(periodStart), end=iso(periodEnd)
 if (!invoiceId.trim() || !start || !end || end<=start) return {lines:[],errors:['A valid invoice ID and service period are required']}
 if (!rows.length || rows.length>5000) return {lines:[],errors:['OpenAI cost export must contain 1–5000 rows']}
 const lines:AiInvoiceLine[]=[]; const errors:string[]=[]
 rows.forEach((row,index)=>{
  const amount=amountMicrousd(row.amount_usd ?? row.amount ?? row.cost)
  const currency=row.currency
  const rawStartValue=row.start_time ?? row.start_date ?? row.date
  const rawEndValue=row.end_time ?? row.end_date
  const rawStart=isMissingTimestamp(rawStartValue) ? null : iso(rawStartValue)
  const rawEnd=isMissingTimestamp(rawEndValue) ? null : iso(rawEndValue)
  const bucketStart=isMissingTimestamp(rawStartValue) ? start : rawStart
  const bucketEnd=isMissingTimestamp(rawEndValue) ? (rawStart ? nextUtcDay(rawStart) ?? end : end) : rawEnd
  if((currency!==undefined && String(currency).toLowerCase()!=='usd') || amount===null || !bucketStart || !bucketEnd || bucketEnd<=bucketStart || bucketStart<start || bucketEnd>end){errors.push(`Row ${index+1}: invalid USD OpenAI cost amount or out-of-period time bucket`);return}
  const dimensions=safeDimensions({line_item:row.line_item??row.description??null,project_id:row.project_id??null,organization_id:row.organization_id??null,user_id:row.user_id??null,api_key_id:row.api_key_id??null,api_source:row.api_source??null,service_tier:row.service_tier??null,batch:row.batch??null,quantity:row.quantity??null,quantity_unit:row.quantity_unit??null,interval_start:bucketStart,interval_end:bucketEnd})
  lines.push(line({provider:'openai',invoiceId,id:'',start:bucketStart,end:bucketEnd,amount,usageType:String(row.line_item??'cost').slice(0,200),description:typeof row.line_item==='string'?row.line_item:'OpenAI aggregated cost line',dimensions}))
 })
 if(errors.length)return {lines:[],errors}
 const ids=stableLineIds('openai_cost',lines.map(item=>({dimensions:item.dimensions,amountMicrousd:item.amount_microusd})))
 return {lines:lines.map((item,index)=>({...item,line_item_id:ids[index]})),errors}
}

/** Maps Anthropic Organization Cost API rows. API amount values are USD cents
 * represented as decimal strings; priority commitment charges are not in this feed.
 */
export function mapAnthropicCostReportRows(rows: JsonRecord[], invoiceId: string, periodStart: string, periodEnd: string, dataRefreshedAt?: string | null): ProviderExportMappingResult {
 const start=iso(periodStart), end=iso(periodEnd), refreshed= dataRefreshedAt ? iso(dataRefreshedAt) : null
 if (!invoiceId.trim() || !start || !end || end<=start || (dataRefreshedAt && !refreshed)) return {lines:[],errors:['A valid invoice ID, service period and optional data refresh timestamp are required']}
 if (!rows.length || rows.length>5000) return {lines:[],errors:['Anthropic cost report must contain 1–5000 rows']}
 const lines:AiInvoiceLine[]=[]; const errors:string[]=[]
 rows.forEach((row,index)=>{
  const rawStart=row.starting_at, rawEnd=row.ending_at
  const bucketStart=isMissingTimestamp(rawStart) ? start : iso(rawStart)
  const bucketEnd=isMissingTimestamp(rawEnd) ? end : iso(rawEnd)
  const cost=(row.cost && typeof row.cost==='object'?row.cost:row) as JsonRecord
  const amount=amountMicrousd(cost.amount,100)
  const currency=cost.currency??'USD'
  const group=(row.group && typeof row.group==='object'?row.group:row) as JsonRecord
  if(currency!=='USD' || amount===null || !bucketStart || !bucketEnd || bucketEnd<=bucketStart || bucketStart<start || bucketEnd>end){errors.push(`Row ${index+1}: invalid Anthropic USD cost amount or out-of-period time bucket`);return}
  const dimensions=safeDimensions({model:group.model??null,inference_geo:group.inference_geo??null,workspace_id:group.workspace_id??null,cost_type:group.cost_type??null,token_type:group.token_type??null,service_tier:group.service_tier??null,speed:group.speed??null,context_window:group.context_window??null,product:group.product??null,api_key_id:group.api_key_id??null,actor_type:group.actor_type??null,list_amount_microusd:amountMicrousd(cost.list_amount,100)===null?null:String(amountMicrousd(cost.list_amount,100)),amount_basis:'net_after_discounts_before_credits',discount_included:true,credits_included:false,currency:cost.currency??'USD'})
  const category = group.cost_type==='web_search' || group.cost_type==='code_execution' || group.cost_type==='session_usage' ? 'fee' : 'usage'
  lines.push(line({provider:'anthropic',invoiceId,id:'',start:bucketStart,end:bucketEnd,amount,model:typeof group.model==='string'?group.model:null,usageType:typeof group.token_type==='string'?group.token_type:typeof group.cost_type==='string'?group.cost_type:'cost',region:typeof group.inference_geo==='string'?group.inference_geo:null,tier:typeof group.service_tier==='string'?group.service_tier:null,description:'Anthropic aggregated organization cost',dimensions,category}))
 })
 if(errors.length)return {lines:[],errors}
 const ids=stableLineIds('anthropic_cost',lines.map(item=>({dimensions:item.dimensions,amountMicrousd:item.amount_microusd})))
 return {lines:lines.map((item,index)=>({...item,line_item_id:ids[index]})),errors}
}


function awsCurAmountMicrousd(value: unknown): number | null {
 if ((typeof value !== 'string' && typeof value !== 'number')) return null
 const match = /^(-?)(0|[1-9]\d*)(?:\.(\d{1,12}))?$/.exec(String(value).trim())
 if (!match) return null
 const whole = BigInt(match[2])
 if (whole > 1_000_000_000n) return null
 const fraction = match[3] ?? ''
 const denominator = 10n ** BigInt(fraction.length)
 const numerator = (whole * denominator + BigInt(fraction || '0')) * 1_000_000n
 const scaled = numerator / denominator
 const remainder = numerator % denominator
 const rounded = scaled + (remainder * 2n >= denominator ? 1n : 0n)
 const signed = match[1] === '-' ? -rounded : rounded
 return signed <= BigInt(Number.MAX_SAFE_INTEGER) && signed >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(signed) : null
}

/** Maps AWS Cost and Usage Report CSV rows for Amazon Bedrock only.
 * Uses lineItem/UnblendedCost as the invoice charge basis; no request IDs are
 * synthesized. Other AWS services are deliberately excluded from this AI ledger.
 */
export function mapAwsBedrockCostUsageReportCsv(csv: string, invoiceId: string, periodStart: string, periodEnd: string): ProviderExportMappingResult {
 if (typeof csv !== 'string' || csv.length > 2_000_000) return { lines: [], errors: ['AWS CUR CSV is empty or exceeds 2 MB'] }
 const start = iso(periodStart), end = iso(periodEnd)
 if (!invoiceId.trim() || !start || !end || end <= start) return { lines: [], errors: ['A valid invoice ID and service period are required'] }
 const parsed = csvRows(csv.replace(/^﻿/, ''))
 if (parsed.error) return { lines: [], errors: [parsed.error] }
 if (parsed.rows.length < 2 || parsed.rows.length > 5001) return { lines: [], errors: ['AWS CUR CSV must contain headers and 1–5000 data rows'] }
 const rawHeaders = parsed.rows[0].map(value => value.trim())
 if (new Set(rawHeaders).size !== rawHeaders.length) return { lines: [], errors: ['AWS CUR CSV has duplicate headers'] }
 // AWS legacy CUR uses slash-delimited column names; CUR 2.0 Data Exports
 // uses snake_case. Normalize both schemas to one internal field contract.
 const aliases: Record<string, string> = {
  identity_line_item_id: 'identity/LineItemId',
  line_item_line_item_type: 'lineItem/LineItemType',
  line_item_unblended_cost: 'lineItem/UnblendedCost',
  line_item_currency_code: 'lineItem/CurrencyCode',
  line_item_product_code: 'lineItem/ProductCode',
  bill_billing_period_start_date: 'bill/BillingPeriodStartDate',
  bill_billing_period_end_date: 'bill/BillingPeriodEndDate',
  line_item_usage_start_date: 'lineItem/UsageStartDate',
  line_item_usage_end_date: 'lineItem/UsageEndDate',
  line_item_usage_type: 'lineItem/UsageType',
  line_item_operation: 'lineItem/Operation',
  line_item_usage_account_id: 'lineItem/UsageAccountId',
  bill_payer_account_id: 'bill/PayerAccountId',
  product_region: 'product/region',
  product_region_code: 'product/regionCode',
  line_item_availability_zone: 'lineItem/AvailabilityZone',
  line_item_resource_id: 'lineItem/ResourceId',
  reservation_reservation_arn: 'reservation/ReservationARN',
  savings_plan_savings_plan_arn: 'savingsPlan/SavingsPlanARN',
  pricing_term: 'pricing/term',
  line_item_line_item_description: 'lineItem/LineItemDescription',
 }
 const headers = rawHeaders.map(header => aliases[header] ?? header)
 if (new Set(headers).size !== headers.length) return { lines: [], errors: ['AWS CUR CSV contains duplicate columns after schema normalization'] }
 const required = ['lineItem/LineItemType', 'lineItem/UnblendedCost', 'lineItem/CurrencyCode', 'lineItem/ProductCode', 'bill/BillingPeriodStartDate', 'bill/BillingPeriodEndDate']
 const missing = required.filter(header => !headers.includes(header))
 if (missing.length) return { lines: [], errors: ['AWS CUR CSV is missing required columns: ' + missing.join(', ')] }
 if (parsed.rows.slice(1).some(row => row.length !== headers.length)) return { lines: [], errors: ['AWS CUR CSV rows have inconsistent column counts'] }
 const records = parsed.rows.slice(1).map(cells => Object.fromEntries(headers.map((header, index) => [header, cells[index]])))
 const lines: AiInvoiceLine[] = []
 const errors: string[] = []
 const fallbackIndexes: number[] = []
 for (const [index, row] of records.entries()) {
  const product = String(row['lineItem/ProductCode'] ?? '').trim()
  // ProductCode is a provider-controlled service identifier; use the exact
  // Bedrock code so unrelated products containing the word cannot enter billing.
  if (product.toLowerCase() !== 'amazonbedrock') continue
  const amount = awsCurAmountMicrousd(row['lineItem/UnblendedCost'])
  const currency = String(row['lineItem/CurrencyCode'] ?? '').trim().toUpperCase()
  const billingStart = iso(row['bill/BillingPeriodStartDate'])
  const billingEnd = iso(row['bill/BillingPeriodEndDate'])
  const rawUsageStart = String(row['lineItem/UsageStartDate'] ?? '').trim()
  const rawUsageEnd = String(row['lineItem/UsageEndDate'] ?? '').trim()
  // An omitted usage boundary may legitimately fall back to the CUR billing
  // period. A supplied but malformed boundary must never be silently replaced.
  const bucketStart = rawUsageStart ? iso(rawUsageStart) : billingStart
  const bucketEnd = rawUsageEnd ? iso(rawUsageEnd) : billingEnd
  if (currency !== 'USD' || amount === null || !billingStart || !billingEnd || billingEnd <= billingStart
    || (rawUsageStart !== '' && !bucketStart) || (rawUsageEnd !== '' && !bucketEnd)
    || !bucketStart || !bucketEnd || bucketEnd <= bucketStart || bucketStart < start || bucketEnd > end
    || billingStart < start || billingEnd > end) {
   errors.push(`Row ${index + 2}: invalid USD Bedrock charge or out-of-period billing bucket`)
   continue
  }
  const itemType = String(row['lineItem/LineItemType'] ?? '').trim()
  const category: AiInvoiceLine['billing_category'] =
   itemType === 'Tax' ? 'tax'
    : itemType === 'Credit' ? 'credit'
    : itemType === 'Refund' ? 'refund'
    : ['Fee', 'RIFee', 'SavingsPlanRecurringFee', 'SavingsPlanUpfrontFee'].includes(itemType) ? 'fee'
    : ['Discount', 'EdpDiscount', 'BundledDiscount', 'PrivateRateDiscount'].includes(itemType) ? 'discount'
    : itemType === 'SavingsPlanNegation' ? 'adjustment'
    : 'usage'
  const dimensions = safeDimensions({
   line_item_type: itemType,
   product_code: product,
   usage_type: row['lineItem/UsageType'] ?? null,
   line_item_description: row['lineItem/LineItemDescription'] ?? itemType,
   operation: row['lineItem/Operation'] ?? null,
   usage_account_id: row['lineItem/UsageAccountId'] ?? null,
   payer_account_id: row['bill/PayerAccountId'] ?? null,
   region: row['product/region'] ?? row['product/regionCode'] ?? null,
   availability_zone: row['lineItem/AvailabilityZone'] ?? null,
   resource_id: row['lineItem/ResourceId'] ?? null,
   reservation_arn: row['reservation/ReservationARN'] ?? null,
   savings_plan_arn: row['savingsPlan/SavingsPlanARN'] ?? null,
   pricing_term: row['pricing/term'] ?? null,
   usage_start: bucketStart,
   usage_end: bucketEnd,
  })
  const sourceLineId = String(row['identity/LineItemId'] ?? '').trim()
  const id = sourceLineId && /^[A-Za-z0-9_.:-]{1,160}$/.test(sourceLineId) ? sourceLineId : ''
  if (!id) fallbackIndexes.push(lines.length)
  lines.push(line({
   provider: 'aws_bedrock', invoiceId, id, start: bucketStart, end: bucketEnd, amount,
   usageType: String(row['lineItem/UsageType'] ?? itemType).slice(0, 200),
   region: typeof dimensions.region === 'string' ? dimensions.region : null,
   description: String(row['lineItem/LineItemDescription'] ?? itemType).slice(0, 300),
   dimensions, category,
  }))
 }
 if (errors.length) return { lines: [], errors }
 if (!lines.length) return { lines: [], errors: ['AWS CUR CSV contains no Amazon Bedrock charge rows'] }
 const fallbackIds = stableLineIds('aws_bedrock_cur', fallbackIndexes.map(index => ({ dimensions: lines[index].dimensions, amountMicrousd: lines[index].amount_microusd })))
 fallbackIndexes.forEach((lineIndex, index) => { lines[lineIndex] = { ...lines[lineIndex], line_item_id: fallbackIds[index] } })
 return { lines, errors: [] }
}

export interface ProviderExportTotalCheck { lineTotalMicrousd: string; expectedTotalMicrousd: string; differenceMicrousd: string; matches: boolean }
/** Compare normalized provider line totals to an independently observed invoice/export total. */
export function validateProviderExportTotal(lines: AiInvoiceLine[], expectedTotalUsd: string | number): ProviderExportTotalCheck | null {
 const expected=amountMicrousd(expectedTotalUsd)
 if(expected===null || !lines.length || lines.some(line=>!Number.isSafeInteger(line.amount_microusd)))return null
 const total=lines.reduce((sum,line)=>sum+BigInt(line.amount_microusd),0n)
 const difference=BigInt(expected)-total
 return {lineTotalMicrousd:total.toString(),expectedTotalMicrousd:String(expected),differenceMicrousd:difference.toString(),matches:difference===0n}
}


/** Maps the OpenAI Organization Costs API response (daily buckets with result rows). */
export function mapOpenAiCostApiReport(report: unknown, invoiceId: string, periodStart: string, periodEnd: string): ProviderExportMappingResult {
 const root = report && typeof report === 'object' && !Array.isArray(report) ? report as JsonRecord : {}
 const buckets = Array.isArray(root.data) ? root.data : null
 if (root.has_more === true) return {lines:[],errors:['OpenAI Costs API report is paginated; import only after all pages are combined']}
 const periodStartIso=iso(periodStart),periodEndIso=iso(periodEnd)
 if(!invoiceId.trim()||!periodStartIso||!periodEndIso||periodEndIso<=periodStartIso)return {lines:[],errors:['A valid invoice ID and service period are required']}
 if (!buckets || !buckets.length || buckets.length > 5000) return {lines:[],errors:['OpenAI Costs API report must contain 1–5000 daily buckets']}
 const rows:JsonRecord[]=[];const errors:string[]=[]
 for(const [bucketIndex,value] of buckets.entries()){
  if(!value||typeof value!=='object'||Array.isArray(value)){errors.push(`Bucket ${bucketIndex+1}: invalid object`);continue}
  const bucket=value as JsonRecord
  const start=iso(bucket.start_time),end=iso(bucket.end_time)
  if(!start||!end||end<=start||start<periodStartIso||end>periodEndIso||!Array.isArray(bucket.results)){errors.push(`Bucket ${bucketIndex+1}: invalid or out-of-period start/end or results`);continue}
  for(const result of bucket.results){
   if(!result||typeof result!=='object'||Array.isArray(result)){errors.push(`Bucket ${bucketIndex+1}: invalid result row`);continue}
   const row=result as JsonRecord
   const amountObject=row.amount&&typeof row.amount==='object'&&!Array.isArray(row.amount)?row.amount as JsonRecord:{}
   if(String(amountObject.currency??'usd').toLowerCase()!=='usd'){errors.push(`Bucket ${bucketIndex+1}: only USD OpenAI cost rows are supported`);continue}
   const amount=amountMicrousd(amountObject.value)
   if(amount===null){errors.push(`Bucket ${bucketIndex+1}: invalid OpenAI amount value`);continue}
   const dimensions=safeDimensions({line_item:row.line_item??null,project_id:row.project_id??null,user_id:row.user_id??null,api_key_id:row.api_key_id??null,api_source:row.api_source??null,service_tier:row.service_tier??null,batch:row.batch??null,quantity:row.quantity??null,quantity_unit:row.quantity_unit??null})
   rows.push({__start:start,__end:end,__amount:amount,__dimensions:dimensions,__line_item:row.line_item??null})
   if(rows.length>5000){errors.push('OpenAI Costs API report exceeds 5000 result rows');break}
  }
 }
 if(errors.length)return {lines:[],errors}
 if(!rows.length)return {lines:[],errors:['OpenAI Costs API report contains no cost result rows']}
 const lines=rows.map(row=>line({
  provider:'openai',invoiceId,id:'',
  start:row.__start as string,end:row.__end as string,amount:row.__amount as number,
  usageType:typeof row.__line_item==='string'?row.__line_item:'cost',
  tier:typeof (row.__dimensions as Record<string,Primitive>).service_tier==='string'?String((row.__dimensions as Record<string,Primitive>).service_tier):(row.__dimensions as Record<string,Primitive>).batch===true?'batch':(row.__dimensions as Record<string,Primitive>).batch===false?'standard':null,
  description:typeof row.__line_item==='string'?row.__line_item:'OpenAI aggregated Costs API line',
  dimensions:row.__dimensions as Record<string,Primitive>,
 }))
 const ids=stableLineIds('openai_api_cost',lines.map(item=>({dimensions:item.dimensions,amountMicrousd:item.amount_microusd})))
 return {lines:lines.map((item,index)=>({...item,line_item_id:ids[index]})),errors:[]}
}
