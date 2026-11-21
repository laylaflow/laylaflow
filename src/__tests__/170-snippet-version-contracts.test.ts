import { describe, it, expect } from 'bun:test'
import fs from 'node:fs'
import { computeSnippetNodeTypes, findUnknownSnippetNodeTypes } from '@/lib/snippets'
import { getNodeTypeConfig } from '@/lib/node-config'
import type { WorkflowNode } from '@/lib/types'

const n = (id: string, type: string, data: Record<string, unknown> = {}): WorkflowNode =>
  ({ id, type: type as never, position: { x: 0, y: 0 }, data })

describe('computeSnippetNodeTypes', () => {
  it('is the canonical sorted distinct summary of the payload', () => {
    const nodes = [n('a', 'slack_message'), n('b', 'http_request'), n('c', 'http_request'), n('d', 'ai_agent')]
    expect(computeSnippetNodeTypes(nodes)).toEqual(['ai_agent', 'http_request', 'slack_message'])
    expect(computeSnippetNodeTypes([])).toEqual([])
  })
  it('counts sub-nodes and hidden legacy types as real component types', () => {
    const nodes = [n('a', 'chat_model'), n('b', 'memory'), n('c', 'trigger'), n('d', 'loop')]
    expect(computeSnippetNodeTypes(nodes)).toEqual(['chat_model', 'loop', 'memory', 'trigger'])
  })
  it('ignores blank or missing types instead of storing empty entries', () => {
    const nodes = [{ id: 'a', type: '', position: { x: 0, y: 0 }, data: {} }, { id: 'b', position: { x: 0, y: 0 }, data: {} }] as unknown as WorkflowNode[]
    expect(computeSnippetNodeTypes(nodes)).toEqual([])
  })
})

describe('findUnknownSnippetNodeTypes', () => {
  it('accepts every type the product can produce: palette, hidden legacy and sub-node types', () => {
    const nodes = [
      n('a', 'http_request'), n('b', 'ai_agent'), n('c', 'chat_model'), n('d', 'tool'),
      n('e', 'data_store'), n('f', 'wait'), n('g', 'transform'), n('h', 'merge'),
      n('i', 'schedule_trigger'), n('j', 'javascript'),
    ]
    expect(findUnknownSnippetNodeTypes(nodes)).toEqual([])
  })
  it('reports the missing/deprecated component case as a sorted distinct list', () => {
    const nodes = [n('a', 'discontinued_step'), n('b', 'http_request'), n('c', 'discontinued_step')]
    expect(findUnknownSnippetNodeTypes(nodes)).toEqual(['discontinued_step'])
  })
  it('does not mutate its input', () => {
    const nodes = [n('a', 'http_request'), n('b', 'no_such_step')]
    findUnknownSnippetNodeTypes(nodes)
    expect(nodes.map(node => String(node.type))).toEqual(['http_request', 'no_such_step'])
  })
})

describe('component registry contract', () => {
  // Work package 2.5 compatibility rule: the step types the snippet/workflow
  // API accepts (WorkflowNodeSchema enum) and the components the node
  // registry knows must match in BOTH directions — otherwise the API would
  // accept a step no canvas can render (enum without config), or the palette
  // would expose a step the API refuses to save (config without enum, the
  // data_store bug: the step rendered and had a registered executor but
  // every workflow save failed validation).
  const enumTypes = () => {
    const validations = fs.readFileSync('src/lib/validations.ts', 'utf8')
    const schemaStart = validations.indexOf('export const WorkflowNodeSchema')
    const enumStart = validations.indexOf('type: z.enum([', schemaStart)
    const enumEnd = validations.indexOf('])', enumStart)
    return [...validations.slice(enumStart, enumEnd).matchAll(/'([^']+)'/g)].map(match => match[1])
  }
  const configuredTypes = () => {
    const config = fs.readFileSync('src/lib/node-config.ts', 'utf8')
    return [...config.matchAll(/\n\s+type: '([a-z_]+)',/g)].map(match => match[1])
  }
  it('every WorkflowNodeSchema enum type has a node-config entry', () => {
    const types = enumTypes()
    expect(types.length).toBeGreaterThanOrEqual(30)
    expect(types.filter(type => !getNodeTypeConfig(type))).toEqual([])
  })
  it('every configured component type is accepted by the schema enum (data_store regression)', () => {
    const inEnum = new Set(enumTypes())
    const missing = configuredTypes().filter(type => !inEnum.has(type))
    expect(missing).toEqual([])
    expect(inEnum.has('data_store')).toBe(true)
  })
})

