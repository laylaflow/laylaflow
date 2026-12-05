import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { handleMcpMessage, isStreamableToolCall, type McpToolDefinition } from '@/services/mcp-protocol'
import { createTestTools, type TestToolDeps } from '@/services/mcp-test-tools'

const ctx = { orgId: 'o', userId: 'u', apiTokenId: 't', scopes: ['mcp:access', 'workflows:read', 'mcp:execute'] }
const call = (params: Record<string, unknown>, tool: McpToolDefinition, onProgress?: (n: Record<string, unknown>) => void) =>
  handleMcpMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params }, { tools: [tool], ctx, serverVersion: '1', onProgress }) as Promise<{ body: any }>

describe('MCP progress streaming', () => {
  test('a tool can report progress only when the client sent a token and the server can stream', async () => {
    const tool: McpToolDefinition = { name: 't', title: 't', description: 'd', inputSchema: { type: 'object' }, requiredScopes: ['workflows:read'], async run(_a, c) { c.progress?.({ progress: 1, total: 3, message: 'working' }); return { data: { done: true } } } }
    const seen: Array<Record<string, any>> = []
    const withToken = await call({ name: 't', arguments: {}, _meta: { progressToken: 'p1' } }, tool, n => seen.push(n))
    expect(withToken.body.result.isError).toBe(false)
    expect(seen).toEqual([{ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 'p1', progress: 1, total: 3, message: 'working' } }])
    seen.length = 0
    await call({ name: 't', arguments: {} }, tool, n => seen.push(n))
    await call({ name: 't', arguments: {}, _meta: { progressToken: 'p1' } }, tool)
    await call({ name: 't', arguments: {}, _meta: { progressToken: { bad: 1 } } }, tool, n => seen.push(n))
    expect(seen).toEqual([])
  })
  test('a failing progress listener never breaks the call', async () => {
    const tool: McpToolDefinition = { name: 't', title: 't', description: 'd', inputSchema: { type: 'object' }, requiredScopes: ['workflows:read'], async run(_a, c) { c.progress?.({ progress: 1 }); return { data: { ok: 1 } } } }
    const out = await call({ name: 't', arguments: {}, _meta: { progressToken: 1 } }, tool, () => { throw new Error('socket closed') })
    expect(out.body.result.isError).toBe(false)
  })
  test('only a tools/call with a token is streamable', () => {
    expect(isStreamableToolCall({ method: 'tools/call', params: { _meta: { progressToken: 'a' } } })).toBe(true)
    expect(isStreamableToolCall({ method: 'tools/call', params: { _meta: { progressToken: 5 } } })).toBe(true)
    expect(isStreamableToolCall({ method: 'tools/call', params: {} })).toBe(false)
    expect(isStreamableToolCall({ method: 'tools/list', params: { _meta: { progressToken: 'a' } } })).toBe(false)
    expect(isStreamableToolCall(null)).toBe(false)
  })
  test('the endpoint streams events, ends the stream, and exports nothing else from the route file', () => {
    const route = readFileSync('src/app/api/v1/mcp/route.ts', 'utf8')
    expect(route).toContain("'content-type': 'text/event-stream; charset=utf-8'")
    expect(route).toContain('controller.close()')
    expect(route).toContain("(req.headers.get('accept') || '').includes('text/event-stream')")
    expect(route.match(/^export /gm)).toEqual(['export '])
  })
  test('test_workflow reports where the run is while it waits, and still returns the final result', async () => {
    const statuses = ['running', 'running', 'completed']
    let i = 0
    const deps: TestToolDeps = {
      async loadWorkflow() { return { id: 'wf', projectId: 'p', isValid: true, definition: { nodes: [{ id: 'a', type: 'formula', data: {} }] } } },
      async checkRate() { return true },
      async testNode() { throw new Error('unused') },
      async start() { return 'exec-1' },
      async getStatus() { return { status: statuses[Math.min(i++, 2)], error: null } },
      async loadSteps() { return [{ nodeId: 'a', nodeType: 'formula', status: 'completed' } as never] },
      async sleep() { /* no wait */ },
      async listExecutions() { return [] },
      async audit() { /* ignore */ },
    }
    const tool = createTestTools(deps).find(t => t.name === 'test_workflow')!
    const updates: Array<{ progress: number; total?: number; message?: string }> = []
    const out = await tool.run({ workflowId: 'wf', waitSeconds: 10 }, { ...ctx, progress: u => updates.push(u) })
    expect((out.data as any).status).toBe('completed')
    expect(updates.length).toBeGreaterThanOrEqual(1)
    expect(updates[0].total).toBe(10)
    expect(updates[0].message).toContain('1 step so far')
    expect(updates[0].message).toContain('latest a')
    const quiet = await tool.run({ workflowId: 'wf', waitSeconds: 10 }, ctx)
    expect((quiet.data as any).finished).toBe(true)
  })
})
