/**
 * LayPilot reads through the same tools as the MCP server, but only the ones named on purpose. These tests pin the
 * allowlist, the "every MCP tool is decided" rule, the read-only scopes and the safety of the wrapper.
 */
import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import { LAYLAFLOW_MCP_TOOLS } from '@/services/mcp-tools'
import { McpToolError, type McpToolContext, type McpToolDefinition } from '@/services/mcp-protocol'
import {
  createCapabilityTools, EXCLUDED_CAPABILITIES, LAYPILOT_READ_SCOPES, READ_CAPABILITIES, selectReadTools,
} from '@/services/laypilot-capabilities'
import { runJarvisTurn } from '@/services/jarvis-assistant-turn'
import type { JarvisDeps } from '@/services/jarvis-assistant'
import type { ReActResult } from '@/services/ai-orchestrator'

const names = LAYLAFLOW_MCP_TOOLS.map(tool => tool.name)

describe('the registry', () => {
  it('every MCP tool is either offered to LayPilot or excluded with a reason, never both', () => {
    const undecided = names.filter(n => !(n in READ_CAPABILITIES) && !(n in EXCLUDED_CAPABILITIES))
    expect(undecided).toEqual([])
    const both = names.filter(n => n in READ_CAPABILITIES && n in EXCLUDED_CAPABILITIES)
    expect(both).toEqual([])
  })
  it('lists no tool the MCP server does not have', () => {
    const known = new Set(names)
    expect(Object.keys(READ_CAPABILITIES).filter(n => !known.has(n))).toEqual([])
    expect(Object.keys(EXCLUDED_CAPABILITIES).filter(n => !known.has(n))).toEqual([])
  })
  it('only offers tools that need read scopes', () => {
    const allowed = new Set<string>([...LAYPILOT_READ_SCOPES, 'credentials:read'])
    for (const tool of selectReadTools(LAYLAFLOW_MCP_TOOLS)) {
      for (const scope of tool.requiredScopes) expect(allowed.has(scope)).toBe(true)
      expect(tool.requiredScopes.some(s => s.endsWith(':write') || s === 'mcp:execute')).toBe(false)
    }
    expect(LAYPILOT_READ_SCOPES.some(s => s.endsWith(':write') || s.includes('execute'))).toBe(false)
  })
  it('never offers a tool that writes, runs, publishes or calls GitHub', () => {
    const offered = new Set(selectReadTools(LAYLAFLOW_MCP_TOOLS).map(t => t.name))
    for (const name of ['run_workflow', 'create_workflow', 'update_workflow', 'publish_workflow', 'rollback_workflow', 'test_workflow', 'test_node', 'cancel_execution', 'retry_execution', 'set_variable', 'create_data_store', 'export_to_git', 'import_from_git', 'preview_git_import']) {
      expect(offered.has(name)).toBe(false)
    }
  })
})

function fakeTool(over: Partial<McpToolDefinition> & { run?: McpToolDefinition['run'] } = {}): McpToolDefinition {
  return {
    name: 'get_workflow', title: 't', description: 'Read a workflow.', inputSchema: { type: 'object', properties: {} },
    requiredScopes: ['workflows:read'], async run() { return { data: { ok: true } } }, ...over,
  }
}
const find = (tools: ReturnType<typeof createCapabilityTools>, name: string) => tools.find(t => t.name === name)!

