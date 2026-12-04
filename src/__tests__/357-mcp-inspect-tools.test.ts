import { describe, expect, test } from 'bun:test'
import { toolsVisibleTo, type McpToolContext } from '@/services/mcp-protocol'
import { readFileSync } from 'node:fs'
import { assertNoPlaceholders, createInspectTools, type InspectDeps, type InspectWorkflowRow, type InspectVersionRow } from '@/services/mcp-inspect-tools'

const def = (extra: Record<string, unknown> = {}) => ({
  nodes: [
    { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
    { id: 'http', type: 'http_request', position: { x: 200, y: 0 }, data: { label: 'Call', url: 'https://example.com', method: 'GET', ...extra } },
  ],
  edges: [{ id: 'e1', source: 'trigger', target: 'http' }],
  variables: [],
})
const wf = (over: Partial<InspectWorkflowRow> = {}): InspectWorkflowRow => ({ id: 'wf-1', projectId: 'p-a', name: 'W', description: '', isActive: false, isValid: true, validationErrors: [], version: 3, definition: def({ apiKey: 'sk-abcdefghijklmnopqrstuvwx' }), updatedAt: null, ...over })

function make(opts: { role?: string | null; workflow?: InspectWorkflowRow; versions?: Record<number, InspectVersionRow> } = {}) {
  const saved: Array<{ version: number; valid: boolean }> = []
  const audits: string[] = []
  const versions = opts.versions ?? { 1: { version: 1, createdAt: 'a', createdBy: 'u1', definition: def() }, 2: { version: 2, createdAt: 'b', createdBy: 'u1', definition: { nodes: 'broken' } }, 3: { version: 3, createdAt: 'c', createdBy: 'u1', definition: def({ extra: 1 }) } }
  const deps: InspectDeps = {
    async getRole() { return opts.role === undefined ? 'owner' : opts.role },
    async loadWorkflow(id, orgId) { return orgId === 'org-a' && id === 'wf-1' ? (opts.workflow ?? wf()) : null },
    async listVersions() { return Object.values(versions).sort((a, b) => b.version - a.version).map(({ definition: _d, ...rest }) => rest) },
    async getVersion(_id, v) { return versions[v] ?? null },
    async loadEvidence() { return null },
    async saveRevision(p) { saved.push({ version: p.version, valid: p.isValid }); return true },
    async audit(e) { audits.push(e.action) },
  }
  const tools = createInspectTools(deps)
  return { deps, tool: (n: string) => tools.find(t => t.name === n)!, saved, audits }
}
const ctx: McpToolContext = { orgId: 'org-a', userId: 'u1', apiTokenId: 't1', scopes: ['mcp:access', 'workflows:read', 'workflows:write'] }

describe('MCP inspect tools', () => {
  test('registered, with the right scopes', () => {
    expect(readFileSync('src/services/mcp-tools.ts', 'utf8')).toContain('...LAYLAFLOW_MCP_INSPECT_TOOLS')
    const all = createInspectTools(make().deps)
    expect(all.find(t => t.name === 'get_workflow')?.requiredScopes).toEqual(['workflows:read'])
    expect(all.find(t => t.name === 'rollback_workflow')?.requiredScopes).toEqual(['workflows:write'])
    const names = toolsVisibleTo(all, ['mcp:access', 'workflows:read']).map(t => t.name)
    expect(names).toContain('get_workflow'); expect(names).toContain('diff_workflow_versions'); expect(names).not.toContain('rollback_workflow')
  })
  test('get_workflow returns the definition with secrets hidden and counts them', async () => {
    const { data } = await make().tool('get_workflow').run({ workflowId: 'wf-1' }, ctx) as { data: any }
    expect(data.definition.nodes[1].data.apiKey).toBe('[REDACTED]')
    expect(data.definition.nodes[1].data.url).toBe('https://example.com')
    expect(data.hiddenSecretValues).toBe(1)
    expect(data.currentVersion).toBe(3)
  })
  test('get_workflow reads an older version and refuses another organization or a missing version', async () => {
    const m = make()
    const { data } = await m.tool('get_workflow').run({ workflowId: 'wf-1', version: 1 }, ctx) as { data: any }
    expect(data.version).toBe(1)
    await expect(m.tool('get_workflow').run({ workflowId: 'wf-1', version: 9 }, ctx)).rejects.toThrow('not found')
    await expect(m.tool('get_workflow').run({ workflowId: 'wf-1' }, { ...ctx, orgId: 'org-b' })).rejects.toThrow('not found')
  })
  test('hidden values cannot be saved back', () => {
    expect(() => assertNoPlaceholders(def({ apiKey: '[REDACTED]' }))).toThrow('REDACTED')
    expect(() => assertNoPlaceholders(def({ note: 'fine' }))).not.toThrow()
  })
  test('lists versions newest first and marks the current one', async () => {
    const { data } = await make().tool('list_workflow_versions').run({ workflowId: 'wf-1' }, ctx) as { data: any }
    expect(data.versions.map((v: any) => v.version)).toEqual([3, 2, 1])
    expect(data.versions[0].current).toBe(true)
  })
  test('diff compares two versions and refuses identical or unknown ones', async () => {
    const m = make()
    const { data } = await m.tool('diff_workflow_versions').run({ workflowId: 'wf-1', baseVersion: 1, headVersion: 3 }, ctx) as { data: any }
    expect(data.base).toBe('v1'); expect(data.head).toBe('v3'); expect(data.diff).toBeTruthy()
    await expect(m.tool('diff_workflow_versions').run({ workflowId: 'wf-1', baseVersion: 1, headVersion: 1 }, ctx)).rejects.toThrow('different')
    await expect(m.tool('diff_workflow_versions').run({ workflowId: 'wf-1', baseVersion: 1, headVersion: 8 }, ctx)).rejects.toThrow('not found')
  })
  test('rollback restores an old version as a new one and never touches a live workflow', async () => {
    const m = make()
    const { data } = await m.tool('rollback_workflow').run({ workflowId: 'wf-1', version: 1 }, ctx) as { data: any }
    expect(data).toMatchObject({ active: false, version: 4, restoredFromVersion: 1, valid: true })
    expect(m.saved).toEqual([{ version: 4, valid: true }]); expect(m.audits).toEqual(['mcp.workflow_rollback'])
    await expect(make({ workflow: wf({ isActive: true }) }).tool('rollback_workflow').run({ workflowId: 'wf-1', version: 1 }, ctx)).rejects.toThrow('live')
    await expect(make({ role: 'member' }).tool('rollback_workflow').run({ workflowId: 'wf-1', version: 1 }, ctx)).rejects.toThrow('owner or admin')
    await expect(m.tool('rollback_workflow').run({ workflowId: 'wf-1', version: 3 }, ctx)).rejects.toThrow('current')
    await expect(m.tool('rollback_workflow').run({ workflowId: 'wf-1', version: 2 }, ctx)).rejects.toThrow('cannot be restored')
  })
})
