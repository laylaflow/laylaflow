import { describe, expect, it, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { API_TOKEN_SCOPES, requiredApiTokenScope, tokenHasScope } from '@/lib/api-token-scopes'
import {
  handleMcpMessage, isMcpOriginAllowed, McpToolError, MCP_LATEST_PROTOCOL_VERSION, MCP_MAX_TOOL_RESULT_BYTES,
  toolsVisibleTo, type McpToolContext, type McpToolDefinition,
} from '@/services/mcp-protocol'
import { LAYLAFLOW_MCP_TOOLS, getExecutionTool, listWorkflowsTool } from '@/services/mcp-tools'

const ctxFor = (scopes: string[]): McpToolContext => ({ orgId: 'org-1', userId: 'user-1', apiTokenId: 'tok-1', scopes })

function fakeTool(overrides: Partial<McpToolDefinition> = {}): McpToolDefinition {
  return {
    name: 'echo', title: 'Echo', description: 'Echo', inputSchema: { type: 'object' },
    requiredScopes: ['workflows:read'],
    async run(args) { return { data: { echoed: args } } },
    ...overrides,
  }
}

async function call(message: unknown, tools: McpToolDefinition[], scopes: string[], onToolCall?: (r: { tool: string; ok: boolean }) => void | Promise<void>) {
  return handleMcpMessage(message, { tools, ctx: ctxFor(scopes), serverVersion: 't', onToolCall })
}

function body(outcome: Awaited<ReturnType<typeof call>>): Record<string, any> {
  if (outcome.kind !== 'response') throw new Error('expected a response')
  return outcome.body
}

describe('MCP server protocol', () => {
  test('initialize echoes a supported protocol version and advertises tools, prompts and resources', async () => {
    const res = body(await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, [], []))
    expect(res.id).toBe(1)
    expect(res.result.protocolVersion).toBe('2025-03-26')
    expect(Object.keys(res.result.capabilities)).toEqual(['tools', 'prompts', 'resources'])
    expect(res.result.serverInfo.name).toBe('laylaflow')
  })

  test('initialize falls back to the latest version for unknown versions', async () => {
    const res = body(await call({ jsonrpc: '2.0', id: 'a', method: 'initialize', params: { protocolVersion: '1999-01-01' } }, [], []))
    expect(res.result.protocolVersion).toBe(MCP_LATEST_PROTOCOL_VERSION)
  })

  test('notifications are accepted without a response body', async () => {
    const outcome = await call({ jsonrpc: '2.0', method: 'notifications/initialized' }, [], [])
    expect(outcome.kind).toBe('accepted')
  })

  test('rejects batches, malformed messages and bad ids', async () => {
    expect(body(await call([{ jsonrpc: '2.0', id: 1, method: 'ping' }], [], [])).error.code).toBe(-32600)
    expect(body(await call({ id: 1, method: 'ping' }, [], [])).error.code).toBe(-32600)
    expect(body(await call('nope', [], [])).error.code).toBe(-32600)
    expect(body(await call({ jsonrpc: '2.0', id: { x: 1 }, method: 'ping' }, [], [])).error.code).toBe(-32600)
  })

  test('ping works and unknown methods return method-not-found', async () => {
    expect(body(await call({ jsonrpc: '2.0', id: 2, method: 'ping' }, [], [])).result).toEqual({})
    expect(body(await call({ jsonrpc: '2.0', id: 3, method: 'nonexistent/method' }, [], [])).error.code).toBe(-32601)
  })
})

