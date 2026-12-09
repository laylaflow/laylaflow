import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import {
  assess, cleanReason, kindForDecision, pausedMessage, scoreFacts, weeklyScores, type FeedbackFact, type StepFact,
} from '@/services/virtual-office/agent-outcome-rules'
import { AgentOutcomeError, loadScorecard, readAgentPause, recordRunDecision, recordThumb, setAgentPaused } from '@/services/virtual-office/agent-outcomes'

const NOW = new Date('2026-12-09T10:00:00Z') // a Wednesday
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()
const step = (id: string, status: string, ago = 1): StepFact => ({ id, status, startedAt: day(ago) })
const fb = (stepId: string, kind: FeedbackFact['kind']): FeedbackFact => ({ stepId, kind, createdAt: day(0) })

describe('scoring', () => {
  test('counts finished, failed and reviewer decisions, and only for the steps given', () => {
    const steps = [step('a', 'COMPLETED'), step('b', 'COMPLETED'), step('c', 'FAILED'), step('d', 'RUNNING')]
    const s = scoreFacts(steps, [fb('a', 'approved'), fb('b', 'rejected'), fb('zzz', 'rejected'), fb('a', 'thumb_up')])
    expect(s).toMatchObject({ runs: 3, failed: 1, approved: 1, rejected: 1, edited: 0, thumbsUp: 1, thumbsDown: 0, completionRate: 0.667, cleanApprovalRate: 0.5, rejectionRate: 0.5 })
  })
  test('rates are null when there is nothing to divide', () => {
    expect(scoreFacts([], [])).toMatchObject({ runs: 0, completionRate: null, cleanApprovalRate: null, rejectionRate: null })
  })
  test('an edited approval is not a clean approval', () => {
    const s = scoreFacts([step('a', 'COMPLETED'), step('b', 'COMPLETED')], [fb('a', 'approved'), fb('b', 'edited')])
    expect(s.cleanApprovalRate).toBe(0.5)
    expect(s.rejectionRate).toBe(0)
  })
})

describe('warnings', () => {
  const many = (n: number, status = 'COMPLETED') => Array.from({ length: n }, (_, i) => step(`${status}-${i}`, status))
  test('too little evidence gives no verdict, however bad the few results are', () => {
    const steps = many(3)
    const r = assess(scoreFacts(steps, steps.map(s => fb(s.id, 'rejected'))), 30)
    expect(r).toEqual({ health: 'not_enough_data', concerns: [] })
  })
  test('many rejections raise a warning that says the numbers', () => {
    const steps = many(10)
    const feedback = [...steps.slice(0, 4).map(s => fb(s.id, 'rejected')), ...steps.slice(4, 10).map(s => fb(s.id, 'approved'))]
    const r = assess(scoreFacts(steps, feedback), 30)
    expect(r.health).toBe('attention')
    expect(r.concerns[0]).toEqual({ code: 'rejections', message: 'Reviewers rejected 4 of the last 10 decided runs (40%) in 30 days.' })
  })
  test('a healthy agent with enough data is good, and 39% rejections is still good', () => {
    const steps = many(18)
    const feedback = [...steps.slice(0, 7).map(s => fb(s.id, 'rejected')), ...steps.slice(7).map(s => fb(s.id, 'approved'))]
    expect(assess(scoreFacts(steps, feedback), 30).health).toBe('good')
  })
  test('frequent failures and mostly-down thumbs each raise their own warning', () => {
    const steps = [...many(6), ...many(4, 'FAILED')]
    const r = assess(scoreFacts(steps, [...steps.slice(0, 5).map(s => fb(s.id, 'thumb_down')), fb(steps[5].id, 'thumb_up')]), 7)
    expect(r.concerns.map(c => c.code).sort()).toEqual(['failures', 'thumbs_down'])
    expect(r.concerns.find(c => c.code === 'failures')!.message).toBe('4 of 10 runs failed (40%) in 7 days.')
  })
})

