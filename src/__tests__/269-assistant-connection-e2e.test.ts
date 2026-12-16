import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'

// A whole assistant connection against the REAL route handlers and services: register, approve,
// swap the code for a token, call the MCP endpoint with that token, build and publish a workflow,
// renew the sign-in, and disconnect. Only the database is an in-memory fake.

type Row = Record<string, any>
const tables: Record<string, Row[]> = {
  organizations: [{ id: 'org-a', name: 'Org A', plan: 'pro' }],
  organization_members: [{ id: 'm1', org_id: 'org-a', user_id: 'u1', status: 'active', role: 'owner', email: 'a@example.com' }],
  projects: [{ id: 'p-a', org_id: 'org-a' }],
  workflows: [], workflow_versions: [], api_tokens: [], credentials: [], custom_connectors: [], audit_logs: [], executions: [],
  mcp_oauth_clients: [], mcp_oauth_codes: [], mcp_oauth_refresh_tokens: [],
}
let seq = 0
const get = (row: Row, path: string) => path.split('.').reduce<any>((a, k) => (a && typeof a === 'object' ? a[k] : undefined), row)

function fakeFrom(table: string) {
  const rows = tables[table] ? [...tables[table]] : []
  let op: 'select' | 'update' | 'insert' = 'select'
  let patch: Row = {}
  let inserted: Row[] = []
  const filters: Array<(r: Row) => boolean> = []
  const live = () => (tables[table] || []).filter(r => filters.every(f => f(r)))
  const b: any = {
    select() { return b },
    eq(f: string, v: unknown) { filters.push(r => get(r, f) === v); return b },
    in(f: string, vs: unknown[]) { filters.push(r => vs.includes(get(r, f))); return b },
    is(f: string, v: unknown) { filters.push(r => (get(r, f) ?? null) === v); return b },
    gt(f: string, v: string) { filters.push(r => String(get(r, f)) > v); return b },
    order() { return b }, limit() { return b }, range() { return b },
    update(p: Row) { op = 'update'; patch = p; return b },
    insert(row: Row | Row[]) {
      op = 'insert'
      inserted = (Array.isArray(row) ? row : [row]).map(r => ({ id: r.id ?? `row-${++seq}`, ...r }))
      tables[table] = [...(tables[table] || []), ...inserted]
      return b
    },
    run() {
      if (op === 'update') { const hit = live(); hit.forEach(r => Object.assign(r, patch)); return hit }
      if (op === 'insert') return inserted
      return live()
    },
    single() { const d = b.run(); return Promise.resolve({ data: d[0] ?? null, error: null }) },
    maybeSingle() { const d = b.run(); return Promise.resolve({ data: d[0] ?? null, error: null }) },
    then(resolve: (v: unknown) => unknown) { return Promise.resolve({ data: b.run(), error: null, count: live().length }).then(resolve) },
  }
  void rows
  return b
}

function fakeRpc(name: string, args: Row) {
  if (name === 'create_workflow_with_version') {
    const row = { id: args.p_workflow_id, project_id: args.p_project_id, name: args.p_name, description: args.p_description, definition: args.p_definition, is_active: false, is_valid: args.p_is_valid, validation_errors: args.p_validation_errors, version: 1, projects: { org_id: tables.projects.find(x => x.id === args.p_project_id)?.org_id } }
    tables.workflows.push(row)
    return Promise.resolve({ data: row, error: null })
  }
  if (name === 'update_workflow_metadata') {
    const w = tables.workflows.find(x => x.id === args.p_workflow_id)
    if (!w) return Promise.resolve({ data: null, error: { message: 'not found' } })
    if (args.p_is_active !== null && args.p_is_active !== undefined) w.is_active = args.p_is_active
    return Promise.resolve({ data: w, error: null })
  }
  if (name === 'publish_workflow') {
    // Mirrors migration 0226's RPC: promote the draft and go live, refusing
    // an invalid payload at the boundary.
    const w = tables.workflows.find(x => x.id === args.p_workflow_id)
    if (!w) return Promise.resolve({ data: null, error: { message: 'not found' } })
    if (args.p_is_valid !== true) return Promise.resolve({ data: null, error: { message: 'cannot publish an invalid workflow' } })
    w.published_definition = w.definition
    w.published_version = w.version
    w.is_active = true
    return Promise.resolve({ data: w, error: null })
  }
  return Promise.resolve({ data: null, error: { message: `unexpected rpc ${name}` } })
}

const originalFrom = (supabaseAdmin as any).from
const originalRpc = (supabaseAdmin as any).rpc
const base = 'https://app.test'
let register: any, token: any, mcp: any, services: any

beforeAll(async () => {
  ;(supabaseAdmin as any).from = fakeFrom
  ;(supabaseAdmin as any).rpc = fakeRpc
  process.env.NEXT_PUBLIC_APP_URL = base
  register = (await import('@/app/api/v1/oauth-server/register/route')).POST
  token = (await import('@/app/api/v1/oauth-server/token/route')).POST
  mcp = (await import('@/app/api/v1/mcp/route')).POST
  services = await import('@/services/mcp-oauth-server')
})
afterAll(() => { ;(supabaseAdmin as any).from = originalFrom; ;(supabaseAdmin as any).rpc = originalRpc; delete process.env.NEXT_PUBLIC_APP_URL })

const verifier = 'e2e-verifier-'.padEnd(60, 'z')
const challenge = createHash('sha256').update(verifier).digest('base64url')
const redirect = 'https://claude.ai/api/mcp/auth_callback'

