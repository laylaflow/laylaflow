import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'

// Drives the REAL POST /api/v1/workflows/:id/execute handler with a real API
// token against an in-memory database. API tokens are production runs: they
// serve the published snapshot and require an active workflow (only a
// signed-in user's manual Run may run an inactive one), and a refusal must
// carry its real reason instead of a generic 500.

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
const TOKEN = `lf_live_${'writer'.padEnd(44, 'x')}`

const workflow = (id: string, projectId: string, orgId: string, isActive: boolean, isValid: boolean): Row => ({
  id, name: id, description: '', project_id: projectId, definition: { nodes: [], edges: [], variables: [] }, version: 1,
  is_active: isActive, is_valid: isValid, published_definition: null, published_version: null, validation_errors: [], is_template: false, template_category: null,
  last_execution_at: null, created_at: 'x', updated_at: 'x', projects: { org_id: orgId },
})

const tables: Record<string, Row[]> = {
  api_tokens: [
    { id: 'tok-w', org_id: 'org-a', user_id: 'u1', scopes: ['workflows:write'], token_hash: sha(TOKEN), expires_at: null, revoked_at: null },
  ],
  organization_members: [{ org_id: 'org-a', user_id: 'u1', status: 'active', role: 'admin', email: 'a@example.com' }],
  projects: [{ id: 'p-a', org_id: 'org-a' }, { id: 'p-b', org_id: 'org-b' }],
  organizations: [{ id: 'org-a', plan: 'pro', subscription_status: null, current_period_end: null }],
  workflows: [
    workflow('w-inactive', 'p-a', 'org-a', false, true),
    workflow('w-invalid', 'p-a', 'org-a', true, false),
    workflow('w-inactive-invalid', 'p-a', 'org-a', false, false),
    workflow('w-other-org', 'p-b', 'org-b', false, true),
  ],
  executions: [],
  audit_logs: [],
}

let POST: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
const originalFrom = (supabaseAdmin as any).from

beforeAll(async () => {
  ;(supabaseAdmin as any).from = makeFakeFrom(tables)
  POST = (await import('@/app/api/v1/workflows/[id]/execute/route')).POST as unknown as typeof POST
})
afterAll(() => { ;(supabaseAdmin as any).from = originalFrom })

function executeRaw(id: string, body: string) {
  return POST(
    new NextRequest(`https://app.test/api/v1/workflows/${id}/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body,
    }),
    { params: Promise.resolve({ id }) },
  )
}

function execute(id: string, body: unknown = { triggerType: 'manual' }) {
  return executeRaw(id, JSON.stringify(body))
}

describe('POST /api/v1/workflows/:id/execute gate (API token)', () => {
  test('an API token cannot run an inactive workflow, even with triggerType manual, and gets the real reason', async () => {
    const res = await execute('w-inactive')
    expect(res.status).toBe(409)
    expect(((await res.json()) as any).error).toBe('Workflow is inactive and cannot be executed')
  })

  test('an active workflow with an invalid draft is not gate-refused for a token — the run serves the published snapshot', async () => {
    // Draft / publish model: the published snapshot was validated at publish
    // time, so a draft edit that fails validation can never silence a live
    // API workflow. The gate passes; the in-memory fake cannot run the full
    // engine path, so the run fails after the gate — but never with the
    // gate's refusal.
    const res = await execute('w-invalid')
    const body = ((await res.json()) as any)
    expect(res.status).not.toBe(400)
    expect(res.status).not.toBe(409)
    expect(body.error).not.toBe('Workflow is invalid and cannot be executed')
    expect(body.error).not.toBe('Workflow is inactive and cannot be executed')
  })

  test('inactive and invalid is reported as inactive for a token (established precedence)', async () => {
    const res = await execute('w-inactive-invalid')
    expect(res.status).toBe(409)
  })

  test('another organization workflow is not found and never reveals its state', async () => {
    const res = await execute('w-other-org')
    expect(res.status).toBe(404)
    expect(JSON.stringify(await res.json())).not.toContain('inactive')
  })

  test('malformed JSON is rejected instead of becoming a default manual run', async () => {
    const res = await executeRaw('w-invalid', '{')
    expect(res.status).toBe(400)
    expect(tables.executions).toHaveLength(0)
  })

  test('oversized execution bodies are rejected before JSON buffering', async () => {
    const res = await executeRaw('w-invalid', JSON.stringify({ triggerType: 'manual', triggerData: { large: 'x'.repeat(1024 * 1024) } }))
    expect(res.status).toBe(413)
    expect(tables.executions).toHaveLength(0)
  })

  test('a refused run never creates an execution', async () => {
    await execute('w-inactive')
    await execute('w-invalid')
    expect(tables.executions).toHaveLength(0)
  })
})
