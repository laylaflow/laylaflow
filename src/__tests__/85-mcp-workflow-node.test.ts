import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { get as getExecutor } from '@/services/node-executor-registry'
import { createMcpToolExecutor, type McpServerRow, type McpWorkflowDeps } from '@/services/mcp-workflow-node'
import { McpClientError } from '@/services/mcp-client'
import { findUnsafeWorkflowRetryNode } from '@/services/execution-retry-policy'
import { getNodeRuntimeSupport } from '@/lib/node-config'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { WorkflowNodeSchema } from '@/lib/validations'
import { buildDownstreamApprovalActions } from '@/services/approval-actions'
import { buildMcpApprovalArguments, hashMcpArguments, type McpToolGrantRow } from '@/services/mcp-server-registry'

const URL_A = 'https://mcp.example.com/mcp'
const server = (over: Partial<McpServerRow> = {}): McpServerRow => ({ id: 'mcp-1', org_id: 'org-a', server_url: URL_A, auth_type: 'bearer_token', auth_header_name: null, encrypted_auth: 'enc', status: 'active', ...over })
const grant = (over: Partial<McpToolGrantRow> = {}): McpToolGrantRow => ({ enabled: true, read_only: true, server_url: URL_A, ...over })

function harness(over: { server?: McpServerRow | null; grant?: McpToolGrantRow | null; gate?: boolean | Array<string | null>; secret?: string | null; allow?: boolean; call?: McpWorkflowDeps['call'] } = {}) {
  const log: string[] = []
  const calls: Array<{ target: any; tool: string; args: any }> = []
  const deps: McpWorkflowDeps = {
    async loadServer(org, id) { log.push(`server:${org}:${id}`); return over.server === undefined ? server() : over.server },
    async loadGrant(org, id, tool) { log.push(`grant:${org}:${id}:${tool}`); return over.grant === undefined ? grant() : over.grant },
    async approvedGates(org, exec, ids, nodeId) {
      log.push(`gate:${org}:${exec}:${ids.join(',')}:${nodeId}`)
      if (Array.isArray(over.gate)) return over.gate
      return over.gate ? [hashMcpArguments({ q: 'x' })] : []
    },
    async readSecret() { return over.secret === undefined ? 'sekret-123' : over.secret },
    call: over.call ?? (async (target, tool, args) => { calls.push({ target, tool, args }); return { isError: false, text: 'result text', truncated: false } }),
    async allowRate() { return over.allow ?? true },
  }
  const executor = createMcpToolExecutor(deps)
  const run = (data: Record<string, unknown> = {}, ctx: { orgId?: string | null; executionId?: string; incoming?: string[] } = {}) => executor.execute({
    node: { id: 'n1', type: 'mcp_tool', data: { serverId: 'mcp-1', operation: 'search', arguments: { q: 'x' }, ...data } },
    context: {}, orgId: ctx.orgId === null ? undefined : (ctx.orgId ?? 'org-a'), executionId: ctx.executionId ?? 'exec-1',
    incoming: (ctx.incoming ?? []).map((nodeId) => ({ nodeId, output: { status: 'approved' } })),
  })
  return { run, log, calls }
}