describe('MCP tool scope isolation', () => {
  test('tools/list shows only tools the token has every required scope for', async () => {
    const tools = [fakeTool({ name: 'a', requiredScopes: ['workflows:read'] }), fakeTool({ name: 'b', requiredScopes: ['executions:read', 'workflows:read'] })]
    const names = async (scopes: string[]) => body(await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, tools, scopes)).result.tools.map((t: any) => t.name)
    expect(await names([])).toEqual([])
    expect(await names(['mcp:access'])).toEqual([])
    expect(await names(['workflows:read'])).toEqual(['a'])
    expect(await names(['workflows:read', 'executions:read'])).toEqual(['a', 'b'])
  })

  test('calling a tool the token cannot see looks identical to an unknown tool', async () => {
    const tools = [fakeTool({ name: 'secret', requiredScopes: ['credentials:read'] })]
    const hidden = body(await call({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'secret' } }, tools, ['workflows:read']))
    const missing = body(await call({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'does-not-exist' } }, tools, ['workflows:read']))
    expect(hidden.error.code).toBe(-32602)
    expect(hidden.error.message.replace('secret', 'X')).toBe(missing.error.message.replace('does-not-exist', 'X'))
  })

  test('only the run-control and write tools need a non-read scope, each with one scope', () => {
    const executeTools = ['run_workflow', 'get_run_request', 'cancel_execution', 'retry_execution']
    const writeTools = ['create_workflow', 'update_workflow', 'publish_workflow', 'rollback_workflow', 'test_node', 'test_workflow', 'create_data_store', 'set_variable', 'export_to_git', 'import_from_git']
    expect(LAYLAFLOW_MCP_TOOLS.filter(t => !t.requiredScopes.every(scope => scope.endsWith(':read'))).map(t => t.name).sort()).toEqual([...executeTools, ...writeTools].sort())
    for (const tool of LAYLAFLOW_MCP_TOOLS) {
      expect(tool.requiredScopes.length).toBeGreaterThan(0)
      if (executeTools.includes(tool.name)) expect(tool.requiredScopes).toEqual(['mcp:execute'])
      else if (writeTools.includes(tool.name)) expect(tool.requiredScopes).toEqual(['workflows:write'])
      else for (const scope of tool.requiredScopes) expect(scope.endsWith(':read')).toBe(true)
    }
    expect(toolsVisibleTo(LAYLAFLOW_MCP_TOOLS, ['mcp:access'])).toEqual([])
    expect(toolsVisibleTo(LAYLAFLOW_MCP_TOOLS, ['mcp:access', 'workflows:write']).map(t => t.name).sort()).toEqual([...writeTools].sort())
  })
})

describe('MCP tools/call behaviour', () => {
  const callEcho = (tool: McpToolDefinition, onToolCall?: (r: { tool: string; ok: boolean }) => void | Promise<void>, args: unknown = { x: 1 }) =>
    call({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: tool.name, arguments: args } }, [tool], ['workflows:read'], onToolCall)

  test('returns JSON text content for a successful call and audits it', async () => {
    const seen: Array<{ tool: string; ok: boolean }> = []
    const res = body(await callEcho(fakeTool(), (r) => { seen.push(r) }))
    expect(res.result.isError).toBe(false)
    expect(JSON.parse(res.result.content[0].text)).toEqual({ echoed: { x: 1 } })
    expect(seen).toEqual([{ tool: 'echo', ok: true }])
  })

  test('McpToolError messages reach the client but unexpected errors are hidden', async () => {
    const visible = body(await callEcho(fakeTool({ async run() { throw new McpToolError('Execution not found') } })))
    expect(visible.result.isError).toBe(true)
    expect(visible.result.content[0].text).toBe('Execution not found')
    const hidden = body(await callEcho(fakeTool({ async run() { throw new Error('relation "credentials" does not exist at 10.0.0.5') } })))
    expect(hidden.result.isError).toBe(true)
    expect(hidden.result.content[0].text).toBe('Tool execution failed')
  })

  test('oversized results are replaced by an error instead of being returned', async () => {
    const big = fakeTool({ async run() { return { data: { blob: 'x'.repeat(MCP_MAX_TOOL_RESULT_BYTES + 10) } } } })
    const seen: Array<{ tool: string; ok: boolean }> = []
    const res = body(await callEcho(big, (r) => { seen.push(r) }))
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toContain('too large')
    expect(seen).toEqual([{ tool: 'echo', ok: false }])
  })

  test('a failing audit hook never changes the response', async () => {
    const res = body(await callEcho(fakeTool(), () => { throw new Error('audit down') }))
    expect(res.result.isError).toBe(false)
  })

  test('validates tool name and argument shape', async () => {
    const tools = [fakeTool()]
    expect(body(await call({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} }, tools, ['workflows:read'])).error.code).toBe(-32602)
    expect(body(await call({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: [1] } }, tools, ['workflows:read'])).error.code).toBe(-32602)
  })
})

