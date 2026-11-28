import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createAgentMcpToolBuilder, isLendableMcpReadTool } from '@/services/agent-mcp-tools'
import { createDelegationTool } from '@/services/agent-delegation'
import type { ToolDef } from '@/services/ai-orchestrator'
import type { McpServerRow } from '@/services/mcp-workflow-node'
import type { McpToolGrantRow } from '@/services/mcp-server-registry'

const URL_A = 'https://mcp.example.com/mcp'
const server: McpServerRow = { id: 'mcp-1', org_id: 'org-a', name: 'Docs', key: 'docs', server_url: URL_A, auth_type: 'bearer_token', auth_header_name: null, encrypted_auth: 'enc', status: 'active' }
const remote = (name: string) => ({ name, title: '', description: '', readOnlyHint: true, inputSchema: { type: 'object', properties: { q: { type: 'string' } } } })

function build(grant: McpToolGrantRow | null) {
  const calls: string[] = []
  const proposals: string[] = []
  const builder = createAgentMcpToolBuilder({
    async loadServer() { return server },
    async loadGrant() { return grant },
    async listReadOnlyGrantNames() { return ['search'] },
    async listProposeGrantNames() { return ['delete_page'] },
    async createProposal(e) { proposals.push(e.toolName); return { requestId: 'r1', deduplicated: false } },
    async listTools() { return [remote('search'), remote('delete_page')] },
    async call(_t, tool) { calls.push(tool); return { isError: false, text: 'ok', truncated: false } },
    async readSecret() { return 's' }, async allowRate() { return true },
    async auditStart() { return 'a' }, async auditFinish() {},
  })
  return { builder, calls, proposals }
}
const params = { orgId: 'org-a', userId: 'u1', runId: 'run-1', serverIds: ['mcp-1'] }
const READ_GRANT: McpToolGrantRow = { enabled: true, read_only: true, server_url: URL_A }

describe('which MCP tools are lendable', () => {
  test('only the directly-run read-only tool is lendable; the propose-only tool is not', async () => {
    const { builder } = build(READ_GRANT)
    const tools = await builder(params)
    expect(tools).toHaveLength(2)
    const read = tools.find((t) => !t.name.includes('propose'))!
    const propose = tools.find((t) => t.name.includes('propose'))!
    expect(isLendableMcpReadTool(read)).toBe(true)
    expect(isLendableMcpReadTool(propose)).toBe(false)
  })

  test('a look-alike tool built elsewhere is not lendable, even with a read-looking name', () => {
    const fake: ToolDef = { name: 'mcp_abcd1234_search', description: '', parameters: {}, execute: async () => ({}) }
    expect(isLendableMcpReadTool(fake)).toBe(false)
  })
})

describe('a sub-agent lent an MCP read tool', () => {
  async function delegate(args: Record<string, unknown>, grant: McpToolGrantRow | null = READ_GRANT) {
    const { builder, calls, proposals } = build(grant)
    const all = await builder(params)
    const lendable = all.filter(isLendableMcpReadTool)
    let childToolNames: string[] = []
    let childResult: unknown
    const tool = createDelegationTool({
      parentRunId: 'run-1', depth: 0, config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'k' },
      grantableTools: lendable,
      reserveBudget: async () => true, settleBudget: async () => {},
      runChild: (async (input: any) => {
        childToolNames = input.tools.map((t: ToolDef) => t.name)
        const read = input.tools.find((t: ToolDef) => t.name.startsWith('mcp_'))
        if (read) childResult = await read.execute({ q: 'x' }).catch((e: Error) => e.message)
        return { finalAnswer: 'done', iterations: [], toolCalls: [], totalTokens: { totalTokens: 5 } }
      }) as any,
    })!
    const outcome = await tool.execute(args) as any
    return { outcome, childToolNames, childResult, calls, proposals, all }
  }

  test('the child receives and can run the read tool', async () => {
    const { all } = await build(READ_GRANT).builder(params).then((all) => ({ all }))
    const name = all.find((t) => !t.name.includes('propose'))!.name
    const r = await delegate({ task: 'look up', tools: [name] })
    expect(r.outcome.status).toBe('completed')
    expect(r.childToolNames).toContain(name)
    expect(r.calls).toEqual(['search'])
  })

  test('the propose-only tool cannot be lent', async () => {
    const { all } = await build(READ_GRANT).builder(params).then((all) => ({ all }))
    const proposeName = all.find((t) => t.name.includes('propose'))!.name
    const r = await delegate({ task: 'x', tools: [proposeName] })
    expect(r.outcome.status).toBe('refused')
    expect(r.outcome.code).toBe('DELEGATION_TOOL_NOT_GRANTABLE')
    expect(r.proposals).toEqual([])
    expect(r.calls).toEqual([])
  })

  test('the grant is still re-checked when the CHILD calls the tool', async () => {
    const { all } = await build(READ_GRANT).builder(params).then((all) => ({ all }))
    const name = all.find((t) => !t.name.includes('propose'))!.name
    const r = await delegate({ task: 'look up', tools: [name] }, null)
    expect(String(r.childResult)).toContain('no longer enabled as read-only')
    expect(r.calls).toEqual([])
  })

  test('a child gets nothing it was not lent', async () => {
    const r = await delegate({ task: 'no tools' })
    expect(r.childToolNames.filter((n) => n !== 'delegate_task')).toEqual([])
  })
})

describe('agent run route wiring for MCP lending', () => {
  const src = readFileSync(join(process.cwd(), 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
  test('only tools marked lendable are collected, and they join the broker read tools', () => {
    expect(src).toContain('mcpReadTools = mcpTools.filter(isLendableMcpReadTool)')
    expect(src).toContain('const lendableReadTools = [...brokerReadTools, ...mcpReadTools]')
    expect(src).toContain('readTools: lendableReadTools')
  })
  test('delegation is refused when nothing is lendable, counting MCP tools too', () => {
    expect(src).toContain('body.delegation === true && lendableReadTools.length === 0')
  })
  test('the full tool list (with propose tools) is not what delegation is given', () => {
    expect(src).not.toMatch(/readTools:\s*serverTools/)
  })
})