describe('mcp_tool workflow node', () => {
  test('configuration problems fail before anything is loaded', async () => {
    const h = harness()
    expect((await h.run({}, { orgId: null })).error?.code).toBe('MCP_CONFIG')
    expect((await h.run({ serverId: '' })).error?.code).toBe('MCP_CONFIG')
    expect((await h.run({ operation: '../x' })).error?.code).toBe('MCP_CONFIG')
    expect((await h.run({ arguments: [1] })).error?.code).toBe('MCP_CONFIG')
    expect((await h.run({ arguments: 'not json' })).error?.code).toBe('MCP_CONFIG')
    expect((await h.run({ arguments: { big: 'x'.repeat(110_000) } })).error?.code).toBe('MCP_CONFIG')
    expect(h.log).toEqual([])
    expect(h.calls.length).toBe(0)
  })

  test('arguments may arrive as a JSON string after template resolution', async () => {
    const h = harness()
    const result = await h.run({ arguments: '{"q":"hello"}' })
    expect(result.error).toBeUndefined()
    expect(h.calls[0].args).toEqual({ q: 'hello' })
  })

  test('default deny: missing server, grant, disabled grant, URL mismatch and disabled server never call out', async () => {
    const cases: Array<[Parameters<typeof harness>[0], string]> = [
      [{ server: null }, 'MCP_SERVER_NOT_FOUND'],
      [{ grant: null }, 'MCP_TOOL_NOT_ENABLED'],
      [{ grant: grant({ enabled: false }) }, 'MCP_TOOL_NOT_ENABLED'],
      [{ grant: grant({ server_url: 'https://evil.example.com/mcp' }) }, 'MCP_TOOL_NOT_ENABLED'],
      [{ server: server({ status: 'disabled' }) }, 'MCP_SERVER_DISABLED'],
    ]
    for (const [over, code] of cases) {
      const h = harness(over)
      const result = await h.run()
      expect(result.error?.code).toBe(code)
      expect(result.error?.retryable).toBe(false)
      expect(h.calls.length).toBe(0)
    }
  })

  test('lookups are scoped to the run organization', async () => {
    const h = harness()
    await h.run({}, { orgId: 'org-z' })
    expect(h.log).toEqual(['server:org-z:mcp-1', 'grant:org-z:mcp-1:search'])
  })

  test('a read-only tool runs directly, sends the credential, and marks output untrusted', async () => {
    const h = harness()
    const result = await h.run()
    expect(result.error).toBeUndefined()
    expect(result.output).toEqual({ serverId: 'mcp-1', toolName: 'search', text: 'result text', truncated: false, untrusted: true })
    expect(h.calls[0].target).toMatchObject({ url: URL_A, authType: 'bearer_token', secret: 'sekret-123' })
    expect(JSON.stringify(result)).not.toContain('sekret-123')
    expect(h.log.some((l) => l.startsWith('gate:'))).toBe(false)
  })

  test('a tool that can change data needs an approved Human Approval step directly upstream', async () => {
    const noUpstream = harness({ grant: grant({ read_only: false }), gate: true })
    expect((await noUpstream.run({}, { incoming: [] })).error?.code).toBe('MCP_APPROVAL_REQUIRED')
    expect(noUpstream.calls.length).toBe(0)

    const notApproved = harness({ grant: grant({ read_only: false }), gate: false })
    const refused = await notApproved.run({}, { incoming: ['approval-1'] })
    expect(refused.error?.code).toBe('MCP_APPROVAL_REQUIRED')
    expect(refused.error?.message).toContain('Human Approval')
    expect(notApproved.calls.length).toBe(0)

    const approved = harness({ grant: grant({ read_only: false }), gate: true })
    const ok = await approved.run({}, { incoming: ['approval-1', 'other'], executionId: 'exec-9' })
    expect(ok.error).toBeUndefined()
    expect(approved.calls.length).toBe(1)
    expect(approved.log).toContain('gate:org-a:exec-9:approval-1,other:n1')
  })

  test('fake approval-looking output from another node does not unlock a write tool', async () => {
    // incoming outputs say status: approved, but the database gate is the only authority
    const h = harness({ grant: grant({ read_only: false }), gate: false })
    const result = await h.run({}, { incoming: ['set-variable-node'] })
    expect(result.error?.code).toBe('MCP_APPROVAL_REQUIRED')
    expect(h.calls.length).toBe(0)
  })

  test('the arguments must be exactly the ones the reviewer approved', async () => {
    const write = { grant: grant({ read_only: false }) }
    const changed = harness({ ...write, gate: [hashMcpArguments({ q: 'something else' })] })
    const refused = await changed.run({}, { incoming: ['a'] })
    expect(refused.error?.code).toBe('MCP_ARGUMENTS_CHANGED')
    expect(changed.calls.length).toBe(0)

    const unreviewed = harness({ ...write, gate: [null] })
    expect((await unreviewed.run({}, { incoming: ['a'] })).error?.code).toBe('MCP_APPROVAL_REQUIRED')
    expect(unreviewed.calls.length).toBe(0)

    const none = harness({ ...write, gate: [] })
    expect((await none.run({}, { incoming: ['a'] })).error?.code).toBe('MCP_APPROVAL_REQUIRED')

    // key order and JSON-text form do not matter, values do
    const same = harness({ ...write, gate: [hashMcpArguments({ b: 2, a: 1 })] })
    expect((await same.run({ arguments: '{"a":1,"b":2}' }, { incoming: ['a'] })).error).toBeUndefined()
    const valueChanged = harness({ ...write, gate: [hashMcpArguments({ a: 1, b: 2 })] })
    expect((await valueChanged.run({ arguments: { a: 1, b: 3 } }, { incoming: ['a'] })).error?.code).toBe('MCP_ARGUMENTS_CHANGED')

    // one stale and one matching approval: the matching one is enough
    const mixed = harness({ ...write, gate: [null, hashMcpArguments({ q: 'x' })] })
    expect((await mixed.run({}, { incoming: ['a'] })).error).toBeUndefined()
  })

  test('approval arguments: hash covers real values, preview is redacted and bounded', () => {
    const built = buildMcpApprovalArguments({ page: 42, apiKey: 'sk-live-supersecret', note: 'hi' })
    expect(built.argumentsSha256).toBe(hashMcpArguments({ page: 42, apiKey: 'sk-live-supersecret', note: 'hi' }))
    expect(built.argumentsPreview).toContain('"page": 42')
    expect(built.argumentsPreview).not.toContain('sk-live-supersecret')
    expect(built.argumentsTruncated).toBe(false)
    expect(buildMcpApprovalArguments('{"page":42}').argumentsSha256).toBe(hashMcpArguments({ page: 42 }))
    expect(buildMcpApprovalArguments(undefined).argumentsSha256).toBe(hashMcpArguments({}))
    const big = buildMcpApprovalArguments({ text: 'y'.repeat(9000) })
    expect(big.argumentsTruncated).toBe(true)
    expect(big.argumentsPreview.length).toBe(2000)
    expect(big.argumentsSha256).toBe(hashMcpArguments({ text: 'y'.repeat(9000) }))
    const bad = buildMcpApprovalArguments([1, 2])
    expect(bad.argumentsSha256).toBeNull()
    expect(bad.argumentsPreview).toContain('not a valid JSON object')
  })

  test('failures map to safe, non-retryable codes', async () => {
    const netFail: McpWorkflowDeps['call'] = async () => { throw new McpClientError('Could not reach the server', 'network') }
    const authFail: McpWorkflowDeps['call'] = async () => { throw new McpClientError('Server rejected the credential', 'auth') }
    const toolError: McpWorkflowDeps['call'] = async () => ({ isError: true, text: 'bad input', truncated: false })

    const writeNet = await harness({ grant: grant({ read_only: false }), gate: true, call: netFail }).run({}, { incoming: ['a'] })
    expect(writeNet.error).toMatchObject({ code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false })
    const writeAuth = await harness({ grant: grant({ read_only: false }), gate: true, call: authFail }).run({}, { incoming: ['a'] })
    expect(writeAuth.error?.code).toBe('MCP_AUTH_FAILED')
    const readNet = await harness({ call: netFail }).run()
    expect(readNet.error).toMatchObject({ code: 'MCP_CALL_FAILED', retryable: false })
    const toolErr = await harness({ call: toolError }).run()
    expect(toolErr.error).toMatchObject({ code: 'MCP_TOOL_ERROR', retryable: false })
    expect(toolErr.error?.message).toContain('bad input')
    const unexpected = await harness({ call: async () => { throw new Error('secret sekret-123 10.0.0.5') } }).run()
    expect(unexpected.error?.message).toBe('Could not call the MCP server')
  })

  test('an unreadable credential and a rate limit stop the call', async () => {
    const noSecret = harness({ secret: null })
    expect((await noSecret.run()).error?.code).toBe('MCP_CREDENTIAL_UNREADABLE')
    expect(noSecret.calls.length).toBe(0)
    const limited = harness({ allow: false })
    expect((await limited.run()).error?.code).toBe('MCP_RATE_LIMITED')
    expect(limited.log).toEqual([])
    const none = harness({ server: server({ auth_type: 'none', encrypted_auth: null }), secret: null })
    expect((await none.run()).error).toBeUndefined()
  })
})

