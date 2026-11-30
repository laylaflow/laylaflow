import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { chooseEdges } from '@/services/virtual-office/office-node-engine'
import type { OfficeNodeConnection } from '@/lib/office-types'

const edge = (id: string, condition?: string, label?: string): OfficeNodeConnection => ({ id, sourceNodeId: 'a', targetNodeId: `t-${id}`, condition, label })
const ctx = { subject: 'Hello', draftSummary: '', trigger: { lead: { company: 'Acme', seats: 40 } }, steps: {} }
const ids = (result: ReturnType<typeof chooseEdges>) => ('edges' in result ? result.edges.map(e => e.id) : ['ERROR'])

describe('office connection conditions', () => {
  test('an empty condition always follows', () => {
    expect(ids(chooseEdges([edge('1'), edge('2', '')], ctx))).toEqual(['1', '2'])
  })
  test('a true condition follows and a false one does not', () => {
    expect(ids(chooseEdges([edge('1', '$.trigger.lead.seats > 10'), edge('2', '$.trigger.lead.seats > 100')], ctx))).toEqual(['1'])
  })
  test('else is followed only when nothing else matched', () => {
    const edges = [edge('1', '$.trigger.lead.seats > 100'), edge('2', 'else')]
    expect(ids(chooseEdges(edges, ctx))).toEqual(['2'])
    expect(ids(chooseEdges([edge('1', '$.trigger.lead.seats > 10'), edge('2', 'else')], ctx))).toEqual(['1'])
  })
  test('an expression that cannot be evaluated is an error, not a guess', () => {
    const result = chooseEdges([edge('1', '$.trigger.lead.seats >>> ???', 'Big deals')], ctx)
    expect('error' in result).toBe(true)
    if ('error' in result) expect(result.error).toContain('Big deals')
  })
})

describe('office actions are real', () => {
  const engine = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')
  const runs = readFileSync('src/services/virtual-office/office-runs.ts', 'utf8')

  test('send message and update record run through the shared app executor', () => {
    expect(engine).toContain('integrationActionExecutor.execute(')
    expect(engine).toContain("config.actionKind === 'send_message' || config.actionKind === 'update_record' || config.actionKind === 'app_action'")
  })
  test('a step with no app fails instead of claiming success', () => {
    expect(engine).toContain('has no app yet')
    expect(engine).toContain('Nothing was sent or changed.')
  })
  test('the connection must belong to the organization', () => {
    expect(engine).toContain(".eq('projects.org_id', orgId)")
  })
  test('no fabricated CRM, billing or email claims remain', () => {
    for (const claim of ['Records updated: CRM and billing are in sync', 'Sent the approved reply to the requester', 'approved email sent, CRM updated']) {
      expect(engine).not.toContain(claim)
      expect(runs).not.toContain(claim)
    }
  })
})

describe('office studio shows a step that has no app', () => {
  test('the card warns and the editor keeps long selector text inside its box', () => {
    const studio = readFileSync('src/components/office/office-node-studio.tsx', 'utf8')
    expect(studio).toContain('data-testid="node-needs-app"')
    expect(studio).toContain('No app chosen yet')
    expect(studio).toContain('[&>span]:truncate')
  })
})