describe('createCapabilityTools', () => {
  it('runs as the signed-in person with read scopes only and no API token', async () => {
    let seen: McpToolContext | null = null
    const tools = createCapabilityTools({ orgId: 'org-A', userId: 'user-1' }, [fakeTool({ async run(_a, ctx) { seen = ctx; return { data: { ok: true } } } })])
    expect(await find(tools, 'get_workflow').execute({ workflowId: 'x' })).toBe('{"ok":true}')
    expect(seen!.orgId).toBe('org-A')
    expect(seen!.userId).toBe('user-1')
    expect([...seen!.scopes]).toEqual([...LAYPILOT_READ_SCOPES])
    expect(seen!.apiTokenId).toBe('layPilot-session')
  })
  it('skips names that are not on the allowlist and names LayPilot already has', () => {
    const tools = createCapabilityTools({ orgId: 'o', userId: 'u' }, [fakeTool(), fakeTool({ name: 'delete_everything' }), fakeTool({ name: 'get_execution' })], new Set(['get_execution']))
    expect(tools.map(t => t.name)).toEqual(['get_workflow'])
  })
  it('never offers an allowlisted name that needs a write scope', () => {
    const tools = createCapabilityTools({ orgId: 'o', userId: 'u' }, [fakeTool({ requiredScopes: ['workflows:write'] }), fakeTool({ name: 'get_execution', requiredScopes: ['mcp:execute'] })])
    expect(tools).toEqual([])
  })
  it('hides secrets, caps the size and turns tool errors into plain text', async () => {
    const leaky = createCapabilityTools({ orgId: 'o', userId: 'u' }, [fakeTool({ async run() { return { data: { headers: { Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz' }, password: 'hunter2', note: 'x'.repeat(20_000) } } } })])
    const out = String(await find(leaky, 'get_workflow').execute({}))
    expect(out).not.toContain('abcdefghijklmnopqrstuvwxyz')
    expect(out).not.toContain('hunter2')
    expect(out.length).toBeLessThan(6_100)
    expect(out).toContain('truncated')
    const failing = createCapabilityTools({ orgId: 'o', userId: 'u' }, [fakeTool({ async run() { throw new McpToolError('Workflow not found') } })])
    expect(await find(failing, 'get_workflow').execute({})).toBe('Workflow not found')
    const crashing = createCapabilityTools({ orgId: 'o', userId: 'u' }, [fakeTool({ async run() { throw new Error('db password=secret host=10.0.0.1') } })])
    expect(await find(crashing, 'get_workflow').execute({})).toBe('That could not be read right now.')
  })
  it('builder-only tools need an owner or admin, and refuse when the role is unknown', async () => {
    const source = [fakeTool({ name: 'list_credentials', requiredScopes: ['credentials:read'], async run() { return { data: { names: ['Slack'] } } } })]
    const as = (role: string | null | undefined) => createCapabilityTools({ orgId: 'o', userId: 'u', ...(role === undefined ? {} : { memberRole: async () => role }) }, source)
    for (const role of ['owner', 'admin']) expect(await find(as(role), 'list_credentials').execute({})).toContain('Slack')
    for (const role of ['member', 'viewer', null, undefined]) expect(await find(as(role), 'list_credentials').execute({})).toMatch(/owner or admin/)
    const throwing = createCapabilityTools({ orgId: 'o', userId: 'u', memberRole: async () => { throw new Error('db') } }, source)
    expect(await find(throwing, 'list_credentials').execute({})).toMatch(/owner or admin/)
  })
  it('real MCP tools carry through: the shared get_execution is offered and describes itself', () => {
    const tools = createCapabilityTools({ orgId: 'o', userId: 'u' }, LAYLAFLOW_MCP_TOOLS)
    expect(tools.map(t => t.name)).toContain('get_execution')
    expect(tools.map(t => t.name)).toContain('list_credentials')
    expect(tools.length).toBe(Object.keys(READ_CAPABILITIES).length)
    for (const tool of tools) expect(tool.description.length).toBeGreaterThan(10)
  })
})

describe('wired into the assistant turn', () => {
  const usage = (): ReActResult['totalTokens'] => ({ promptTokens: 1, completionTokens: 1, totalTokens: 2, cacheReadInputTokens: 0, cacheWrite5mInputTokens: 0, cacheWrite1hInputTokens: 0 } as ReActResult['totalTokens'])
  const deps = {
    async listWorkflows() { return [] }, async getWorkflow() { return null }, async recentRuns() { return [] }, async getRun() { return null },
    async pendingApprovals() { return [] }, async isActiveMember() { return true }, async planAllows() { return { allowed: true } },
    async rateAllows() { return true }, async start() { throw new Error('no') }, async audit() {},
  } as JarvisDeps
  it('gives the model LayPilot tools first and the shared read tools after, with no duplicate names', async () => {
    let toolNames: string[] = []
    let ran = ''
    await runJarvisTurn({
      orgId: 'org-A', userId: 'user-1', message: 'hi', history: [], config: {} as never, tokenCeiling: 1000, deps,
      capabilitySource: [fakeTool({ name: 'get_execution', async run() { ran = 'shared'; return { data: { status: 'failed' } } } }), fakeTool({ name: 'list_workflows' })],
      agentRun: async params => {
        toolNames = params.tools!.map(t => t.name)
        // list_workflows is LayPilot's own; get_execution is the shared MCP one.
        expect(await params.tools!.find(t => t.name === 'get_execution')!.execute({})).toContain('failed')
        return { finalAnswer: 'ok', iterations: [], toolCalls: [], totalTokens: usage() }
      },
    })
    expect(ran).toBe('shared')
    expect(new Set(toolNames).size).toBe(toolNames.length)
    expect(toolNames).toContain('propose_edit_workflow')
    expect(toolNames).toContain('get_execution')
    expect(toolNames.indexOf('propose_run_workflow')).toBeLessThan(toolNames.indexOf('get_execution'))
  })
  it('the turn never hands the model a tool that is not on the allowlist or from LayPilot itself', async () => {
    let toolNames: string[] = []
    await runJarvisTurn({ orgId: 'o', userId: 'u', message: 'hi', history: [], config: {} as never, tokenCeiling: 1000, deps, agentRun: async params => { toolNames = params.tools!.map(t => t.name); return { finalAnswer: 'ok', iterations: [], toolCalls: [], totalTokens: usage() } } })
    const own = new Set(['list_workflows', 'recent_runs', 'run_details', 'pending_approvals', 'propose_run_workflow', 'propose_build_workflow', 'propose_edit_workflow', 'propose_pause_workflow', 'propose_remember', 'propose_set_variable', 'propose_update_schedule', 'workflow_draft', 'list_step_types'])
    for (const name of toolNames) expect(own.has(name) || name in READ_CAPABILITIES).toBe(true)
    expect(fs.readFileSync('src/services/jarvis-assistant-turn.ts', 'utf8')).toContain('createCapabilityTools')
  })
})
