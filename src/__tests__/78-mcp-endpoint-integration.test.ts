import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'

// Drives the REAL POST /api/v1/mcp handler, including real API token
// verification and the real scope gate, against an in-memory database that
// holds two organizations so cross-tenant leakage would be visible.

type Row = Record<string, any>

function getPath(obj: Row, path: string): unknown {
  return path.split('.').reduce<any>((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), obj)
}

function makeFakeFrom(tables: Record<string, Row[]>) {
  return (table: string) => {
    let rows = [...(tables[table] || [])]
    let inserted = false
    const builder: any = {
      select() { return builder },
      eq(field: string, value: unknown) { rows = rows.filter((row) => getPath(row, field) === value); return builder },
      in(field: string, values: unknown[]) { rows = rows.filter((row) => values.includes(getPath(row, field))); return builder },
      is() { return builder },
      order() { return builder },
      limit(n: number) { rows = rows.slice(0, n); return builder },
      ilike(field: string, pattern: string) {
        const needle = pattern.replace(/%/g, '').toLowerCase()
        rows = rows.filter((row) => String(getPath(row, field) ?? '').toLowerCase().includes(needle))
        return builder
      },
      update() { return builder },
      insert(row: Row | Row[]) { tables[table] = [...(tables[table] || []), ...(Array.isArray(row) ? row : [row])]; inserted = true; return builder },
      maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
      single() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
      then(resolve: (value: unknown) => unknown) { return Promise.resolve({ data: inserted ? null : rows, error: null }).then(resolve) },
    }
    return builder
  }
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const tokenFor = (label: string) => `lf_live_${label.padEnd(44, 'x')}`
const TOKEN_FULL = tokenFor('full')
const TOKEN_ONLY_MCP = tokenFor('onlymcp')
const TOKEN_NO_MCP = tokenFor('nomcp')
const TOKEN_RUN = tokenFor('canrun')
const TOKEN_RUN_EMPTY = tokenFor('runempty')

const tables: Record<string, Row[]> = {
  api_tokens: [
    { id: 'tok-full', org_id: 'org-a', user_id: 'u1', scopes: ['mcp:access', 'workflows:read', 'executions:read'], token_hash: sha(TOKEN_FULL), expires_at: null, revoked_at: null },
    { id: 'tok-onlymcp', org_id: 'org-a', user_id: 'u1', scopes: ['mcp:access'], token_hash: sha(TOKEN_ONLY_MCP), expires_at: null, revoked_at: null },
    { id: 'tok-nomcp', org_id: 'org-a', user_id: 'u1', scopes: ['workflows:read', 'executions:read'], token_hash: sha(TOKEN_NO_MCP), expires_at: null, revoked_at: null },
    { id: 'tok-run', org_id: 'org-a', user_id: 'u1', scopes: ['mcp:access', 'mcp:execute'], mcp_allowed_workflow_ids: ['w-a'], mcp_runs_need_approval: false, token_hash: sha(TOKEN_RUN), expires_at: null, revoked_at: null },
    { id: 'tok-runempty', org_id: 'org-a', user_id: 'u1', scopes: ['mcp:access', 'mcp:execute'], mcp_allowed_workflow_ids: [], token_hash: sha(TOKEN_RUN_EMPTY), expires_at: null, revoked_at: null },
  ],
  organization_members: [{ org_id: 'org-a', user_id: 'u1', status: 'active', role: 'admin', email: 'a@example.com' }],
  projects: [{ id: 'p-a', org_id: 'org-a' }, { id: 'p-b', org_id: 'org-b' }],
  workflows: [
    { id: 'w-a', name: 'Org A invoice flow', description: '', project_id: 'p-a', version: 1, is_active: true, is_valid: true, last_execution_at: null, updated_at: '2026-01-01' },
    { id: 'w-b', name: 'Org B secret flow', description: '', project_id: 'p-b', version: 1, is_active: true, is_valid: true, last_execution_at: null, updated_at: '2026-01-02' },
  ],
  executions: [
    { id: 'e-a', workflow_id: 'w-a', project_id: 'p-a', workflow_version: 1, status: 'success', triggered_by: 'api', current_node_id: null, error: null, created_at: 'x', started_at: 'x', finished_at: 'x', duration_ms: 5, context: { password: 'hunter2-secret', note: 'visible' }, workflows: { project_id: 'p-a', projects: { org_id: 'org-a' } } },
    { id: 'e-b', workflow_id: 'w-b', project_id: 'p-b', workflow_version: 1, status: 'success', triggered_by: 'api', current_node_id: null, error: null, created_at: 'x', started_at: 'x', finished_at: 'x', duration_ms: 5, context: {}, workflows: { project_id: 'p-b', projects: { org_id: 'org-b' } } },
  ],
  audit_logs: [],
}

let POST: (req: NextRequest) => Promise<Response>
const originalFrom = (supabaseAdmin as any).from

beforeAll(async () => {
  ;(supabaseAdmin as any).from = makeFakeFrom(tables)
  POST = (await import('@/app/api/v1/mcp/route')).POST as unknown as typeof POST
})
afterAll(() => { ;(supabaseAdmin as any).from = originalFrom })

function rpc(token: string | null, message: unknown, extraHeaders: Record<string, string> = {}) {
  return POST(new NextRequest('https://app.test/api/v1/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...extraHeaders },
    body: typeof message === 'string' ? message : JSON.stringify(message),
  }))
}

const toolText = async (res: Response) => JSON.parse(((await res.json()) as any).result.content[0].text)

