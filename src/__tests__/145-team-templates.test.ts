import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { supabaseAdmin } from '@/lib/db'
import { stripTemplateSecrets } from '@/lib/template-sanitize'
import { CreateTeamTemplateSchema } from '@/lib/validations'

type Row = Record<string, any>

// Tiny in-memory stand-in for supabaseAdmin.from(): filters, insert, delete, count.
function makeDb(tables: Record<string, Row[]>) {
  return (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let del = false, insertRow: Row | null = null, countMode = false, head = false
    const rows = () => (tables[table] ??= [])
    const matched = () => rows().filter((r) => filters.every((f) => f(r)))
    const run = () => {
      if (del) { const hit = matched(); tables[table] = rows().filter((r) => !hit.includes(r)); return { data: hit, error: null } }
      if (insertRow) { rows().push(insertRow); return { data: [insertRow], error: null } }
      const hit = matched()
      return { data: head ? null : hit, error: null, ...(countMode ? { count: hit.length } : {}) }
    }
    const b: any = {
      select(_c?: string, o?: { count?: string; head?: boolean }) { if (o?.count) countMode = true; if (o?.head) head = true; return b },
      eq(f: string, v: unknown) { filters.push((r) => r[f] === v); return b },
      gt(f: string, v: string) { filters.push((r) => String(r[f]) > v); return b },
      in(f: string, vs: unknown[]) { filters.push((r) => vs.includes(r[f])); return b },
      or() { return b }, order() { return b }, range() { return b }, ilike() { return b }, limit() { return b },
      delete() { del = true; return b }, insert(r: Row) { insertRow = { ...r }; return b },
      maybeSingle() { const r = run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }) },
      single() { return b.maybeSingle() },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
}