describe('weekly trend', () => {
  test('four Monday-start weeks, oldest first; a late review counts in the week the work ran', () => {
    const steps = [step('now', 'COMPLETED', 0), step('old', 'COMPLETED', 8)]
    const weeks = weeklyScores(steps, [fb('old', 'rejected')], NOW)
    expect(weeks.map(w => w.weekStart)).toEqual(['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07'])
    expect(weeks[3].runs).toBe(1)
    expect(weeks[2]).toMatchObject({ runs: 1, rejected: 1 })
  })
})

describe('small rules', () => {
  test('a decision maps to a signal; the first of two approvals gives none; a rejection always counts', () => {
    expect(kindForDecision('approve', false)).toBe('approved')
    expect(kindForDecision('edit_approve', false)).toBe('edited')
    expect(kindForDecision('approve', true)).toBeNull()
    expect(kindForDecision('reject', true)).toBe('rejected')
  })
  test('reasons are single-line, trimmed and capped', () => {
    expect(cleanReason('  too\nlong\u0000 ' + 'x'.repeat(400))).toHaveLength(300)
    expect(cleanReason(42)).toBe('')
  })
  test('the pause message names the agent and how to resume', () => {
    expect(pausedMessage('Mia', 'Too many rejections')).toContain('Mia is paused')
    expect(pausedMessage('Mia', null)).not.toContain('Reason')
  })
})

// ── Database behaviour with an in-memory stand-in ───────────────────────────────────────────────────
type Row = Record<string, any>
let tables: Record<string, Row[]> = {}
function builder(table: string) {
  const rows = () => (tables[table] ??= [])
  let op: 'select' | 'insert' | 'update' | 'delete' = 'select'
  let payload: Row = {}
  const filters: ((r: Row) => boolean)[] = []
  const run = () => {
    if (op === 'insert') {
      if (table === 'office_agent_feedback' && rows().some(r => r.step_id === payload.step_id && r.kind === payload.kind && r.created_by === payload.created_by)) return { data: null, error: { code: '23505' } }
      rows().push({ ...payload }); return { data: null, error: null }
    }
    const hit = rows().filter(r => filters.every(f => f(r)))
    if (op === 'update') { hit.forEach(r => Object.assign(r, payload)); return { data: hit.map(r => ({ ...r })), error: null } }
    if (op === 'delete') { tables[table] = rows().filter(r => !hit.includes(r)); return { data: null, error: null } }
    return { data: hit.map(r => ({ ...r })), error: null }
  }
  const b: any = {
    select: () => b, insert: (p: Row) => { op = 'insert'; payload = p; return b }, update: (p: Row) => { op = 'update'; payload = p; return b }, delete: () => { op = 'delete'; return b },
    eq: (c: string, v: unknown) => { filters.push(r => r[c] === v); return b },
    not: (c: string, _o: string, v: unknown) => { filters.push(r => r[c] !== v && !(v === null && r[c] == null)); return b },
    gte: (c: string, v: string) => { filters.push(r => String(r[c]) >= v); return b }, limit: () => b,
    maybeSingle: () => Promise.resolve({ data: run().data?.[0] ?? null, error: null }),
    then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
  }
  return b
}
const originalFrom = (supabaseAdmin as any).from
beforeAll(() => { (supabaseAdmin as any).from = (t: string) => builder(t) })
afterAll(() => { (supabaseAdmin as any).from = originalFrom })
beforeEach(() => {
  tables = {
    virtual_office_agents: [{ id: 'ag1', org_id: 'o1' }],
    office_run_steps: [
      { id: 's1', org_id: 'o1', run_id: 'r1', node_type: 'agent', status: 'COMPLETED', agent_id: 'ag1', started_at: day(1) },
      { id: 's2', org_id: 'o1', run_id: 'r1', node_type: 'agent', status: 'COMPLETED', agent_id: 'ag2', started_at: day(1) },
      { id: 's3', org_id: 'o1', run_id: 'r1', node_type: 'agent', status: 'FAILED', agent_id: 'ag1', started_at: day(1) },
      { id: 's4', org_id: 'o2', run_id: 'r9', node_type: 'agent', status: 'COMPLETED', agent_id: 'ag1', started_at: day(1) },
    ],
    office_agent_feedback: [], office_agent_limits: [],
  }
})

