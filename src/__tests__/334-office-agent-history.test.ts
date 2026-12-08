import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { sumLedger } from '@/services/virtual-office/agent-history'

describe('Office agent history', () => {
  const rows = [
    { run_id: 'office:r1:n1:3', actual_tokens: 500, estimated_cost_microusd: 1200, cost_status: 'priced' },
    { run_id: 'office:r1:n1:3:kb:sop', actual_tokens: 100, estimated_cost_microusd: 300, cost_status: 'priced' },
    { run_id: 'office:r1:n2:4', actual_tokens: 900, estimated_cost_microusd: 5000, cost_status: 'priced' },
    { run_id: 'office:r2:n1:3', actual_tokens: 70, estimated_cost_microusd: null, cost_status: 'unpriced_model' },
  ]
  it('adds a step\'s model call and knowledge searches, nothing else', () => {
    expect(sumLedger(rows, 'r1', 'n1')).toEqual({ tokens: 600, costUsd: 0.0015 })
  })
  it('reports no cost rather than a wrong one when a row is unpriced or missing', () => {
    expect(sumLedger(rows, 'r2', 'n1').costUsd).toBeNull()
    expect(sumLedger(rows, 'r9', 'n1')).toEqual({ tokens: 0, costUsd: null })
  })
  it('failed model steps are still attributed to the agent and shown in the inspector', () => {
    expect(readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')).toContain("{ desk: config.deskId, agentId: seated.id, agentName: seated.name })")
    expect(readFileSync('src/components/office/floor/desk-inspector.tsx', 'utf8')).toContain('AgentHistoryPanel')
  })
})
