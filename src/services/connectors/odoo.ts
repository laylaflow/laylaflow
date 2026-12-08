import { fetchToPublicHost } from './http-client'
import { publicHttpsBaseUrl } from './host-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { recordProbeFailure } from './probe-diagnostics'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Odoo connector: the customer's own Odoo (Odoo.sh, Odoo Online or self-hosted) through its external
 * JSON-RPC API. Auth: the login (email), an API key from Preferences > Account Security (used as the
 * password) and the database name. The server is a host the customer chose, so it is https-only and
 * public (publicHttpsBaseUrl) and every request goes through the DNS-pinned fetchToPublicHost.
 * API: https://www.odoo.com/documentation/latest/developer/reference/external_api.html
 *
 * Any model can be read or written, as the API key's user could do in Odoo itself. Two guards remain:
 * internal models (ir.*, which hold server actions, scheduled jobs and system parameters) are never
 * reachable, and user/group records cannot be written, so a workflow cannot grant itself rights.
 */
const MODEL = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/
const WRITE_BLOCKED = /^(res\.users|res\.groups)(\.|$)/
const MAX_VALUE_KEYS = 100

class OdooInputError extends Error {}

function siteUrl(ctx: ConnectorContext): string {
  return publicHttpsBaseUrl((ctx.auth as Record<string, unknown>).baseUrl || (ctx.auth as Record<string, unknown>).site || '')
}

function credentials(ctx: ConnectorContext): { login: string; key: string; db: string } {
  const auth = ctx.auth as Record<string, unknown>
  return {
    login: String(auth.username || ''),
    key: String(auth.password || auth.apiKey || ''),
    db: String(auth.database || auth.db || ''),
  }
}

function modelName(input: Record<string, unknown>, write: boolean): string {
  const model = String(input.model ?? '').trim()
  if (!MODEL.test(model) || model.length > 100) throw new OdooInputError('model must be an Odoo model name such as res.partner or sale.order')
  if (model.startsWith('ir.')) throw new OdooInputError('Odoo internal models (ir.*) are not available from workflows')
  if (write && WRITE_BLOCKED.test(model)) throw new OdooInputError('Users and groups cannot be changed from a workflow')
  return model
}

function recordId(input: Record<string, unknown>): number {
  const id = Number(input.record_id ?? input.id)
  if (!Number.isInteger(id) || id < 1 || id > 2_000_000_000) throw new OdooInputError('record_id (a whole number) is required')
  return id
}

function parseJson(value: unknown, what: string): unknown {
  if (typeof value !== 'string') return value
  const text = value.trim()
  if (!text) return undefined
  try { return JSON.parse(text) } catch { throw new OdooInputError(`${what} must be valid JSON`) }
}

function fieldList(input: Record<string, unknown>): string[] {
  const raw = Array.isArray(input.fields) ? input.fields : String(input.fields ?? '').split(',')
  const fields = raw.map(value => String(value).trim()).filter(Boolean)
  if (fields.some(field => !/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i.test(field))) throw new OdooInputError('fields must be field names separated by commas, for example name,email,phone')
  return fields.slice(0, 60)
}

function domainList(input: Record<string, unknown>): unknown[] {
  const domain = parseJson(input.domain, 'domain') ?? []
  if (!Array.isArray(domain) || domain.length > 50) throw new OdooInputError('domain must be a JSON list of conditions, for example [["email","ilike","@acme.com"]]')
  for (const term of domain) {
    const ok = typeof term === 'string' ? ['&', '|', '!'].includes(term) : Array.isArray(term) && term.length === 3 && typeof term[0] === 'string' && typeof term[1] === 'string'
    if (!ok) throw new OdooInputError('Each domain condition must look like ["field","operator",value]')
  }
  return domain
}

function valuesObject(input: Record<string, unknown>): Record<string, unknown> {
  const values = parseJson(input.values, 'values')
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new OdooInputError('values must be a JSON object, for example {"name":"Acme","email":"a@acme.com"}')
  const keys = Object.keys(values as object)
  if (keys.length === 0) throw new OdooInputError('Give at least one field in values')
  if (keys.length > MAX_VALUE_KEYS || keys.some(key => !/^[a-z_][a-z0-9_]*$/i.test(key))) throw new OdooInputError('values has an invalid field name or too many fields')
  return values as Record<string, unknown>
}

