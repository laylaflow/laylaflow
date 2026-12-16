import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { allowlistPermits } from '@/services/token-workflow-allowlist'

// Drives the REAL REST handlers with API tokens against an in-memory database.
// A token created with an allowlist (mcp_allowed_workflow_ids) may change,
// publish, run or test only those workflows. Anything else is refused with 403
// before any state changes. A token without an allowlist keeps its scopes' reach.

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
      update(patch: Row) {
        for (const row of tables[table] || []) if (rows.includes(row)) Object.assign(row, patch)
        return builder
      },
      insert(row: Row | Row[]) { tables[table] = [...(tables[table] || []), ...(Array.isArray(row) ? row : [row])]; inserted = true; return builder },
      maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
      single() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
      then(resolve: (value: unknown) => unknown) { return Promise.resolve({ data: inserted ? null : rows, error: null }).then(resolve) },
    }
    return builder
  }
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const RESTRICTED = `lf_live_${'restricted'.padEnd(44, 'x')}`
const UNRESTRICTED = `lf_live_${'unrestricted'.padEnd(44, 'y')}`
const SCOPES = ['workflows:read', 'workflows:write', 'executions:read', 'executions:write', 'approvals:read', 'approvals:write', 'mcp:access', 'mcp:execute']

const workflow = (id: string): Row => ({
  id, name: id, description: '', project_id: 'p-a', definition: { nodes: [], edges: [], variables: [] }, version: 1,
  is_active: true, is_valid: true, published_definition: { nodes: [], edges: [], variables: [] }, published_version: 1, validation_errors: [], is_template: false,
  template_category: null, last_execution_at: null, created_at: 'x', updated_at: 'x', projects: { org_id: 'org-a' },
})

function freshTables(): Record<string, Row[]> {
  return {
    api_tokens: [
      { id: 'tok-restricted', org_id: 'org-a', user_id: 'u1', scopes: SCOPES, token_hash: sha(RESTRICTED), expires_at: null, revoked_at: null, mcp_allowed_workflow_ids: ['w-allowed'] },
      { id: 'tok-free', org_id: 'org-a', user_id: 'u1', scopes: SCOPES, token_hash: sha(UNRESTRICTED), expires_at: null, revoked_at: null },
    ],
    organization_members: [{ org_id: 'org-a', user_id: 'u1', status: 'active', role: 'admin', email: 'a@example.com' }],
    projects: [{ id: 'p-a', org_id: 'org-a' }],
    organizations: [{ id: 'org-a', plan: 'pro', subscription_status: null, current_period_end: null, settings: {} }],
    workflows: [workflow('w-allowed'), workflow('w-other')],
    executions: [
      { id: 'ex-other', org_id: 'org-a', workflow_id: 'w-other', project_id: 'p-a', status: 'failed', created_by: 'u1', trigger_data: {} },
    ],
    human_approvals: [
      { id: 'ap-other', org_id: 'org-a', execution_id: 'ex-other', requested_by: 'u1', status: 'pending', request_data: {} },
    ],
    audit_logs: [],
    workflow_test_runs: [],
  }
}

let tables = freshTables()
const originalFrom = (supabaseAdmin as any).from
const modules: Record<string, any> = {}

beforeAll(async () => {
  ;(supabaseAdmin as any).from = makeFakeFrom(tables)
  modules.workflow = await import('@/app/api/v1/workflows/[id]/route')
  modules.publish = await import('@/app/api/v1/workflows/[id]/publish/route')
  modules.execute = await import('@/app/api/v1/workflows/[id]/execute/route')
  modules.tests = await import('@/app/api/v1/workflows/[id]/tests/route')
  modules.testNode = await import('@/app/api/v1/workflows/[id]/test-node/route')
  modules.rollback = await import('@/app/api/v1/workflows/[id]/rollback/route')
  modules.retry = await import('@/app/api/v1/executions/[id]/retry/route')
  modules.approval = await import('@/app/api/v1/approvals/[id]/route')
})
afterAll(() => { ;(supabaseAdmin as any).from = originalFrom })

beforeAll(() => { tables = freshTables() })

// A 403 from the allowlist, not from a scope or role check, with its specific message.
async function expectAllowlistDenied(res: Response) {
  expect(res.status).toBe(403)
  const body = await res.json() as { error?: string }
  expect(body.error ?? '').toMatch(/not allowed/)
}