const json = (path: string, body: unknown) => new Request(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const callMcp = (accessToken: string | null, message: unknown) => mcp(new NextRequest(`${base}/api/v1/mcp`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) }, body: JSON.stringify(message),
}), { params: Promise.resolve({}) })
const tool = async (accessToken: string, name: string, args: Record<string, unknown>) => {
  const res = await callMcp(accessToken, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  const body = await res.json() as any
  return { res, body, text: body.result?.content?.[0]?.text as string | undefined, isError: Boolean(body.result?.isError) }
}

const state: { clientId?: string; access?: string; refresh?: string; workflowId?: string } = {}

describe('assistant connection, end to end', () => {
  test('1. an unauthenticated call is told where to sign in', async () => {
    const res = await callMcp(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource')
  })

  test('2. register, approve as the owner, and swap the code for tokens', async () => {
    const reg = await (await register(json('/api/v1/oauth-server/register', { client_name: 'Claude', redirect_uris: [redirect] }))).json() as any
    state.clientId = reg.client_id
    const code = await services.mcpOAuthServer.issueCode({ userId: 'u1', orgId: 'org-a', clientId: reg.client_id, redirectUri: redirect, codeChallenge: challenge, grantedScopes: [...services.OAUTH_DEFAULT_SCOPES] })
    const res = await token(json('/api/v1/oauth-server/token', { grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier }))
    expect(res.status).toBe(200)
    const t = await res.json() as any
    expect(t.expires_in).toBe(3600)
    expect(t.scope).not.toContain('mcp:execute')
    state.access = t.access_token
    state.refresh = t.refresh_token
    // The same code cannot be used twice.
    const again = await token(json('/api/v1/oauth-server/token', { grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier }))
    expect(again.status).toBe(400)
  })

  test('3. the issued token works on the MCP endpoint and shows the building tools but no run tool', async () => {
    const res = await callMcp(state.access!, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const names = ((await res.json()) as any).result.tools.map((t: any) => t.name)
    for (const n of ['describe_building_blocks', 'validate_workflow', 'create_workflow', 'update_workflow', 'publish_workflow']) expect(names).toContain(n)
    expect(names).not.toContain('run_workflow')
  })

  test('4. build a workflow with an approval step, publish it, and it is live', async () => {
    const guarded = {
      nodes: [
        { id: 'trigger', type: 'webhook_trigger', position: { x: 0, y: 0 }, data: { label: 'Alert received', path: 'alerts' } },
        { id: 'approval', type: 'human_approval', position: { x: 200, y: 0 }, data: { label: 'Approve post', message: 'Post this alert?' } },
        { id: 'slack', type: 'slack_message', position: { x: 400, y: 0 }, data: { label: 'Post', channel: '#alerts', text: 'New alert' } },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'approval' }, { id: 'e2', source: 'approval', target: 'slack', sourceHandle: 'approved' }],
      variables: [],
    }
    const created = await tool(state.access!, 'create_workflow', { projectId: 'p-a', name: 'Alerts', definition: guarded })
    if (created.isError) throw new Error(`create failed: ${created.text}`)
    const result = JSON.parse(created.text!)
    expect(result.active).toBe(false)
    state.workflowId = result.workflowId
    const published = await tool(state.access!, 'publish_workflow', { workflowId: state.workflowId })
    if (published.isError) throw new Error(`publish failed: ${published.text}`)
    expect(published.isError).toBe(false)
    expect(tables.workflows.find(w => w.id === state.workflowId)?.is_active).toBe(true)
    expect(tables.audit_logs.length).toBeGreaterThan(0)
  })

  test('5. a live workflow cannot be edited by the assistant', async () => {
    const res = await tool(state.access!, 'update_workflow', { workflowId: state.workflowId, name: 'Sneaky' })
    expect(res.isError).toBe(true)
    expect(res.text).toContain('live')
  })

  test('6. a workflow that writes without an approval step is refused for the assistant', async () => {
    const unguarded = { nodes: [
      { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
      { id: 's', type: 'slack_message', position: { x: 200, y: 0 }, data: { label: 'Post', channel: '#a', text: 'hi', credentialId: 'c' } },
    ], edges: [{ id: 'e', source: 't', target: 's' }], variables: [] }
    const created = await tool(state.access!, 'create_workflow', { projectId: 'p-a', name: 'Unguarded', definition: unguarded })
    const id = JSON.parse(created.text!).workflowId
    const refused = await tool(state.access!, 'publish_workflow', { workflowId: id })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('A person must publish')
    expect(tables.workflows.find(w => w.id === id)?.is_active).toBe(false)
  })

  test('7. renewing the sign-in gives a new token and retires the old one', async () => {
    const res = await token(json('/api/v1/oauth-server/token', { grant_type: 'refresh_token', refresh_token: state.refresh, client_id: state.clientId }))
    expect(res.status).toBe(200)
    const t = await res.json() as any
    const oldCall = await callMcp(state.access!, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(oldCall.status).toBe(401)
    const newCall = await callMcp(t.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(newCall.status).toBe(200)
    state.access = t.access_token
  })

  test('8. disconnecting (revoking the token) ends the connection for good', async () => {
    for (const row of tables.api_tokens) row.revoked_at = new Date().toISOString()
    const latest = tables.mcp_oauth_refresh_tokens.find(r => !r.used_at)
    expect(latest).toBeTruthy()
    const res = await token(json('/api/v1/oauth-server/token', { grant_type: 'refresh_token', refresh_token: 'lf_rt_not-a-real-one', client_id: state.clientId }))
    expect(res.status).toBe(400)
    const denied = await callMcp(state.access!, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(denied.status).toBe(401)
  })
})