describe('recording', () => {
  test('a rejection gives every agent that finished work in that run a signal, once, and nothing for failed steps', async () => {
    expect(await recordRunDecision({ orgId: 'o1', userId: 'u1', runId: 'r1', decision: 'reject', awaitingSecondApproval: false, reason: 'wrong tone' })).toBe(2)
    expect(tables.office_agent_feedback.map(r => [r.agent_id, r.kind, r.reason]).sort()).toEqual([['ag1', 'rejected', 'wrong tone'], ['ag2', 'rejected', 'wrong tone']])
    expect(await recordRunDecision({ orgId: 'o1', userId: 'u1', runId: 'r1', decision: 'reject', awaitingSecondApproval: false })).toBe(0) // repeated request
    expect(tables.office_agent_feedback).toHaveLength(2)
  })
  test('the first of two approvals records nothing; the final one records approved', async () => {
    expect(await recordRunDecision({ orgId: 'o1', userId: 'u1', runId: 'r1', decision: 'approve', awaitingSecondApproval: true })).toBe(0)
    expect(await recordRunDecision({ orgId: 'o1', userId: 'u2', runId: 'r1', decision: 'edit_approve', awaitingSecondApproval: false })).toBe(2)
    expect(tables.office_agent_feedback.every(r => r.kind === 'edited')).toBe(true)
  })
  test('never touches another organization\'s run', async () => {
    expect(await recordRunDecision({ orgId: 'o1', userId: 'u1', runId: 'r9', decision: 'reject', awaitingSecondApproval: false })).toBe(0)
  })
  test('a failure while recording is swallowed so the review still stands', async () => {
    ;(supabaseAdmin as any).from = () => { throw new Error('db down') }
    expect(await recordRunDecision({ orgId: 'o1', userId: 'u1', runId: 'r1', decision: 'reject', awaitingSecondApproval: false })).toBe(0)
    ;(supabaseAdmin as any).from = (t: string) => builder(t)
  })
  test('a thumb is saved once, and the other thumb replaces it', async () => {
    await recordThumb({ orgId: 'o1', userId: 'u1', stepId: 's1', up: true })
    await recordThumb({ orgId: 'o1', userId: 'u1', stepId: 's1', up: true })
    expect(tables.office_agent_feedback.map(r => r.kind)).toEqual(['thumb_up'])
    await recordThumb({ orgId: 'o1', userId: 'u1', stepId: 's1', up: false, reason: 'missed the point' })
    expect(tables.office_agent_feedback.map(r => r.kind)).toEqual(['thumb_down'])
  })
  test('thumbs are refused for unfinished steps and for steps of other organizations', async () => {
    tables.office_run_steps.push({ id: 's5', org_id: 'o1', run_id: 'r1', node_type: 'agent', status: 'RUNNING', agent_id: 'ag1', started_at: day(0) })
    await expect(recordThumb({ orgId: 'o1', userId: 'u1', stepId: 's5', up: true })).rejects.toThrow('finished')
    await expect(recordThumb({ orgId: 'o1', userId: 'u1', stepId: 's4', up: true })).rejects.toBeInstanceOf(AgentOutcomeError)
  })
})

