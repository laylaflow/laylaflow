import { beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { requiredApiTokenScope } from '@/lib/api-token-scopes'

// REST building-block catalog and Data Store endpoints, as used by ChatGPT Actions.
// They use the same scopes as their MCP tools: workflows:read for reads and
// workflows:write for writes. Tokens without workflows scopes are refused.

const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const READ_TOKEN = `lf_live_${'readonlyscope'.padEnd(44, 'r')}`
const NO_WORKFLOW_TOKEN = `lf_live_${'mcponlyscope'.padEnd(44, 'm')}`

type Row = Record<string, any>
function getPath(obj: Row, path: string): unknown {
  return path.split('.').reduce<any>((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), obj)
}
function makeFakeFrom(tables: Record<string, Row[]>) {
  return (table: string) => {
    let rows = [...(tables[table] || [])]
    const builder: any = {
      select() { return builder },
      eq(field: string, value: unknown) { rows = rows.filter(row => getPath(row, field) === value); return builder },
      in(field: string, values: unknown[]) { rows = rows.filter(row => values.includes(getPath(row, field))); return builder },
      is() { return builder },
      order() { return builder },
      limit(n: number) { rows = rows.slice(0, n); return builder },
      update() { return builder },
      maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
      single() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
      then(resolve: (value: unknown) => unknown) { return Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve) },
    }
    return builder
  }
}

const tables: Record<string, Row[]> = {
  api_tokens: [
    { id: 'tok-read', org_id: 'org-a', user_id: 'u1', scopes: ['workflows:read', 'executions:read'], token_hash: sha(READ_TOKEN), expires_at: null, revoked_at: null },
    { id: 'tok-mcp', org_id: 'org-a', user_id: 'u1', scopes: ['mcp:access'], token_hash: sha(NO_WORKFLOW_TOKEN), expires_at: null, revoked_at: null },
  ],
  organization_members: [{ org_id: 'org-a', user_id: 'u1', status: 'active', role: 'admin', email: 'a@example.com' }],
  organizations: [{ id: 'org-a', plan: 'pro', subscription_status: null, current_period_end: null, settings: {} }],
  projects: [{ id: 'p-a', org_id: 'org-a' }],
  data_stores: [],
}

const originalFrom = (supabaseAdmin as any).from
let building: any
let dataStores: any

beforeAll(async () => {
  ;(supabaseAdmin as any).from = makeFakeFrom(tables)
  building = await import('@/app/api/v1/building-blocks/route')
  dataStores = await import('@/app/api/v1/data-stores/route')
})

function get(path: string, token: string) {
  return new NextRequest(`https://app.test${path}`, { method: 'GET', headers: { authorization: `Bearer ${token}` } })
}

describe('REST scope mapping for the catalog and Data Stores', () => {
  test('building blocks and Data Stores read with workflows:read', () => {
    expect(requiredApiTokenScope('/api/v1/building-blocks', 'GET')).toBe('workflows:read')
    expect(requiredApiTokenScope('/api/v1/data-stores', 'GET')).toBe('workflows:read')
    expect(requiredApiTokenScope('/api/v1/data-stores/s1/rows', 'GET')).toBe('workflows:read')
  })
  test('Data Store writes need workflows:write, and the catalog is read-only', () => {
    expect(requiredApiTokenScope('/api/v1/data-stores', 'POST')).toBe('workflows:write')
    expect(requiredApiTokenScope('/api/v1/data-stores/s1/rows', 'PUT')).toBe('workflows:write')
    expect(requiredApiTokenScope('/api/v1/building-blocks', 'POST')).toBe('workflows:write')
  })
})

describe('GET /api/v1/building-blocks', () => {
  test('returns the node catalog for a token with workflows:read', async () => {
    const res = await building.GET(get('/api/v1/building-blocks', READ_TOKEN))
    expect(res.status).toBe(200)
    const body = await res.json() as { data: { nodes?: Array<{ type: string; sideEffect: unknown }> } }
    expect(Array.isArray(body.data.nodes)).toBe(true)
    expect(body.data.nodes!.length).toBeGreaterThan(0)
    expect(body.data.nodes![0]).toHaveProperty('sideEffect')
  })

  test('returns integrations for section=integrations', async () => {
    const res = await building.GET(get('/api/v1/building-blocks?section=integrations', READ_TOKEN))
    expect(res.status).toBe(200)
    const body = await res.json() as { data: { integrations?: unknown[] } }
    expect(Array.isArray(body.data.integrations)).toBe(true)
  })

  test('an unknown integration is a 400, not a 500', async () => {
    const res = await building.GET(get('/api/v1/building-blocks?section=integrations&integration=does-not-exist', READ_TOKEN))
    expect(res.status).toBe(400)
  })

  test('a token without workflows scopes is refused', async () => {
    const res = await building.GET(get('/api/v1/building-blocks', NO_WORKFLOW_TOKEN))
    expect(res.status).toBe(403)
  })
})

describe('GET /api/v1/data-stores', () => {
  test('a token with workflows:read reaches the handler', async () => {
    const res = await dataStores.GET(get('/api/v1/data-stores', READ_TOKEN))
    expect(res.status).not.toBe(403)
    expect(res.status).not.toBe(401)
  })

  test('a token without workflows scopes is refused', async () => {
    const res = await dataStores.GET(get('/api/v1/data-stores', NO_WORKFLOW_TOKEN))
    expect(res.status).toBe(403)
  })
})