let server: ReturnType<typeof Bun.serve>
let sign: (userId: string) => Promise<string>
const savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
const original = (supabaseAdmin as any).from
beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ keys: [jwk] }) })
  const base = `http://127.0.0.1:${server.port}`
  process.env.NEXT_PUBLIC_SUPABASE_URL = base
  sign = (id) => new SignJWT({ email: `${id}@example.com` }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setSubject(id).setIssuer(`${base}/auth/v1`).setAudience('authenticated').setIssuedAt().setExpirationTime('10m').sign(privateKey)
})
afterAll(() => {
  ;(supabaseAdmin as any).from = original
  server?.stop(true)
  if (savedUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl
})

const node = (id: string, type: string, data: Row = {}) => ({ id, type, position: { x: 0, y: 0 }, data })
const def = () => ({
  nodes: [
    node('t', 'manual_trigger'),
    node('legacy', 'spreadsheet', { credential_id: 'legacy-credential-secret', spreadsheet: 'legacy-sheet-id', operation: 'read_rows' }),
    node('s', 'spreadsheet', { credentialId: 'cred-1', spreadsheet: 'https://docs.google.com/spreadsheets/d/abc123/edit', operation: 'read_rows' }),
    node('m', 'gmail_send', { credentialId: 'cred-2', to: 'boss@example.com', subject: 'Hi' }),
    node('g', 'gmail_send', { to: '{{ s.records }}' }),
    node('h', 'http_request', { url: 'https://api.example.com/v1/items?key=SECRET', headers: { Authorization: 'Bearer x', 'X-Api-Key': 'k', Accept: 'application/json' } }),
    node('p', 'http_request', { url: 'https://api.example.com/v1/items', headers: {} }),
    node('c', 'custom_connector', { connectorId: 'cc-1', operation: 'op' }),
    node('sub', 'sub_workflow', { workflowId: 'wf-9' }),
    node('ai', 'openai_completion', { prompt: 'Summarise this', credentialId: 'cred-3' }),
  ],
  edges: [],
})

describe('stripTemplateSecrets', () => {
  const byId = (d: any, id: string) => d.nodes.find((n: any) => n.id === id).data
  test('clears connections, sheet links, recipients, connectors and sub-workflows', () => {
    const { definition, cleared } = stripTemplateSecrets(def() as any)
    expect(byId(definition, 's')).toMatchObject({ credentialId: '', spreadsheet: '', operation: 'read_rows' })
    expect(byId(definition, 'legacy')).toMatchObject({ credential_id: '', spreadsheet: '' })
    expect(byId(definition, 'm')).toMatchObject({ credentialId: '', to: '', subject: 'Hi' })
    expect(byId(definition, 'c')).toMatchObject({ connectorId: '', operation: '' })
    expect(byId(definition, 'sub').workflowId).toBe('')
    expect(byId(definition, 'ai').credentialId).toBe('')
    expect(cleared).toEqual(expect.arrayContaining(['connections', 'spreadsheet links', 'email recipients', 'custom connectors', 'sub-workflows', 'request addresses', 'secret headers']))
  })
  test('drops secret headers and addresses with query strings, keeps harmless ones', () => {
    const { definition } = stripTemplateSecrets(def() as any)
    expect(byId(definition, 'h')).toEqual({ url: '', headers: { Accept: 'application/json' } })
    expect(byId(definition, 'p').url).toBe('https://api.example.com/v1/items')
  })
  test('keeps a recipient that is a reference, and prompts', () => {
    const { definition } = stripTemplateSecrets(def() as any)
    expect(byId(definition, 'g').to).toBe('{{ s.records }}')
    expect(byId(definition, 'ai').prompt).toBe('Summarise this')
  })
  test('does not mutate its input and reports nothing for a clean workflow', () => {
    const input = def()
    const copy = JSON.stringify(input)
    stripTemplateSecrets(input as any)
    expect(JSON.stringify(input)).toBe(copy)
    expect(stripTemplateSecrets({ nodes: [node('t', 'manual_trigger')], edges: [] } as any).cleared).toEqual([])
  })
})

describe('CreateTeamTemplateSchema', () => {
  test('rejects an empty workflow and applies defaults', () => {
    expect(CreateTeamTemplateSchema.safeParse({ name: 'X', definition: { nodes: [], edges: [] } }).success).toBe(false)
    const ok = CreateTeamTemplateSchema.safeParse({ name: 'X', definition: { nodes: [node('t', 'manual_trigger')], edges: [] } })
    expect(ok.success).toBe(true)
    if (ok.success) expect(ok.data).toMatchObject({ description: '', category: 'Team' })
  })
})

const world = (role: string, extra: Row[] = []) => {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: 'u1', org_id: 'org-a', email: 'u1@example.com' }],
    organization_members: [{ id: 'm1', org_id: 'org-a', user_id: 'u1', role, status: 'active', email: 'u1@example.com' }],
    workflow_templates: [
      { id: 'tpl-a', org_id: 'org-a', name: 'Mine', is_public: false, definition: { nodes: [node('legacy-read', 'integration_action', { integration: 'hubspot', operation: 'get_contact', credential_id: 'old-secret' })], edges: [] } },
      { id: 'tpl-b', org_id: 'org-b', name: 'Theirs', is_public: false },
      { id: 'pub', org_id: null, name: 'Public', is_public: true },
      ...extra,
    ],
    audit_logs: [],
    organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }],
  }
  ;(supabaseAdmin as any).from = makeDb(tables)
  return tables
}
const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown, id?: string) => {
  const headers: Record<string, string> = { authorization: `Bearer ${await sign('u1')}` }
  if (body) headers['content-type'] = 'application/json'
  const req = new NextRequest(`https://app.test${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const mod = id ? await import('@/app/api/v1/templates/[id]/route') : await import('@/app/api/v1/templates/route')
  const res: Response = await (mod as any)[method](req, { params: Promise.resolve(id ? { id } : {}) } as any)
  return { status: res.status, body: await res.json() }
}

describe('team template routes', () => {
  test('an owner saves a template: it is stored private, for their org, and sanitized', async () => {
    const t = world('owner')
    const r = await call('POST', '/api/v1/templates', { name: 'Weekly report', definition: def() })
    expect(r.status).toBe(201)
    expect(r.body.data.cleared).toContain('connections')
    const row = t.workflow_templates.find((x) => x.name === 'Weekly report')!
    expect(row).toMatchObject({ org_id: 'org-a', is_public: false, created_by: 'u1', category: 'Team' })
    expect(row.id.startsWith('tpl-')).toBe(true)
    expect(JSON.stringify(row.definition)).not.toContain('cred-1')
    expect(JSON.stringify(row.definition)).not.toContain('legacy-credential-secret')
    expect(JSON.stringify(row.definition)).not.toContain('SECRET')
    expect(JSON.stringify(row.definition)).not.toContain('boss@example.com')
  })
  test('a member cannot save or delete', async () => {
    const t = world('member')
    expect((await call('POST', '/api/v1/templates', { name: 'X', definition: def() })).status).toBe(403)
    expect((await call('DELETE', '/api/v1/templates/tpl-a', undefined, 'tpl-a')).status).toBe(403)
    expect(t.workflow_templates).toHaveLength(3)
  })
  test('an empty workflow is rejected', async () => {
    world('admin')
    expect((await call('POST', '/api/v1/templates', { name: 'X', definition: { nodes: [], edges: [] } })).status).toBe(400)
  })
  test('the 100 template limit is enforced', async () => {
    const many = Array.from({ length: 99 }, (_, i) => ({ id: `f${i}`, org_id: 'org-a', name: `f${i}`, is_public: false }))
    world('owner', many) // 1 own + 99 = 100
    const r = await call('POST', '/api/v1/templates', { name: 'One too many', definition: def() })
    expect(r.status).toBe(400)
    expect(r.body.error?.message ?? r.body.error).toContain('100')
  })
  test('scope=org lists only this organization\'s own templates', async () => {
    world('member')
    const r = await call('GET', '/api/v1/templates?scope=org&limit=100')
    expect(r.status).toBe(200)
    expect(r.body.data.data.map((x: Row) => x.id)).toEqual(['tpl-a'])
    expect(r.body.data.data[0].definition.nodes[0].data.credential_id).toBe('')
    expect(JSON.stringify(r.body.data)).not.toContain('old-secret')
  })
  test('delete removes only an own template; others get 404', async () => {
    const t = world('owner')
    expect((await call('DELETE', '/api/v1/templates/tpl-b', undefined, 'tpl-b')).status).toBe(404)
    expect((await call('DELETE', '/api/v1/templates/pub', undefined, 'pub')).status).toBe(404)
    expect(t.workflow_templates).toHaveLength(3)
    expect((await call('DELETE', '/api/v1/templates/tpl-a', undefined, 'tpl-a')).status).toBe(200)
    expect(t.workflow_templates.map((x) => x.id)).toEqual(['tpl-b', 'pub'])
  })
})