describe('snippet versioning API shape', () => {
  const list = fs.readFileSync('src/app/api/v1/snippets/route.ts', 'utf8')
  const one = fs.readFileSync('src/app/api/v1/snippets/[id]/route.ts', 'utf8')

  it('POST stamps revision 1 and stores the canonical type summary computed from the sanitized payload', () => {
    const sanitize = list.indexOf('sanitizeSnippetNodes(')
    const insert = list.indexOf('.insert(')
    expect(sanitize).toBeGreaterThan(-1)
    expect(insert).toBeGreaterThan(sanitize)
    expect(list).toContain('content_version: 1')
    expect(list).toContain('node_types: computeSnippetNodeTypes(nodes)')
  })

  it('the summary views expose version, type summary and update time', () => {
    expect(list).toContain("select('id,name,description,node_count,created_by,created_at,content_version,node_types,updated_at')")
    expect(one).toContain('content_version,node_types,updated_at')
  })

  it('PATCH replaces content only as a nodes+edges pair and bumps the revision under a fencing guard', () => {
    expect(one).toContain('export const { GET, PATCH, DELETE }')
    expect(one).toContain("refine(data => (data.nodes === undefined) === (data.edges === undefined)")
    expect(one).toContain("patch.content_version = snippet.content_version + 1")
    expect(one).toContain(".eq('content_version', snippet.content_version)")
    // Metadata-only edits never touch the revision counter.
    const contentBranch = one.slice(one.indexOf('if (parsed.data.nodes !== undefined)'))
    expect(contentBranch).toContain('patch.content_version')
    expect(one).toContain('PGRST116')
    expect(one).toContain('reload the snippets panel and try again')
  })

  it('PATCH re-scrubs the payload before storing, is rate limited and held to the delete rule', () => {
    const patch = one.slice(one.indexOf('async PATCH'), one.indexOf('async DELETE'))
    expect(patch).toContain('sanitizeSnippetNodes(')
    expect(patch).toContain('sanitizeSnippetNodes(')
    const scrub = patch.indexOf('sanitizeSnippetNodes(')
    const write = patch.indexOf('.update(')
    expect(scrub).toBeGreaterThan(-1)
    expect(write).toBeGreaterThan(scrub)
    expect(patch).toContain('checkRateLimit')
    expect(patch).toContain('snippet.created_by')
    expect(patch).toContain("ctx.role !== 'admin'")
  })

  it('every snippet query and write stays organization-scoped', () => {
    for (const src of [list, one]) {
      const queries = src.match(/supabaseAdmin\.from\(TABLES\.workflow_snippets\)/g) ?? []
      const scoped = src.match(/\.eq\('org_id', ctx\.orgId\)|org_id: ctx\.orgId/g) ?? []
      expect(queries.length).toBeGreaterThan(0)
      expect(scoped.length).toBeGreaterThanOrEqual(queries.length)
    }
  })
})

describe('snippet versioning storage contract', () => {
  it('migration 0111 adds the versioned columns, constraints, GIN index and backfill', () => {
    const sql = fs.readFileSync('supabase/migrations/0111_snippet_versioning.sql', 'utf8')
    expect(sql).toContain("add column if not exists content_version integer not null default 1")
    expect(sql).toContain("add column if not exists node_types text[] not null default array[]::text[]")
    expect(sql).toContain('workflow_snippets_content_version_range')
    expect(sql).toContain('workflow_snippets_node_types_cardinality')
    expect(sql).toContain('using gin (node_types)')
    expect(sql).toContain('jsonb_array_elements(s.nodes)')
    expect(sql).not.toContain('disable row level security')
  })

  it('the SQL regression suite is wired into both disposable-database harnesses', () => {
    const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8')
    const script = fs.readFileSync('scripts/test-disposable-db.mjs', 'utf8')
    expect(ci).toContain('scripts/test-disposable-db.mjs') // CI delegates to the canonical harness; the file list is asserted against it
    expect(script).toContain("'supabase/tests/0102_snippet_versioning.sql'")
  })
})

describe('snippets panel affordances', () => {
  const panel = fs.readFileSync('src/components/canvas/snippets-panel.tsx', 'utf8')
  it('checks compatibility at save time with a clear message before the API rejects', () => {
    const save = panel.slice(panel.indexOf('const save ='), panel.indexOf('const insert ='))
    expect(save).toContain('findUnknownSnippetNodeTypes(')
    expect(save).toContain('cannot be saved as a snippet')
  })
  it('warns at insert time when the stored payload contains types this build does not know', () => {
    const insert = panel.slice(panel.indexOf('const insert ='), panel.indexOf('const remove ='))
    expect(insert).toContain('findUnknownSnippetNodeTypes(')
    expect(insert).toContain('toast.warning')
  })
  it('shows the revision a snippet carries', () => {
    expect(panel).toContain('v{item.content_version ?? 1}')
  })
})
