import { describe, expect, test } from 'bun:test'
import { createUsageTools, summarizeUsage, type UsageRow } from '@/services/mcp-usage-tools'

const row = (over: Partial<UsageRow>): UsageRow => ({ action: 'mcp.tool_call', resourceId: 'get_workflow', createdAt: '2026-12-03T10:00:00Z', apiTokenId: 't1', ok: true, ...over })

describe('MCP usage', () => {
  test('counts only this token, per tool and per day, with failures', () => {
    const s = summarizeUsage([row({}), row({}), row({ ok: false }), row({ resourceId: 'test_workflow', createdAt: '2026-12-04T09:00:00Z' }), row({ apiTokenId: 't2' }), row({ action: 'mcp.workflow_rollback', resourceId: 'wf' })], 't1', 7)
    expect(s.calls).toBe(4)
    expect(s.failed).toBe(1)
    expect(s.changesRecorded).toBe(1)
    expect(s.byTool[0]).toEqual({ tool: 'get_workflow', calls: 3, failed: 1 })
    expect(s.byDay).toEqual([{ day: '2026-12-03', calls: 3 }, { day: '2026-12-04', calls: 1 }])
  })
  test('tool reads read-only and flags a capped window', async () => {
    const [tool] = createUsageTools({ async loadRows() { return Array.from({ length: 5000 }, () => row({})) } })
    expect(tool.requiredScopes).toEqual(['workflows:read'])
    const out = (await tool.run({ days: 3 }, { orgId: 'o', userId: 'u', apiTokenId: 't1', scopes: [] })).data as any
    expect(out.partial).toBe(true)
    expect(out.calls).toBe(5000)
    await expect(tool.run({ days: 99 }, { orgId: 'o', userId: 'u', apiTokenId: 't1', scopes: [] })).rejects.toThrow('days')
  })
})