describe('POST /api/v1/mcp (real handler)', () => {
  test('rejects missing and invalid tokens', async () => {
    expect((await rpc(null, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401)
    expect((await rpc(tokenFor('unknown'), { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401)
  })

  test('a token without mcp:access is refused even with workflow scopes', async () => {
    const res = await rpc(TOKEN_NO_MCP, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(403)
  })

  test('initialize, notification and no-store caching', async () => {
    const init = await rpc(TOKEN_FULL, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    expect(init.status).toBe(200)
    expect(init.headers.get('cache-control')).toContain('no-store')
    expect(((await init.json()) as any).result.serverInfo.name).toBe('laylaflow')
    const note = await rpc(TOKEN_FULL, { jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(note.status).toBe(202)
  })

  test('malformed JSON and cross-origin browsers are rejected', async () => {
    const bad = await rpc(TOKEN_FULL, '{not json')
    expect(bad.status).toBe(400)
    expect(((await bad.json()) as any).error.code).toBe(-32700)
    const cross = await rpc(TOKEN_FULL, { jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })
    expect(cross.status).toBe(403)
  })

  test('tools/list reflects the token scopes', async () => {
    const full = ((await (await rpc(TOKEN_FULL, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as any).result.tools.map((t: any) => t.name)
    // Read-only tools only: this token holds workflows:read and executions:read, not credentials:read, mcp:execute or any write scope.
    expect(full.sort()).toEqual([
      'describe_building_blocks', 'diff_workflow_versions', 'get_data_store', 'get_execution', 'get_git_sync_status', 'get_template', 'get_token_usage',
      'get_workflow', 'get_workflow_triggers', 'list_data_stores', 'list_executions', 'list_files', 'list_templates',
      'list_variables', 'list_workflow_versions', 'list_workflows', 'preview_git_import', 'validate_workflow',
    ])
    const onlyMcp = ((await (await rpc(TOKEN_ONLY_MCP, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as any).result.tools
    expect(onlyMcp).toEqual([])
  })

  test('list_workflows returns only the token organization workflows', async () => {
    const res = await rpc(TOKEN_FULL, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_workflows', arguments: {} } })
    const data = await toolText(res)
    expect(data.workflows.map((w: any) => w.id)).toEqual(['w-a'])
    const searched = await toolText(await rpc(TOKEN_FULL, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_workflows', arguments: { search: 'secret' } } }))
    expect(searched.workflows).toEqual([])
  })

  test('list_workflows refuses a project from another organization', async () => {
    const res = await rpc(TOKEN_FULL, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_workflows', arguments: { projectId: 'p-b' } } })
    const json = (await res.json()) as any
    expect(json.result.isError).toBe(true)
    expect(JSON.stringify(json)).not.toContain('w-b')
  })

  test('get_execution is org scoped and redacts secrets', async () => {
    const own = await toolText(await rpc(TOKEN_FULL, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_execution', arguments: { executionId: 'e-a', includeContext: true } } }))
    expect(own.id).toBe('e-a')
    expect(JSON.stringify(own)).not.toContain('hunter2-secret')
    expect(own.context.note).toBe('visible')
    const withoutContext = await toolText(await rpc(TOKEN_FULL, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_execution', arguments: { executionId: 'e-a' } } }))
    expect(withoutContext.context).toBeUndefined()
    const other = (await (await rpc(TOKEN_FULL, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_execution', arguments: { executionId: 'e-b' } } })).json()) as any
    expect(other.result.isError).toBe(true)
    expect(other.result.content[0].text).toBe('Execution not found')
  })

  test('run_workflow is hidden without mcp:execute and refused for workflows outside the token allowlist', async () => {
    const listed = async (token: string) => ((await (await rpc(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as any).result.tools.map((t: any) => t.name)
    expect(await listed(TOKEN_FULL)).not.toContain('run_workflow')
    expect(await listed(TOKEN_RUN)).toEqual(['run_workflow', 'get_run_request', 'cancel_execution', 'retry_execution'])
    const run = (token: string, workflowId: string) => rpc(token, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'run_workflow', arguments: { workflowId, idempotencyKey: 'k1' } } })
    const hidden = (await (await run(TOKEN_FULL, 'w-a')).json()) as any
    expect(hidden.error.code).toBe(-32602)
    for (const [token, id] of [[TOKEN_RUN, 'w-b'], [TOKEN_RUN_EMPTY, 'w-a'], [TOKEN_RUN, 'does-not-exist']] as const) {
      const res = (await (await run(token, id)).json()) as any
      expect(res.result.isError).toBe(true)
      expect(res.result.content[0].text).toBe('This workflow is not enabled for this token')
    }
    expect(tables.executions.length).toBe(2)
  })

  test('a token without the tool scope cannot call the tool', async () => {
    const res = (await (await rpc(TOKEN_ONLY_MCP, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'list_workflows', arguments: {} } })).json()) as any
    expect(res.error.code).toBe(-32602)
  })

  test('tool calls are audited with the calling token id, and denied runs are recorded as failures', async () => {
    const entries = tables.audit_logs.filter((row) => row.action === 'mcp.tool_call')
    const byToken = (id: string) => entries.filter((row) => row.metadata.apiTokenId === id)
    expect(byToken('tok-full').map((row) => row.resource_id)).toContain('list_workflows')
    expect(byToken('tok-run').length).toBeGreaterThan(0)
    expect(byToken('tok-run').every((row) => row.resource_id === 'run_workflow' && row.metadata.ok === false)).toBe(true)
    // Tokens that never reached a visible tool leave no tool-call entries.
    expect(byToken('tok-nomcp')).toEqual([])
    expect(byToken('tok-onlymcp')).toEqual([])
  })
})