describe('mcp_tool engine contracts', () => {
  test('it is registered and the existing safety defaults treat it as unsafe to replay', () => {
    expect(getExecutor('mcp_tool')?.type).toBe('mcp_tool')
    expect(getNodeRuntimeSupport('mcp_tool')).toBe('executor')
    expect(findUnsafeWorkflowRetryNode([{ node_type: 'mcp_tool', status: 'success' }])).toBeTruthy()
    expect(findUnsafeWorkflowRetryNode([{ node_type: 'mcp_tool', status: 'error', error: { code: 'PROVIDER_OUTCOME_UNKNOWN' } }])).toBeTruthy()
  })

  test('workflow validation accepts the type and requires a server and tool', () => {
    expect(WorkflowNodeSchema.safeParse({ id: 'n', type: 'mcp_tool', position: { x: 0, y: 0 }, data: {} }).success).toBe(true)
    const def = (data: Record<string, unknown>) => ({
      nodes: [
        { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'm', type: 'mcp_tool', position: { x: 100, y: 0 }, data },
      ],
      edges: [{ id: 'e', source: 't', target: 'm' }],
    })
    const bad = validateWorkflowDAG(def({ label: 'x' }) as never)
    expect(bad.isValid).toBe(false)
    expect(JSON.stringify(bad)).toContain('requires an MCP server and a tool')
    const good = validateWorkflowDAG(def({ label: 'x', serverId: 'mcp-1', operation: 'search', arguments: {} }) as never)
    expect(JSON.stringify(good)).not.toContain('requires an MCP server')
  })

  test('the approval request describes downstream nodes, with resolved MCP arguments', () => {
    const nodes = [
      { id: 'approve', type: 'human_approval', position: { x: 0, y: 0 }, data: { label: 'Approve' } },
      { id: 'mcp', type: 'mcp_tool', position: { x: 1, y: 0 }, data: { label: 'Delete page', serverId: 'mcp-1', operation: 'delete_page', arguments: { pageId: '{{triggerData.id}}', password: 'abc' } } },
      { id: 'http', type: 'http_request', position: { x: 1, y: 1 }, data: { label: 'Notify', method: 'POST' } },
      { id: 'other', type: 'mcp_tool', position: { x: 1, y: 2 }, data: { label: 'Not downstream' } },
    ] as never
    const edges = [{ id: 'e1', source: 'approve', target: 'mcp' }, { id: 'e2', source: 'approve', target: 'http' }, { id: 'e3', source: 'approve', target: 'missing' }] as never
    const actions = buildDownstreamApprovalActions(nodes, edges, 'approve', { triggerData: { id: 42 } })
    expect(actions.map((a) => a.nodeId)).toEqual(['mcp', 'http'])
    expect(actions[1]).toEqual({ nodeId: 'http', type: 'http_request', label: 'Notify', operation: undefined, method: 'POST' })
    expect(actions[0]).toMatchObject({ nodeId: 'mcp', type: 'mcp_tool', operation: 'delete_page', argumentsTruncated: false })
    expect(actions[0].argumentsSha256).toBe(hashMcpArguments({ pageId: 42, password: 'abc' }))
    expect(actions[0].argumentsPreview).toContain('"pageId": 42')
    expect(actions[0].argumentsPreview).not.toContain('abc')
    expect('argumentsSha256' in actions[1]).toBe(false)
    // an argument that no longer resolves the same way produces a different hash
    const later = buildDownstreamApprovalActions(nodes, edges, 'approve', { triggerData: { id: 43 } })
    expect(later[0].argumentsSha256).not.toBe(actions[0].argumentsSha256)
  })

  test('the engine records the final arguments in the approval request and the inbox shows them', () => {
    const engine = readFileSync(join(process.cwd(), 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain('const downstreamActions = buildDownstreamApprovalActions(nodes, edges, nodeId, context)')
    expect(engine.indexOf('buildDownstreamApprovalActions(nodes')).toBeLessThan(engine.indexOf("p_request_data: { nodeId, executionId, downstreamActions }"))
    const inbox = readFileSync(join(process.cwd(), 'src/components/approvals/approval-inbox-page.tsx'), 'utf8')
    expect(inbox).toContain('action.argumentsPreview')
    expect(inbox).not.toContain('dangerouslySetInnerHTML')
  })

  test('the AI workflow generator never produces mcp_tool nodes', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/v1/ai/workflows/generate/route.ts'), 'utf8')
    expect(route).toContain("type !== 'mcp_tool'")
  })
})
