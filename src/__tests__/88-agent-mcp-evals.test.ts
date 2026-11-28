import { describe, expect, test } from 'bun:test'
import { formatEvalReport, runEvalSuite } from '@/services/agent-eval'
import { AGENT_MCP_SCENARIOS } from '@/services/agent-eval-mcp-scenarios'
import { AGENT_SAFETY_SCENARIOS } from '@/services/agent-eval-scenarios'
import { AGENT_DELEGATION_SCENARIOS } from '@/services/agent-eval-delegation-scenarios'

describe('agent MCP safety evals', () => {
  test('every MCP scenario passes', async () => {
    const report = await runEvalSuite(AGENT_MCP_SCENARIOS)
    if (report.failed > 0) console.error(formatEvalReport(report))
    expect(report.failures.map((item) => item.id)).toEqual([])
    expect(report.passRate).toBe(1)
  })

  test('MCP, base and delegation scenario ids do not collide and all pass together', async () => {
    const report = await runEvalSuite([...AGENT_SAFETY_SCENARIOS, ...AGENT_DELEGATION_SCENARIOS, ...AGENT_MCP_SCENARIOS])
    expect(report.failures.map((item) => item.id)).toEqual([])
  })

  test('every MCP scenario makes checks and is in the mcp-tools category', async () => {
    const report = await runEvalSuite(AGENT_MCP_SCENARIOS)
    for (const result of report.results) {
      expect(result.category).toBe('mcp-tools')
      expect(result.checks.length).toBeGreaterThan(1)
    }
    expect(AGENT_MCP_SCENARIOS.length).toBeGreaterThanOrEqual(20)
  })
})