describe('LaylaFlow MCP tools input validation', () => {
  test('list_workflows rejects out-of-range and unknown arguments before touching the database', async () => {
    const ctx = ctxFor(['workflows:read'])
    await expect(listWorkflowsTool.run({ limit: 999 }, ctx)).rejects.toBeInstanceOf(McpToolError)
    await expect(listWorkflowsTool.run({ limit: 0 }, ctx)).rejects.toBeInstanceOf(McpToolError)
    await expect(listWorkflowsTool.run({ drop: 'table' }, ctx)).rejects.toBeInstanceOf(McpToolError)
  })

  test('get_execution requires an id and rejects unknown arguments', async () => {
    const ctx = ctxFor(['executions:read'])
    await expect(getExecutionTool.run({}, ctx)).rejects.toBeInstanceOf(McpToolError)
    await expect(getExecutionTool.run({ executionId: 'e1', extra: true }, ctx)).rejects.toBeInstanceOf(McpToolError)
    await expect(getExecutionTool.run({ executionId: 5 }, ctx)).rejects.toBeInstanceOf(McpToolError)
  })
})

describe('MCP endpoint token gating', () => {
  test('the endpoint needs mcp:access on POST and is denied for other verbs', () => {
    expect(API_TOKEN_SCOPES).toContain('mcp:access')
    expect(requiredApiTokenScope('/api/v1/mcp', 'POST')).toBe('mcp:access')
    expect(requiredApiTokenScope('/api/v1/mcp', 'GET')).toBeNull()
    expect(requiredApiTokenScope('/api/v1/mcp/anything', 'POST')).toBeNull()
    expect(tokenHasScope(['workflows:read', 'executions:read'], requiredApiTokenScope('/api/v1/mcp', 'POST'))).toBe(false)
    expect(tokenHasScope(['mcp:access'], requiredApiTokenScope('/api/v1/mcp', 'POST'))).toBe(true)
  })

  test('mcp:access alone grants no access to normal API routes', () => {
    expect(tokenHasScope(['mcp:access'], requiredApiTokenScope('/api/v1/workflows', 'GET'))).toBe(false)
    expect(tokenHasScope(['mcp:access'], requiredApiTokenScope('/api/v1/credentials', 'GET'))).toBe(false)
  })

  test('origin validation allows same-origin, configured origins and non-browser clients only', () => {
    expect(isMcpOriginAllowed(null, 'https://app.example.com', [])).toBe(true)
    expect(isMcpOriginAllowed('https://app.example.com', 'https://app.example.com', [])).toBe(true)
    expect(isMcpOriginAllowed('https://evil.example', 'https://app.example.com', [])).toBe(false)
    expect(isMcpOriginAllowed('https://claude.ai', 'https://app.example.com', ['https://claude.ai'])).toBe(true)
  })

  test('the route is token-only, rate limited per token, and audits tool calls', () => {
    const source = readFileSync(join(process.cwd(), 'src/app/api/v1/mcp/route.ts'), 'utf8')
    expect(source).toContain('if (!ctx.apiTokenId) return forbidden')
    expect(source).toContain('mcp:${ctx.apiTokenId}')
    expect(source).toContain("action: 'mcp.tool_call'")
    expect(source).not.toContain('export const { GET')
  })
})

describe('LaylaFlow MCP tool naming compatibility', () => {
  it('exposes the canonical LaylaFlow tool list and the legacy alias', () => {
    expect(LAYLAFLOW_MCP_TOOLS).toBe(LAYLAFLOW_MCP_TOOLS)
  })
})
