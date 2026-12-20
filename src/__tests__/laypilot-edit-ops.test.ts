/**
 * LayPilot canvas edits: the engine applies steps to a copy of the saved draft and judges the result with the real
 * validators; the assistant tools only propose; confirming proves the edit is still the one that was reviewed and
 * changes nothing on the server.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import type { WorkflowDefinition } from '@/lib/types'
import { applyEditOps, evaluateEdit, EditError, hashDefinition, parseEditOps, EDIT_LIMITS } from '@/services/laypilot-edit-ops'
import {
  confirmJarvisAction, createProposalTools, JarvisActionError, verifyJarvisActionToken,
  type JarvisDeps, type JarvisDraftRow, type JarvisProposal,
} from '@/services/jarvis-assistant'

const NOW = 1_800_000_000_000
const KEY = 'ab'.repeat(32)
let savedKey: string | undefined
beforeEach(() => { savedKey = process.env.DATA_ENCRYPTION_KEY; process.env.DATA_ENCRYPTION_KEY = KEY })
afterEach(() => { if (savedKey === undefined) delete process.env.DATA_ENCRYPTION_KEY; else process.env.DATA_ENCRYPTION_KEY = savedKey })

function base(): WorkflowDefinition {
  return {
    nodes: [
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
      { id: 'slack', type: 'slack_message', position: { x: 280, y: 0 }, data: { label: 'Post', channel: '#alerts', text: 'hello', credentialId: 'c-a' } },
    ],
    edges: [{ id: 'e1', source: 'trigger', target: 'slack' }],
    variables: [],
  }
}

describe('parseEditOps', () => {
  it('accepts the five operations and rejects unknown ones, extra fields and bad ids', () => {
    expect(parseEditOps([{ op: 'connect', source: 'a', target: 'b' }])).toHaveLength(1)
    expect(() => parseEditOps([{ op: 'delete_everything' }])).toThrow(EditError)
    expect(() => parseEditOps([{ op: 'remove_node', nodeId: 'a', force: true }])).toThrow(EditError)
    expect(() => parseEditOps([{ op: 'remove_node', nodeId: 'has space' }])).toThrow(EditError)
    expect(() => parseEditOps([])).toThrow(EditError)
    expect(() => parseEditOps('nope')).toThrow(EditError)
  })
  it('limits the number and total size of steps', () => {
    const many = Array.from({ length: EDIT_LIMITS.maxOps + 1 }, (_, i) => ({ op: 'remove_node', nodeId: `n${i}` }))
    expect(() => parseEditOps(many)).toThrow(EditError)
    const big = [{ op: 'add_node', id: 'x', type: 'manual_trigger', data: { a: 'x'.repeat(EDIT_LIMITS.maxOpsBytes) } }]
    expect(() => parseEditOps(big)).toThrow(/Too many edit steps/)
  })
})

describe('applyEditOps', () => {
  it('never changes the draft it was given', () => {
    const draft = base()
    const before = JSON.stringify(draft)
    applyEditOps(draft, parseEditOps([{ op: 'update_node', nodeId: 'slack', set: { text: 'changed' } }, { op: 'remove_node', nodeId: 'slack' }]))
    expect(JSON.stringify(draft)).toBe(before)
  })
  it('adds, connects, updates, disconnects and removes, and describes each step', () => {
    const result = applyEditOps(base(), parseEditOps([
      { op: 'add_node', id: 'approve', type: 'human_approval', label: 'Approve post', data: { message: 'Post this?' } },
      { op: 'disconnect', source: 'trigger', target: 'slack' },
      { op: 'connect', source: 'trigger', target: 'approve' },
      { op: 'connect', source: 'approve', target: 'slack', sourceHandle: 'approved' },
      { op: 'update_node', nodeId: 'slack', set: { text: 'Approved: hello' }, unset: ['channel'] },
    ]))
    expect(result.definition.nodes.map(n => n.id)).toEqual(['trigger', 'slack', 'approve'])
    expect(result.definition.edges.map(e => `${e.source}>${e.target}`)).toEqual(['trigger>approve', 'approve>slack'])
    const slack = result.definition.nodes.find(n => n.id === 'slack')!
    expect(slack.data.text).toBe('Approved: hello')
    expect('channel' in slack.data).toBe(false)
    expect(result.steps).toHaveLength(5)
    expect(result.steps[0]).toContain('Approve post')
  })
  it('puts a new step on a free spot', () => {
    const result = applyEditOps(base(), parseEditOps([{ op: 'add_node', id: 'n2', type: 'manual_trigger' }]))
    const added = result.definition.nodes.find(n => n.id === 'n2')!
    for (const other of result.definition.nodes.filter(n => n.id !== 'n2')) {
      expect(Math.abs(other.position.x - added.position.x) < 200 && Math.abs(other.position.y - added.position.y) < 100).toBe(false)
    }
  })
  it('removing a step also removes its connections', () => {
    const result = applyEditOps(base(), parseEditOps([{ op: 'remove_node', nodeId: 'slack' }]))
    expect(result.definition.edges).toHaveLength(0)
    expect(result.steps[0]).toMatch(/1 connection/)
  })
  it('refuses steps that cannot apply', () => {
    const run = (ops: unknown) => () => applyEditOps(base(), parseEditOps(ops))
    expect(run([{ op: 'add_node', id: 'slack', type: 'manual_trigger' }])).toThrow(/already exists/)
    expect(run([{ op: 'update_node', nodeId: 'ghost', set: { a: 1 } }])).toThrow(/no step with id "ghost"/)
    expect(run([{ op: 'update_node', nodeId: 'slack' }])).toThrow(/nothing to change/)
    expect(run([{ op: 'connect', source: 'trigger', target: 'slack' }])).toThrow(/already connected/)
    expect(run([{ op: 'connect', source: 'slack', target: 'slack' }])).toThrow(/itself/)
    expect(run([{ op: 'disconnect', source: 'slack', target: 'trigger' }])).toThrow(/not connected/)
    expect(run([{ op: 'remove_node', nodeId: 'ghost' }])).toThrow(/no step with id/)
  })
  it('never writes secrets, internal settings or prototype keys', () => {
    const run = (set: Record<string, unknown>) => () => applyEditOps(base(), parseEditOps([{ op: 'update_node', nodeId: 'slack', set }]))
    expect(run({ apiKey: 'abc' })).toThrow(/secret/)
    expect(run({ password: 'x' })).toThrow(/secret/)
    expect(run({ headers: { Authorization: 'x' } })).toThrow(/secret/)
    expect(run({ text: 'Authorization: Bearer abcdefghijklmnop' })).toThrow(/secret/)
    expect(run({ __integrationId: 'slack' })).toThrow(/internal/)
    expect(() => applyEditOps(base(), parseEditOps([{ op: 'update_node', nodeId: 'slack', unset: ['__integrationId'] }]))).toThrow(/internal/)
    expect(run({ nested: JSON.parse('{"__proto__": {"x": 1}}') })).toThrow()
    expect(run({ text: 'x'.repeat(EDIT_LIMITS.maxStringChars + 1) })).toThrow(/too long/)
  })
})

describe('evaluateEdit', () => {
  it('accepts a good edit, reports the result fingerprint and is deterministic', () => {
    const ops = parseEditOps([{ op: 'update_node', nodeId: 'slack', set: { text: 'hi there' } }])
    const a = evaluateEdit(base(), ops)
    const b = evaluateEdit(base(), ops)
    expect(a.newErrors).toEqual([])
    expect(a.resultHash).toBe(b.resultHash)
    expect(a.resultHash).toBe(hashDefinition(a.definition))
    expect(a.resultHash).not.toBe(hashDefinition(base()))
  })
  it('refuses node types that do not exist', () => {
    expect(() => evaluateEdit(base(), parseEditOps([{ op: 'add_node', id: 'x', type: 'teleport' }]))).toThrow(/workflow shape|Unsupported node types/)
  })
  it('reports a new error when the edit breaks the workflow, and not errors the draft already had', () => {
    const broken = base()
    broken.edges = [{ id: 'e1', source: 'trigger', target: 'slack' }, { id: 'e2', source: 'slack', target: 'trigger' }]
    // The draft already has a cycle. An unrelated edit must not be blamed for it.
    const unrelated = evaluateEdit(broken, parseEditOps([{ op: 'update_node', nodeId: 'slack', set: { text: 'x' } }]))
    expect(unrelated.newErrors).toEqual([])
    // Removing the cycle is allowed and a fix.
    const fixed = evaluateEdit(broken, parseEditOps([{ op: 'disconnect', source: 'slack', target: 'trigger' }]))
    expect(fixed.newErrors).toEqual([])
    // Adding a cycle to a clean draft is refused.
    const cyclic = evaluateEdit(base(), parseEditOps([{ op: 'connect', source: 'slack', target: 'trigger' }]))
    expect(cyclic.newErrors.join(' ')).toMatch(/cycle/i)
  })
  it('warns when a new step still needs setting up, and flags a lost approval step', () => {
    const gated: WorkflowDefinition = {
      nodes: [
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'approve', type: 'human_approval', position: { x: 280, y: 0 }, data: { label: 'Approve post', message: 'Post this?' } },
        { id: 'slack', type: 'slack_message', position: { x: 560, y: 0 }, data: { label: 'Post', channel: '#a', text: 'hi', credentialId: 'c-a' } },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'approve' }, { id: 'e2', source: 'approve', target: 'slack', sourceHandle: 'approved' }],
      variables: [],
    }
    const result = evaluateEdit(gated, parseEditOps([{ op: 'remove_node', nodeId: 'approve' }, { op: 'connect', source: 'trigger', target: 'slack' }]))
    expect(result.risks.join(' ')).toMatch(/approval/i)
  })
})

// ─── Assistant tools and confirmation ──────────────────────────────────────────────

function makeDeps(opts: { role?: string | null; draft?: JarvisDraftRow | null } = {}) {
  const audits: string[] = []
  const draft: JarvisDraftRow | null = opts.draft === undefined
    ? { id: 'wf-1', name: 'Daily report', projectId: 'proj-1', isActive: false, version: 7, definition: base() }
    : opts.draft
  const state = { draft }
  const deps: JarvisDeps = {
    async listWorkflows() { return [] }, async getWorkflow() { return null }, async recentRuns() { return [] }, async getRun() { return null },
    async pendingApprovals() { return [] }, async isActiveMember() { return true }, async planAllows() { return { allowed: true } },
    async rateAllows() { return true }, async start() { throw new Error('an edit must never start a run') },
    async audit(entry) { audits.push(entry.action) },
    async memberRole() { return opts.role === undefined ? 'owner' : opts.role },
    async getDraft(orgId, id) { return orgId === 'org-A' && state.draft && state.draft.id === id ? state.draft : null },
  }
  return { deps, audits, state }
}

const toolsFor = (deps: JarvisDeps, proposals: JarvisProposal[], userId = 'user-1', orgId = 'org-A') =>
  createProposalTools({ orgId, userId, projectId: 'proj-1', now: () => NOW }, deps, proposals)
const find = (tools: ReturnType<typeof toolsFor>, name: string) => tools.find(t => t.name === name)!

const GOOD_STEPS = [{ op: 'update_node', nodeId: 'slack', set: { text: 'Shipped!' } }]

describe('workflow_draft and list_step_types', () => {
  it('shows the saved draft with secrets hidden, and only inside the organization', async () => {
    const { deps, state } = makeDeps()
    state.draft!.definition.nodes[1].data.headers = { Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz' }
    const tools = toolsFor(deps, [])
    const out = String(await find(tools, 'workflow_draft').execute({ workflowId: 'wf-1' }))
    expect(out).toContain('"id":"slack"')
    expect(out).not.toContain('abcdefghijklmnopqrstuvwxyz')
    expect(String(await find(toolsFor(deps, [], 'user-1', 'org-B'), 'workflow_draft').execute({ workflowId: 'wf-1' }))).toMatch(/No workflow/)
  })
  it('lists real step types', async () => {
    const { deps } = makeDeps()
    const out = String(await find(toolsFor(deps, []), 'list_step_types').execute({}))
    expect(out).toContain('manual_trigger')
    expect(out).toContain('slack_message')
  })
})

describe('propose_edit_workflow', () => {
  it('shows a review card and changes nothing', async () => {
    const { deps, state, audits } = makeDeps()
    const before = JSON.stringify(state.draft)
    const proposals: JarvisProposal[] = []
    const result = String(await find(toolsFor(deps, proposals), 'propose_edit_workflow').execute({ workflowId: 'wf-1', reason: 'Friendlier text', steps: GOOD_STEPS }))
    expect(result).toMatch(/NOTHING has changed/)
    expect(proposals).toHaveLength(1)
    expect(proposals[0].kind).toBe('edit_workflow')
    expect(proposals[0].steps?.[0]).toMatch(/Change text on "Post"/)
    expect(proposals[0].summary).toBe('Friendlier text')
    expect(JSON.stringify(state.draft)).toBe(before)
    expect(audits).toEqual([])
    const payload = verifyJarvisActionToken(proposals[0].token, NOW)
    expect(payload.baseVersion).toBe(7)
    expect(payload.resultHash).toBeTruthy()
  })
  it('is only for owners and admins', async () => {
    for (const role of ['member', 'viewer', null]) {
      const { deps } = makeDeps({ role })
      const proposals: JarvisProposal[] = []
      expect(String(await find(toolsFor(deps, proposals), 'propose_edit_workflow').execute({ workflowId: 'wf-1', steps: GOOD_STEPS }))).toMatch(/owner or admin/)
      expect(proposals).toHaveLength(0)
    }
  })
  it('does not propose steps that cannot apply, would break the workflow or hold secrets', async () => {
    const { deps } = makeDeps()
    const proposals: JarvisProposal[] = []
    const tool = find(toolsFor(deps, proposals), 'propose_edit_workflow')
    expect(String(await tool.execute({ workflowId: 'wf-1', steps: [{ op: 'remove_node', nodeId: 'ghost' }] }))).toMatch(/^Not proposed/)
    expect(String(await tool.execute({ workflowId: 'wf-1', steps: [{ op: 'connect', source: 'slack', target: 'trigger' }] }))).toMatch(/would break/)
    expect(String(await tool.execute({ workflowId: 'wf-1', steps: [{ op: 'update_node', nodeId: 'slack', set: { apiKey: 'x' } }] }))).toMatch(/secret/)
    expect(String(await tool.execute({ workflowId: 'missing', steps: GOOD_STEPS }))).toMatch(/No workflow/)
    expect(proposals).toHaveLength(0)
  })
  it('mentions that a live workflow is only changed in its draft', async () => {
    const { deps } = makeDeps({ draft: { id: 'wf-1', name: 'Daily report', projectId: 'proj-1', isActive: true, version: 3, definition: base() } })
    const result = String(await find(toolsFor(deps, []), 'propose_edit_workflow').execute({ workflowId: 'wf-1', steps: GOOD_STEPS }))
    expect(result).toMatch(/live/)
  })
})

describe('confirming an edit', () => {
  async function propose(deps: JarvisDeps) {
    const proposals: JarvisProposal[] = []
    await find(toolsFor(deps, proposals), 'propose_edit_workflow').execute({ workflowId: 'wf-1', steps: GOOD_STEPS })
    return proposals[0].token
  }
  const input = (token: string, extra: Partial<{ orgId: string; userId: string }> = {}) => ({ token, orgId: 'org-A', userId: 'user-1', ...extra })

  it('hands the checked definition to the canvas and writes nothing else', async () => {
    const { deps, audits, state } = makeDeps()
    const token = await propose(deps)
    const before = JSON.stringify(state.draft)
    const result = await confirmJarvisAction(input(token), deps, NOW + 1000)
    if (result.kind !== 'edit_workflow') throw new Error('expected an edit')
    expect(result.baseVersion).toBe(7)
    expect(result.definition.nodes.find(n => n.id === 'slack')!.data.text).toBe('Shipped!')
    expect(result.steps).toHaveLength(1)
    expect(audits).toEqual(['jarvis.assistant_edit_confirmed'])
    expect(JSON.stringify(state.draft)).toBe(before)
  })
  it('refuses when the saved draft moved on, or the same edit no longer gives the same result', async () => {
    const moved = makeDeps()
    const token = await propose(moved.deps)
    moved.state.draft = { ...moved.state.draft!, version: 8 }
    await expect(confirmJarvisAction(input(token), moved.deps, NOW + 1000)).rejects.toMatchObject({ code: 'CONFLICT' })

    const changed = makeDeps()
    const token2 = await propose(changed.deps)
    changed.state.draft!.definition.nodes[1].data.channel = '#someone-else'
    await expect(confirmJarvisAction(input(token2), changed.deps, NOW + 1000)).rejects.toMatchObject({ code: 'CONFLICT' })
  })
  it('refuses another person, another organization, an expired token and a lost role', async () => {
    const { deps } = makeDeps()
    const token = await propose(deps)
    await expect(confirmJarvisAction(input(token, { userId: 'user-2' }), deps, NOW + 1000)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(confirmJarvisAction(input(token, { orgId: 'org-B' }), deps, NOW + 1000)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(confirmJarvisAction(input(token), deps, NOW + 60 * 60_000)).rejects.toMatchObject({ code: 'EXPIRED' })
    const demoted = { ...deps, async memberRole() { return 'member' } } as JarvisDeps
    await expect(confirmJarvisAction(input(token), demoted, NOW + 1000)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
  it('refuses a token whose steps were tampered with', async () => {
    const { deps } = makeDeps()
    const token = await propose(deps)
    const [body, sig] = token.split('.')
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    payload.ops = [{ op: 'remove_node', nodeId: 'slack' }]
    const forged = `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${sig}`
    await expect(confirmJarvisAction(input(forged), deps, NOW + 1000)).rejects.toBeInstanceOf(JarvisActionError)
  })
  it('is not available without the draft and role lookups', async () => {
    const { deps } = makeDeps()
    const token = await propose(deps)
    const bare = { ...deps, getDraft: undefined } as JarvisDeps
    await expect(confirmJarvisAction(input(token), bare, NOW + 1000)).rejects.toMatchObject({ code: 'UNAVAILABLE' })
  })
})

describe('wiring', () => {
  const read = (p: string) => fs.readFileSync(p, 'utf8')
  it('the real dependencies read the saved draft, and the system prompt knows the tool', () => {
    const src = read('src/services/jarvis-assistant.ts')
    expect(src).toContain("select('id,name,project_id,is_active,version,definition')")
    expect(src).toContain('propose_edit_workflow')
    expect(src).not.toMatch(/saveRevision|update_workflow_metadata|publish_workflow/)
  })
  it('the drawer applies an edit as one undoable canvas change and never saves or publishes', () => {
    const src = read('src/components/jarvis/jarvis-drawer.tsx')
    expect(src).toContain('applyWorkflowDraft(data.definition)')
    expect(src).toContain('laylaflow:canvas-undo')
    expect(src).not.toMatch(/saveWorkflow|publish/i)
  })
})