describe('scorecard and pause', () => {
  test('reads only this agent\'s facts, with the person\'s own thumbs', async () => {
    tables.office_agent_feedback.push(
      { org_id: 'o1', agent_id: 'ag1', step_id: 's1', kind: 'approved', created_by: 'u2', created_at: day(0) },
      { org_id: 'o1', agent_id: 'ag1', step_id: 's1', kind: 'thumb_up', created_by: 'u1', created_at: day(0) },
      { org_id: 'o1', agent_id: 'ag2', step_id: 's2', kind: 'rejected', created_by: 'u2', created_at: day(0) },
    )
    const card = await loadScorecard('o1', 'ag1', 'u1', 30, NOW)
    expect(card.score).toMatchObject({ runs: 2, failed: 1, approved: 1, rejected: 0, thumbsUp: 1 })
    expect(card.myThumbs).toEqual({ s1: 'up' })
    expect(card.health).toBe('not_enough_data')
    expect(card.paused).toBeNull()
  })
  test('an unknown agent is not found, and ids with odd characters are refused before any query', async () => {
    await expect(loadScorecard('o1', 'nope', 'u1')).rejects.toBeInstanceOf(AgentOutcomeError)
    await expect(loadScorecard('o1', 'a,b.eq.x', 'u1')).rejects.toBeInstanceOf(AgentOutcomeError)
  })
  test('pausing creates the row when there is none, resuming clears it, and the pause is readable', async () => {
    await setAgentPaused('o1', 'u1', 'ag1', true, 'too many rejections')
    expect(tables.office_agent_limits[0]).toMatchObject({ agent_id: 'ag1', monthly_budget_microusd: null, paused_reason: 'too many rejections' })
    expect(await readAgentPause('o1', 'ag1')).toEqual({ reason: 'too many rejections' })
    expect((await loadScorecard('o1', 'ag1', 'u1', 30, NOW)).paused?.reason).toBe('too many rejections')
    await setAgentPaused('o1', 'u1', 'ag1', false)
    expect(await readAgentPause('o1', 'ag1')).toBeNull()
  })
  test('pausing keeps an existing spending limit', async () => {
    tables.office_agent_limits.push({ org_id: 'o1', agent_id: 'ag1', monthly_budget_microusd: 5_000_000, fallback_model: 'gpt-4o-mini' })
    await setAgentPaused('o1', 'u1', 'ag1', true)
    expect(tables.office_agent_limits[0]).toMatchObject({ monthly_budget_microusd: 5_000_000, fallback_model: 'gpt-4o-mini' })
    expect(tables.office_agent_limits).toHaveLength(1)
  })
  test('another organization\'s agent cannot be paused', async () => {
    await expect(setAgentPaused('o2', 'u1', 'ag1', true)).rejects.toBeInstanceOf(AgentOutcomeError)
  })
})

describe('wiring', () => {
  const read = (p: string) => readFileSync(p, 'utf8')
  test('the desk runner checks the pause before any limit, model or budget work', () => {
    const runner = read('src/services/virtual-office/desk-agent-runner.ts')
    expect(runner.indexOf('readAgentPause(')).toBeGreaterThan(0)
    expect(runner.indexOf('readAgentPause(')).toBeLessThan(runner.indexOf('readAgentLimits(input.orgId'))
    expect(runner.indexOf('readAgentPause(')).toBeLessThan(runner.indexOf('reserveAiRunBudget('))
  })
  test('the approval route records the decision only after it succeeded', () => {
    const route = read('src/app/api/v1/virtual-office/approvals/[runId]/route.ts')
    expect(route.indexOf('resumeOfficeGraphRun(')).toBeLessThan(route.indexOf('recordRunDecision('))
  })
  test('pausing is for owners and admins', () => {
    expect(read('src/app/api/v1/virtual-office/agents/[agentId]/pause/route.ts').match(/requireOrgRole\(ctx, \['owner', 'admin'\]\)/g)).toHaveLength(2)
  })
  test('the migration is service-role only and documents its rollback', () => {
    const sql = read('supabase/migrations/20261209060000_office_agent_feedback.sql')
    expect(sql).toContain('revoke all on public.office_agent_feedback from public, anon, authenticated')
    expect(sql).toContain('Rollback')
    expect(sql).toContain("check (kind in ('approved', 'edited', 'rejected', 'thumb_up', 'thumb_down'))")
  })
})
