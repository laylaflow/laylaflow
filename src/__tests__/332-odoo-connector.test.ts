import { afterEach, describe, expect, test } from 'bun:test'
import { setPublicHostFetchForTest } from '@/services/connectors/http-client'
import odooConnector from '@/services/connectors/odoo'
import { validateConnectorHostFields } from '@/services/connectors/host-safety'
import { pickConnectorCredentialFields } from '@/services/integration-manager'
import { list } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

afterEach(() => setPublicHostFetchForTest(null))

const AUTH = { type: 'basic_auth' as const, username: 'me@acme.com', password: 'key-123', baseUrl: 'https://acme.odoo.com', database: 'acme' }
const ctx = (auth: Record<string, unknown> = AUTH): ConnectorContext => ({ auth: auth as ConnectorContext['auth'], env: {} })

interface Call { url: string; body: { params: { service: string; method: string; args: unknown[] } } }
/** Fake Odoo: authenticate returns uid, then execute_kw returns `result`. */
function odoo(opts: { uid?: number | false; result?: unknown; error?: string; status?: number } = {}): Call[] {
  const calls: Call[] = []
  setPublicHostFetchForTest(async (url, init) => {
    const body = JSON.parse(String(init?.body))
    calls.push({ url: String(url), body })
    const json = (value: unknown, status = opts.status ?? 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
    if (body.params.method === 'authenticate') return json({ jsonrpc: '2.0', id: 1, result: opts.uid ?? 7 })
    if (opts.error) return json({ jsonrpc: '2.0', id: 1, error: { message: 'Odoo Server Error', data: { message: opts.error } } })
    return json({ jsonrpc: '2.0', id: 1, result: opts.result ?? [] })
  })
  return calls
}
const run = (op: string, input: Record<string, unknown>, auth?: Record<string, unknown>) => odooConnector.operations[op].execute(ctx(auth), input)

describe('Odoo connector', () => {
  test('is in the catalog with server URL and database fields, and the database field is stored', () => {
    const app = list().find(item => item.key === 'odoo')!
    expect(app.logoUrl).toBe('/integrations/odoo.svg')
    expect(app.authTypes).toEqual(['basic_auth'])
    expect(app.inputFields.map(f => f.name)).toEqual(['baseUrl', 'database'])
    expect(app.operations.map(op => op.key).sort()).toEqual(Object.keys(odooConnector.operations).sort())
    expect(pickConnectorCredentialFields({ database: 'acme', baseUrl: 'https://a.odoo.com', junk: 'x' })).toEqual({ database: 'acme', baseUrl: 'https://a.odoo.com' })
    expect(validateConnectorHostFields('odoo', { baseUrl: 'https://10.0.0.1' })).not.toBeNull()
    expect(validateConnectorHostFields('odoo', { baseUrl: 'https://acme.odoo.com' })).toBeNull()
    expect(validateConnectorHostFields('wordpress', { baseUrl: 'http://localhost' })).not.toBeNull()
  })

  test('authenticates, then runs search_read with the uid, the key and bounded arguments', async () => {
    const calls = odoo({ result: [{ id: 1, name: 'Acme' }] })
    const result = await run('list_records', { model: 'res.partner', domain: '[["email","ilike","@acme.com"]]', fields: 'name, email', limit: 5000 })
    expect((result.data as any).records).toEqual([{ id: 1, name: 'Acme' }])
    expect(calls[0].url).toBe('https://acme.odoo.com/jsonrpc')
    expect(calls[0].body.params).toMatchObject({ service: 'common', method: 'authenticate', args: ['acme', 'me@acme.com', 'key-123', {}] })
    const [db, uid, key, model, method, args, kwargs] = calls[1].body.params.args as any[]
    expect([db, uid, key, model, method]).toEqual(['acme', 7, 'key-123', 'res.partner', 'search_read'])
    expect(args).toEqual([[['email', 'ilike', '@acme.com']]])
    expect(kwargs).toEqual({ limit: 100, offset: 0, fields: ['name', 'email'] })
  })

  test('validates model, domain, fields, ids and values before any request', async () => {
    const calls = odoo()
    const bad: [string, Record<string, unknown>, string][] = [
      ['list_records', { model: 'res.partner; drop' }, 'model must be'],
      ['list_records', { model: 'ir.config_parameter' }, 'internal models'],
      ['get_record', { model: 'ir.cron', record_id: 1 }, 'internal models'],
      ['list_records', { model: 'res.partner', domain: 'nope' }, 'valid JSON'],
      ['list_records', { model: 'res.partner', domain: '[["a"]]' }, 'condition'],
      ['list_records', { model: 'res.partner', fields: 'name;x' }, 'fields'],
      ['get_record', { model: 'res.partner', record_id: 'abc' }, 'record_id'],
      ['create_record', { model: 'res.partner', values: '[]' }, 'JSON object'],
      ['create_record', { model: 'res.users', values: '{"login":"x"}' }, 'cannot be changed'],
      ['update_record', { model: 'res.groups', record_id: 1, values: '{"name":"x"}' }, 'cannot be changed'],
      ['update_record', { model: 'res.partner', record_id: 1, values: '{"bad key":1}' }, 'invalid field'],
    ]
    for (const [op, input, text] of bad) expect((await run(op, input)).error).toContain(text)
    expect(calls).toHaveLength(0)
    expect((await run('list_records', { model: 'res.partner' }, { ...AUTH, database: '' })).error).toContain('database')
  })

  test('creates and updates with the right ExecuteKw calls and reads one record', async () => {
    let calls = odoo({ result: 42 })
    expect(((await run('create_record', { model: 'res.partner', values: { name: 'Acme' } })).data as any).id).toBe(42)
    expect((calls[1].body.params.args as any[]).slice(3)).toEqual(['res.partner', 'create', [{ name: 'Acme' }], {}])
    calls = odoo({ result: true })
    const updated = await run('update_record', { model: 'res.partner', record_id: '9', values: '{"phone":"1"}' })
    expect(updated.data).toEqual({ updated: true, id: 9 })
    expect((calls[1].body.params.args as any[]).slice(3, 6)).toEqual(['res.partner', 'write', [[9], { phone: '1' }]])
    odoo({ result: [{ id: 3, name: 'X' }] })
    expect(((await run('get_record', { model: 'res.partner', record_id: 3 })).data as any).record.name).toBe('X')
    odoo({ result: [] })
    expect((await run('get_record', { model: 'res.partner', record_id: 3 })).error).toContain('No record')
  })

  test('reports a refused login, Odoo error text and HTTP failures', async () => {
    odoo({ uid: false })
    const refused = await run('list_records', { model: 'res.partner' })
    expect(refused.error).toContain('refused')
    expect(refused.status).toBe(401)
    odoo({ error: 'Invalid field "zzz" on model "res.partner"' })
    expect((await run('list_records', { model: 'res.partner' })).error).toContain('Invalid field')
    odoo({ status: 502 })
    expect((await run('list_records', { model: 'res.partner' })).error).toContain('502')
  })

  test('testConnection needs every credential field and a working login', async () => {
    odoo()
    expect(await odooConnector.testConnection!(ctx())).toBe(true)
    odoo({ uid: false })
    expect(await odooConnector.testConnection!(ctx())).toBe(false)
    expect(await odooConnector.testConnection!(ctx({ ...AUTH, baseUrl: 'http://10.0.0.1' }))).toBe(false)
  })
})
