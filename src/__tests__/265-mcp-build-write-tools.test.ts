import { describe, expect, test } from 'bun:test'
import { toolsVisibleTo, type McpToolContext } from '@/services/mcp-protocol'
import { LAYLAFLOW_MCP_TOOLS } from '@/services/mcp-tools'
import { createBuildWriteTools, type BuildWriteDeps, type WorkflowRow } from '@/services/mcp-build-write-tools'

const unguarded = {
  nodes: [
    { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
    { id: 'slack', type: 'slack_message', position: { x: 200, y: 0 }, data: { label: 'Post', channel: '#alerts', text: 'hello', credentialId: 'c-a' } },
  ],
  edges: [{ id: 'e1', source: 'trigger', target: 'slack' }],
  variables: [],
}
const guarded: Record<string, unknown> = {
  nodes: [
    { id: 'trigger', type: 'webhook_trigger', position: { x: 0, y: 0 }, data: { label: 'Alert received', path: 'alerts' } },
    { id: 'approval', type: 'human_approval', position: { x: 200, y: 0 }, data: { label: 'Approve post', message: 'Post this alert?' } },
    { id: 'slack', type: 'slack_message', position: { x: 400, y: 0 }, data: { label: 'Post', channel: '#alerts', text: 'New alert', credentialId: 'c-a' } },
  ],
  edges: [{ id: 'e1', source: 'trigger', target: 'approval' }, { id: 'e2', source: 'approval', target: 'slack', sourceHandle: 'approved' }],
  variables: [],
}

function makeDeps(opts: { role?: string | null; workflows?: WorkflowRow[]; limitOk?: boolean } = {}) {
  const calls: string[] = []
  const store = new Map<string, WorkflowRow>((opts.workflows ?? []).map(w => [w.id, w]))
  const allowlist: string[] = []
  const deps: BuildWriteDeps = {
    async getRole() { return opts.role === undefined ? 'owner' : opts.role },
    async projectInOrg(projectId, orgId) { return orgId === 'org-a' && projectId === 'p-a' },
    async loadWorkflow(id, orgId) { const w = store.get(id); return orgId === 'org-a' && w ? w : null },
    async createWorkflow(p) {
      calls.push('create')
      store.set(p.workflowId, { id: p.workflowId, projectId: p.projectId, name: p.name, isActive: false, isValid: p.isValid, validationErrors: p.validationErrors, version: 1, definition: p.definition })
      return { id: p.workflowId }
    },
    async saveRevision(p) { calls.push('save'); return { id: p.workflowId } },
    async updateMetadata(p) { calls.push(p.isActive ? 'publish' : 'meta'); return { id: p.workflowId } },
    async promoteDraft(p) { calls.push('publish'); return { id: p.workflowId, published_version: 2 } },
    async loadReviewEvidence() { return { credentials: [], customConnectors: [], workflows: [] } },
    async checkActiveLimit() { return opts.limitOk === false ? { allowed: false, reason: 'Plan limit reached' } : { allowed: true } },
    async allowTokenToRun(_t, _o, w) { allowlist.push(w); return true },
    async afterPublish() { calls.push('after') },
    async audit(e) { calls.push(`audit:${e.action}`) },
  }
  const tools = createBuildWriteTools(deps)
  const tool = (name: string) => tools.find(t => t.name === name)!
  return { tool, calls, allowlist, store }
}
const ctx: McpToolContext = { orgId: 'org-a', userId: 'u1', apiTokenId: 't1', scopes: ['mcp:access', 'workflows:write', 'mcp:execute'] }
const row = (over: Partial<WorkflowRow>): WorkflowRow => ({ id: 'wf-1', projectId: 'p-a', name: 'W', isActive: false, isValid: true, validationErrors: [], version: 1, definition: unguarded, ...over })

describe('MCP building tools (write)', () => {
  test('registered and hidden without workflows:write', () => {
    for (const n of ['create_workflow', 'update_workflow', 'publish_workflow']) {
      expect(LAYLAFLOW_MCP_TOOLS.find(t => t.name === n)?.requiredScopes).toEqual(['workflows:write'])
    }
    const visible = toolsVisibleTo(LAYLAFLOW_MCP_TOOLS, ['mcp:access', 'workflows:read']).map(t => t.name)
    expect(visible).not.toContain('create_workflow')
  })

  test('create saves a switched-off workflow and adds it to the run list', async () => {
    const d = makeDeps()
    const { data } = await d.tool('create_workflow').run({ projectId: 'p-a', name: 'Alerts', definition: guarded }, ctx) as { data: any }
    expect(data.active).toBe(false)
    expect(data.valid).toBe(true)
    expect(data.addedToRunList).toBe(true)
    expect(d.allowlist).toEqual([data.workflowId])
    expect(d.calls).toContain('audit:mcp.workflow_create')
  })

  test('create does not touch the run list without mcp:execute', async () => {
    const d = makeDeps()
    const { data } = await d.tool('create_workflow').run({ projectId: 'p-a', name: 'Alerts', definition: guarded }, { ...ctx, scopes: ['mcp:access', 'workflows:write'] }) as { data: any }
    expect(data.addedToRunList).toBe(false)
    expect(d.allowlist).toEqual([])
  })

  test('create refuses members, other orgs projects and bad shapes', async () => {
    await expect(makeDeps({ role: 'member' }).tool('create_workflow').run({ projectId: 'p-a', name: 'X', definition: guarded }, ctx)).rejects.toThrow('owner or admin')
    await expect(makeDeps({ role: null }).tool('create_workflow').run({ projectId: 'p-a', name: 'X', definition: guarded }, ctx)).rejects.toThrow('owner or admin')
    const d = makeDeps()
    await expect(d.tool('create_workflow').run({ projectId: 'p-b', name: 'X', definition: guarded }, ctx)).rejects.toThrow('Project not found')
    await expect(d.tool('create_workflow').run({ projectId: 'p-a', name: 'X', definition: { nodes: 'x' } }, ctx)).rejects.toThrow('workflow shape')
    await expect(d.tool('create_workflow').run({ projectId: 'p-a', name: 'X', definition: guarded, extra: 1 }, ctx)).rejects.toThrow()
    expect(d.calls).not.toContain('create')
  })

  test('update refuses a live workflow and other orgs workflows', async () => {
    const d = makeDeps({ workflows: [row({ isActive: true })] })
    await expect(d.tool('update_workflow').run({ workflowId: 'wf-1', name: 'New' }, ctx)).rejects.toThrow('live')
    await expect(d.tool('update_workflow').run({ workflowId: 'missing', name: 'New' }, ctx)).rejects.toThrow('not found')
    await expect(d.tool('update_workflow').run({ workflowId: 'wf-1' }, ctx)).rejects.toThrow('No workflow fields')
    expect(d.calls).toEqual([])
  })

  test('update saves a new revision or only metadata', async () => {
    const d = makeDeps({ workflows: [row({})] })
    const rev = await d.tool('update_workflow').run({ workflowId: 'wf-1', definition: guarded }, ctx) as { data: any }
    expect(rev.data.version).toBe(2)
    await d.tool('update_workflow').run({ workflowId: 'wf-1', name: 'Renamed' }, ctx)
    expect(d.calls.filter(c => c === 'save' || c === 'meta')).toEqual(['save', 'meta'])
  })

  test('publish refuses an unapproved write and never accepts self-confirmation', async () => {
    const d = makeDeps({ workflows: [row({ definition: unguarded })] })
    await expect(d.tool('publish_workflow').run({ workflowId: 'wf-1', confirmPublish: true }, ctx)).rejects.toThrow()
    await expect(d.tool('publish_workflow').run({ workflowId: 'wf-1' }, ctx)).rejects.toThrow('A person must publish')
    expect(d.calls).not.toContain('publish')
  })

  test('publish switches on an approval guarded workflow', async () => {
    const d = makeDeps({ workflows: [row({ definition: guarded })] })
    const { data } = await d.tool('publish_workflow').run({ workflowId: 'wf-1' }, ctx) as { data: any }
    expect(data.active).toBe(true)
    expect(d.calls).toEqual(expect.arrayContaining(['publish', 'after', 'audit:mcp.workflow_publish']))
  })

  test('publish respects the plan limit, invalid workflows and live ones', async () => {
    await expect(makeDeps({ workflows: [row({ definition: guarded })], limitOk: false }).tool('publish_workflow').run({ workflowId: 'wf-1' }, ctx)).rejects.toThrow('Plan limit')
    await expect(makeDeps({ workflows: [row({ isValid: false, validationErrors: ['x'] })] }).tool('publish_workflow').run({ workflowId: 'wf-1' }, ctx)).rejects.toThrow('errors')
    const live = makeDeps({ workflows: [row({ isActive: true })] })
    const { data } = await live.tool('publish_workflow').run({ workflowId: 'wf-1' }, ctx) as { data: any }
    expect(data.message).toBe('Already live.')
    expect(live.calls).toEqual([])
  })
})
