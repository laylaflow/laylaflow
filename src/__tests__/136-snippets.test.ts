import { describe, it, expect } from 'bun:test'
import fs from 'node:fs'
import { sanitizeSnippetNodes, countDroppedConnections, centreOffset, freeOffset } from '@/lib/snippets'
import { instantiateCanvasClipboard } from '@/lib/canvas-editing'
import type { WorkflowNode } from '@/lib/types'

const n = (id: string, data: Record<string, unknown>, x = 0, y = 0): WorkflowNode => ({ id, type: 'http_request' as never, position: { x, y }, data })

describe('sanitizeSnippetNodes', () => {
  it('drops connections and pinned samples, redacts secrets, keeps the rest', () => {
    const [out] = sanitizeSnippetNodes([n('a', {
      url: 'https://api.example.com/x', method: 'GET', credentialId: 'cred-1', credential_id: 'cred-2',
      pinned: { body: { token: 'live' } },
      headers: { Authorization: 'Bearer abc.def', Accept: 'json' },
      apiKey: 'sk-live', note: 'Call with Bearer abc123xyz please', expression: '$["x"].a',
    })])
    expect(out.data.url).toBe('https://api.example.com/x')
    expect(out.data.method).toBe('GET')
    expect(out.data.expression).toBe('$["x"].a')
    expect('credentialId' in out.data).toBe(false)
    expect('credential_id' in out.data).toBe(false)
    expect('pinned' in out.data).toBe(false)
    expect((out.data.headers as Record<string, string>).Authorization).toBe('[REDACTED]')
    expect((out.data.headers as Record<string, string>).Accept).toBe('json')
    expect(out.data.apiKey).toBe('[REDACTED]')
    expect(String(out.data.note)).not.toContain('abc123xyz')
    expect(JSON.stringify(out)).not.toContain('sk-live')
  })
  it('does not mutate its input and counts dropped connections', () => {
    const input = [n('a', { credentialId: 'c' }), n('b', { credentialId: '  ' }), n('c', {})]
    sanitizeSnippetNodes(input)
    expect(input[0].data.credentialId).toBe('c')
    expect(countDroppedConnections(input)).toBe(1)
  })
})

describe('centreOffset', () => {
  it('moves the snippet so its middle lands on the point', () => {
    const nodes = [n('a', {}, 0, 0), n('b', {}, 400, 200)]
    const off = centreOffset(nodes, { x: 1000, y: 500 })
    const moved = instantiateCanvasClipboard({ nodes, edges: [] }, off).nodes
    const cx = (moved[0].position.x + moved[1].position.x + 200) / 2
    const cy = (moved[0].position.y + moved[1].position.y + 64) / 2
    expect([cx, cy]).toEqual([1000, 500])
    expect(centreOffset([], { x: 5, y: 5 })).toEqual({ x: 0, y: 0 })
  })
})

describe('snippet API shape', () => {
  const list = fs.readFileSync('src/app/api/v1/snippets/route.ts', 'utf8')
  const one = fs.readFileSync('src/app/api/v1/snippets/[id]/route.ts', 'utf8')
  it('scopes every query to the caller organization', () => {
    for (const src of [list, one]) {
      const queries = src.match(/supabaseAdmin\.from\(TABLES\.workflow_snippets\)/g) ?? []
      const scoped = src.match(/\.eq\('org_id', ctx\.orgId\)|org_id: ctx\.orgId/g) ?? []
      expect(queries.length).toBeGreaterThan(0)
      expect(scoped.length).toBeGreaterThanOrEqual(queries.length)
    }
  })
  it('scrubs before storing and checks the author before deleting', () => {
    expect(list.indexOf('sanitizeSnippetNodes(')).toBeGreaterThan(-1)
    expect(list.indexOf('sanitizeSnippetNodes(')).toBeLessThan(list.indexOf('.insert('))
    expect(list).toContain('checkRateLimit')
    expect(one).toContain('snippet.created_by')
    expect(one).toContain("ctx.role !== 'admin'")
  })
  it('the table is created with row level security on and client access revoked', () => {
    const sql = fs.readFileSync('supabase/migrations/0087_workflow_snippets.sql', 'utf8')
    expect(sql).toContain('enable row level security')
    expect(sql).toContain('revoke all on public.workflow_snippets from anon, authenticated')
    expect(sql).toContain('references public.organizations(id) on delete cascade')
    expect(fs.readFileSync('src/lib/db.ts', 'utf8')).toContain("workflow_snippets: 'workflow_snippets'")
  })
})

describe('freeOffset', () => {
  it('uses the centre when it is empty and steps down when it would cover a step', () => {
    const nodes = [n('a', {}, 0, 0), n('b', {}, 300, 0)]
    const centre = { x: 1000, y: 500 }
    expect(freeOffset([], nodes, centre)).toEqual(centreOffset(nodes, centre))
    const base = centreOffset(nodes, centre)
    const covering = [{ position: { x: 0 + base.x, y: 0 + base.y } }]
    const moved = freeOffset(covering, nodes, centre)
    expect(moved.x).toBe(base.x)
    expect(moved.y).toBeGreaterThan(base.y)
    const after = nodes.map(x => ({ x: x.position.x + moved.x, y: x.position.y + moved.y }))
    expect(after.some(p => Math.abs(p.x - covering[0].position.x) < 1 && Math.abs(p.y - covering[0].position.y) < 1)).toBe(false)
  })
})