function call(token: string, mod: any, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, params: Record<string, string>, body: unknown = {}) {
  const handler = mod[method] as (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
  return handler(
    new NextRequest(`https://app.test${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve(params) },
  )
}

describe('per-token workflow allowlist (REST)', () => {
  test('a token with an allowlist cannot update a workflow outside it', async () => {
    const before = JSON.stringify(tables.workflows.find(w => w.id === 'w-other'))
    const res = await call(RESTRICTED, modules.workflow, 'PUT', '/api/v1/workflows/w-other', { id: 'w-other' }, { name: 'renamed' })
    await expectAllowlistDenied(res)
    expect(JSON.stringify(tables.workflows.find(w => w.id === 'w-other'))).toBe(before)
  })

  test('a token with an allowlist cannot delete a workflow outside it', async () => {
    const res = await call(RESTRICTED, modules.workflow, 'DELETE', '/api/v1/workflows/w-other', { id: 'w-other' })
    await expectAllowlistDenied(res)
    expect(tables.workflows.some(w => w.id === 'w-other')).toBe(true)
  })

  test('a token with an allowlist cannot publish a workflow outside it', async () => {
    const res = await call(RESTRICTED, modules.publish, 'POST', '/api/v1/workflows/w-other/publish', { id: 'w-other' })
    await expectAllowlistDenied(res)
  })

  test('a token with an allowlist cannot run a workflow outside it', async () => {
    const res = await call(RESTRICTED, modules.execute, 'POST', '/api/v1/workflows/w-other/execute', { id: 'w-other' }, { triggerType: 'manual' })
    await expectAllowlistDenied(res)
    expect(tables.executions.filter(e => e.workflow_id === 'w-other')).toHaveLength(1)
  })

  test('a token with an allowlist cannot start a test run outside it', async () => {
    const res = await call(RESTRICTED, modules.tests, 'POST', '/api/v1/workflows/w-other/tests', { id: 'w-other' }, { input: {} })
    await expectAllowlistDenied(res)
    expect(tables.workflow_test_runs).toHaveLength(0)
  })

  test('a token with an allowlist cannot test a single step outside it', async () => {
    const res = await call(RESTRICTED, modules.testNode, 'POST', '/api/v1/workflows/w-other/test-node', { id: 'w-other' }, { nodeId: 'n1' })
    await expectAllowlistDenied(res)
  })

  test('a token with an allowlist cannot roll back a workflow outside it', async () => {
    const res = await call(RESTRICTED, modules.rollback, 'POST', '/api/v1/workflows/w-other/rollback', { id: 'w-other' }, { version: 1 })
    await expectAllowlistDenied(res)
  })

  test('a token with an allowlist cannot retry a run of a workflow outside it', async () => {
    const res = await call(RESTRICTED, modules.retry, 'POST', '/api/v1/executions/ex-other/retry', { id: 'ex-other' })
    await expectAllowlistDenied(res)
  })

  test('a token with an allowlist cannot decide an approval for a run of a workflow outside it', async () => {
    const res = await call(RESTRICTED, modules.approval, 'PATCH', '/api/v1/approvals/ap-other', { id: 'ap-other' }, { decision: 'approve' })
    await expectAllowlistDenied(res)
    expect(tables.human_approvals.find(a => a.id === 'ap-other')?.status).toBe('pending')
  })

  test('a token with an allowlist is not refused for a workflow inside it', async () => {
    const res = await call(RESTRICTED, modules.workflow, 'PUT', '/api/v1/workflows/w-allowed', { id: 'w-allowed' }, {})
    expect([401, 403]).not.toContain(res.status)
  })

  test('a token without an allowlist keeps its scopes reach, as before', async () => {
    const res = await call(UNRESTRICTED, modules.workflow, 'PUT', '/api/v1/workflows/w-other', { id: 'w-other' }, {})
    expect([401, 403]).not.toContain(res.status)
  })

  test('a missing execution is not reported as forbidden to a restricted token by a crash', async () => {
    const res = await call(RESTRICTED, modules.retry, 'POST', '/api/v1/executions/does-not-exist/retry', { id: 'does-not-exist' })
    expect(res.status).not.toBe(500)
  })
})

describe('allowlistPermits (pure decision)', () => {
  test('no allowlist permits any workflow', () => {
    expect(allowlistPermits(null, 'w-anything')).toBe(true)
  })

  test('an allowlist permits only its own workflows, including an empty allowlist', () => {
    expect(allowlistPermits(['w-a'], 'w-a')).toBe(true)
    expect(allowlistPermits(['w-a'], 'w-b')).toBe(false)
    expect(allowlistPermits([], 'w-a')).toBe(false)
  })
})
