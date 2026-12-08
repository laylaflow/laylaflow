import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { handleMcpMessage, type McpToolDefinition } from '@/services/mcp-protocol'
import { checkMcpDailyQuota, mcpQuotaLimits, HEAVY_MCP_TOOLS, DEFAULT_DAILY_CALLS, DEFAULT_DAILY_HEAVY_CALLS } from '@/services/mcp-quota'

function counter() {
  const seen: Record<string, number> = {}
  const check = async (key: string, limit: number) => { seen[key] = (seen[key] ?? 0) + 1; return { allowed: seen[key] <= limit, resetAt: 1_000_000 + 3 * 3_600_000 } }
  return { check, seen }
}

describe('MCP daily limits per connection', () => {
  test('defaults, overrides and bad values', () => {
    expect(mcpQuotaLimits({})).toEqual({ dailyCalls: DEFAULT_DAILY_CALLS, dailyHeavyCalls: DEFAULT_DAILY_HEAVY_CALLS })
    expect(mcpQuotaLimits({ MCP_DAILY_CALLS: '50', MCP_DAILY_HEAVY_CALLS: '7' })).toEqual({ dailyCalls: 50, dailyHeavyCalls: 7 })
    expect(mcpQuotaLimits({ MCP_DAILY_CALLS: 'abc', MCP_DAILY_HEAVY_CALLS: '0' })).toEqual({ dailyCalls: DEFAULT_DAILY_CALLS, dailyHeavyCalls: DEFAULT_DAILY_HEAVY_CALLS })
  })
  test('heavy tools have their own smaller budget and also count as calls', async () => {
    const c = counter(); const limits = { dailyCalls: 100, dailyHeavyCalls: 2 }
    expect(await checkMcpDailyQuota('t1', 'test_workflow', c.check, limits, 1_000_000)).toBeNull()
    expect(await checkMcpDailyQuota('t1', 'test_node', c.check, limits, 1_000_000)).toBeNull()
    const refused = await checkMcpDailyQuota('t1', 'export_to_git', c.check, limits, 1_000_000)
    expect(refused).toContain('daily limit of 2')
    expect(refused).toContain('about 3 hours')
    expect(refused).toContain('Stop retrying')
    expect(await checkMcpDailyQuota('t1', 'get_workflow', c.check, limits, 1_000_000)).toBeNull()
    expect(c.seen['mcp-day-heavy:t1']).toBe(3)
    expect(c.seen['mcp-day:t1']).toBe(4)
  })
  test('overall budget stops everything; tokens are counted separately', async () => {
    const c = counter(); const limits = { dailyCalls: 2, dailyHeavyCalls: 10 }
    await checkMcpDailyQuota('a', 'get_workflow', c.check, limits)
    await checkMcpDailyQuota('a', 'get_workflow', c.check, limits)
    expect(await checkMcpDailyQuota('a', 'get_workflow', c.check, limits)).toContain('daily limit of 2 calls')
    expect(await checkMcpDailyQuota('b', 'get_workflow', c.check, limits)).toBeNull()
    expect(HEAVY_MCP_TOOLS.has('get_workflow')).toBe(false)
  })
  test('a refused call is a tool error that never runs the tool; a failing limiter is refused too', async () => {
    let ran = 0
    const tool: McpToolDefinition = { name: 't', title: 't', description: 'd', inputSchema: { type: 'object' }, requiredScopes: ['workflows:read'], async run() { ran++; return { data: {} } } }
    const ctx = { orgId: 'o', userId: 'u', apiTokenId: 'x', scopes: ['mcp:access', 'workflows:read'] }
    const call = (beforeToolCall: (t: string) => Promise<string | null>) => handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 't', arguments: {} } }, { tools: [tool], ctx, serverVersion: '1', beforeToolCall }) as Promise<{ body: any }>
    const refused = (await call(async () => 'limit reached')).body.result
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toBe('limit reached')
    const broken = (await call(async () => { throw new Error('redis') })).body.result
    expect(broken.isError).toBe(true)
    expect(ran).toBe(0)
    expect((await call(async () => null)).body.result.isError).toBe(false)
    expect(ran).toBe(1)
  })
  test('the endpoint wires the limit and the usage tool shows the limits', () => {
    expect(readFileSync('src/app/api/v1/mcp/route.ts', 'utf8')).toContain('beforeToolCall: tool => checkMcpDailyQuota(')
    expect(readFileSync('src/services/mcp-usage-tools.ts', 'utf8')).toContain('dailyLimits: mcpQuotaLimits()')
  })
})
