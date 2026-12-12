import { createHandlers, ok, badRequest, forbidden, serverError } from '@/lib/api-handler'
import { readBoundedRequestJson } from '@/services/http-utils'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { loadBillingProfile, type BillingProfile } from '@/services/billing-ledger'

const MANAGERS = ['owner', 'admin']
const EMPTY: BillingProfile = { legalName: null, billingEmail: null, addressLine: null, city: null, postalCode: null, country: null, taxId: null }

type Field = { key: keyof BillingProfile; column: string; max: number }
const FIELDS: Field[] = [
  { key: 'legalName', column: 'legal_name', max: 200 }, { key: 'billingEmail', column: 'billing_email', max: 254 },
  { key: 'addressLine', column: 'address_line', max: 300 }, { key: 'city', column: 'city', max: 120 },
  { key: 'postalCode', column: 'postal_code', max: 20 }, { key: 'taxId', column: 'tax_id', max: 40 },
]

/** Billing details shown on receipts. Changing them never rewrites old receipts (each keeps its own snapshot). */
const handlers = createHandlers({
  maxBodyBytes: 4096,
  async GET(_req, ctx) {
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can view billing details')
    return ok((await loadBillingProfile(ctx.orgId)) ?? EMPTY)
  },

  async PUT(req, ctx) {
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can change billing details')
    let input: Record<string, unknown>
    try { input = await readBoundedRequestJson(req, 4096) } catch { return badRequest('Invalid or oversized JSON body') }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return badRequest('Body must be an object')
    const row: Record<string, string | null> = { updated_at: new Date().toISOString() }
    for (const f of FIELDS) {
      const raw = input[f.key]
      if (raw === undefined || raw === null || raw === '') { row[f.column] = null; continue }
      if (typeof raw !== 'string' || raw.trim().length > f.max) return badRequest(`${f.key} must be text of at most ${f.max} characters`)
      row[f.column] = raw.trim().replace(/[\u0000-\u001f\u007f]/g, ' ')
    }
    if (row.billing_email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(row.billing_email)) return badRequest('billingEmail must be an email address')
    const country = input.country
    if (country === undefined || country === null || country === '') row.country = null
    else if (typeof country === 'string' && /^[A-Za-z]{2}$/.test(country.trim())) row.country = country.trim().toUpperCase()
    else return badRequest('country must be a two-letter country code such as NG, KE or DE')
    const { error } = await supabaseAdmin.from(TABLES.organization_billing_profiles).upsert({ org_id: ctx.orgId, ...row }, { onConflict: 'org_id' })
    if (error) { requestLogger(req, ctx).error({ error }, 'Could not save billing details'); return serverError('Could not save billing details') }
    return ok((await loadBillingProfile(ctx.orgId)) ?? EMPTY)
  },
})

export const { GET, PUT } = handlers