async function rpc(ctx: ConnectorContext, service: 'common' | 'object', method: string, args: unknown[]): Promise<{ result?: unknown; error?: string; response?: Response }> {
  const base = siteUrl(ctx)
  if (!base) return { error: 'Odoo server URL is required (an https address, for example https://mycompany.odoo.com)' }
  const response = await fetchToPublicHost(`${base}/jsonrpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service, method, args }, id: 1 }),
    signal: ctx.signal ?? AbortSignal.timeout(30000),
  })
  const data = await readBoundedJson<Record<string, unknown>>(response)
  if (!response.ok) return { error: `Odoo API error ${response.status}`, response }
  const err = data?.error as { message?: unknown; data?: { message?: unknown } } | undefined
  if (err) {
    const message = typeof err.data?.message === 'string' && err.data.message ? err.data.message : typeof err.message === 'string' ? err.message : 'Odoo request failed'
    return { error: message.slice(0, 500), response }
  }
  return { result: data?.result, response }
}

async function execute(ctx: ConnectorContext, model: string, method: string, args: unknown[], kwargs: Record<string, unknown> = {}): Promise<ConnectorResponse> {
  const { login, key, db } = credentials(ctx)
  if (!login || !key || !db) return { data: null, error: 'Odoo login, API key and database name are required' }
  try {
    const auth = await rpc(ctx, 'common', 'authenticate', [db, login, key, {}])
    if (auth.error) return { data: null, error: auth.error, ...(auth.response ? providerStatusFields(auth.response.status, auth.response.headers.get('retry-after')) : {}) }
    const uid = Number(auth.result)
    if (!Number.isInteger(uid) || uid < 1) return { data: null, error: 'Odoo refused the login, API key or database name', ...providerStatusFields(401, null) }
    const result = await rpc(ctx, 'object', 'execute_kw', [db, uid, key, model, method, args, kwargs])
    if (result.error) return { data: null, error: result.error, ...(result.response ? providerStatusFields(result.response.status, result.response.headers.get('retry-after')) : {}) }
    return { data: result.result }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Odoo request failed' }
  }
}

function guarded(run: () => Promise<ConnectorResponse>): Promise<ConnectorResponse> {
  return run().catch(err => ({ data: null, error: err instanceof OdooInputError ? err.message : err instanceof Error ? err.message : 'Odoo request failed' }))
}

const odooConnector: ConnectorDefinition = {
  key: 'odoo',
  name: 'Odoo',
  operations: {
    list_records: {
      name: 'List Records',
      description: 'Search records of any Odoo model, for example res.partner (contacts), sale.order, product.template',
      execute: (ctx, input) => guarded(async () => {
        const model = modelName(input, false)
        const fields = fieldList(input)
        const limit = clampPageSize(Number(input.limit || 20), { fallback: 20, max: 100 })
        const offset = Math.max(0, Math.min(Math.floor(Number(input.offset || 0)) || 0, 1_000_000))
        const kwargs: Record<string, unknown> = { limit, offset }
        if (fields.length) kwargs.fields = fields
        if (typeof input.order === 'string' && /^[a-z_][a-z0-9_]*( (asc|desc))?(, ?[a-z_][a-z0-9_]*( (asc|desc))?)*$/i.test(input.order.trim())) kwargs.order = input.order.trim()
        const result = await execute(ctx, model, 'search_read', [domainList(input)], kwargs)
        return result.error ? result : { data: { records: Array.isArray(result.data) ? result.data : [] } }
      }),
    },
    get_record: {
      name: 'Get Record',
      description: 'Get one record by ID',
      execute: (ctx, input) => guarded(async () => {
        const model = modelName(input, false)
        const fields = fieldList(input)
        const result = await execute(ctx, model, 'read', [[recordId(input)]], fields.length ? { fields } : {})
        if (result.error) return result
        const record = Array.isArray(result.data) ? result.data[0] : null
        return record ? { data: { record } } : { data: null, error: 'No record with that ID' }
      }),
    },
    create_record: {
      name: 'Create Record',
      description: 'Create a record in any Odoo model. Writes data — put a Human Approval step before this.',
      execute: (ctx, input) => guarded(async () => {
        const model = modelName(input, true)
        const result = await execute(ctx, model, 'create', [valuesObject(input)])
        return result.error ? result : { data: { id: result.data } }
      }),
    },
    update_record: {
      name: 'Update Record',
      description: 'Change fields of one record. Writes data — put a Human Approval step before this.',
      execute: (ctx, input) => guarded(async () => {
        const model = modelName(input, true)
        const id = recordId(input)
        const result = await execute(ctx, model, 'write', [[id], valuesObject(input)])
        return result.error ? result : { data: { updated: result.data === true, id } }
      }),
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const { login, key, db } = credentials(ctx)
    if (!login || !key || !db || !siteUrl(ctx)) return false
    try {
      const auth = await rpc(ctx, 'common', 'authenticate', [db, login, key, {}])
      return !auth.error && Number(auth.result) > 0
    } catch (probeError) { recordProbeFailure('odoo', probeError); return false }
  },
}

export default odooConnector
