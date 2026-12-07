import { describe, expect, test } from 'bun:test'
import { isRaceEligible, planRaceGroups, raceFirstSuccess, readRaceGroup } from '@/services/execution-race'

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const run = (ms: number, value: string, fail = false) => async (signal: AbortSignal) => {
  await Promise.race([wait(ms), new Promise<void>(r => signal.addEventListener('abort', () => r(), { once: true }))])
  return signal.aborted ? { error: { code: 'ABORTED' }, value: 'aborted' } : fail ? { error: { code: 'BOOM' }, value } : { value }
}

describe('race eligibility', () => {
  test('only computing steps and read-only requests may race', () => {
    expect(isRaceEligible('javascript', {})).toBe(true)
    expect(isRaceEligible('http_request', {})).toBe(true)
    expect(isRaceEligible('http_request', { method: 'get' })).toBe(true)
    expect(isRaceEligible('http_request', { method: 'POST' })).toBe(false)
    expect(isRaceEligible('slack_message', {})).toBe(false)
    expect(isRaceEligible('gmail_send', {})).toBe(false)
    expect(isRaceEligible('spreadsheet', {})).toBe(false)
  })
  test('group names are validated', () => {
    expect(readRaceGroup({ raceGroup: ' fastest ' })).toBe('fastest')
    expect(readRaceGroup({ raceGroup: 'bad name!' })).toBeNull()
    expect(readRaceGroup({ raceGroup: 5 })).toBeNull()
    expect(readRaceGroup(null)).toBeNull()
    expect(readRaceGroup({})).toBeNull()
  })
})

describe('planRaceGroups', () => {
  test('groups need two members and every member must be eligible', () => {
    const wave = [
      { type: 'http_request', data: { raceGroup: 'a' } },
      { type: 'http_request', data: { raceGroup: 'a', method: 'GET' } },
      { type: 'javascript', data: { raceGroup: 'solo' } },
      { type: 'http_request', data: { raceGroup: 'bad' } },
      { type: 'slack_message', data: { raceGroup: 'bad' } },
      { type: 'javascript', data: {} },
    ]
    const plan = planRaceGroups(wave)
    expect([...plan.keys()]).toEqual(['a'])
    expect(plan.get('a')).toEqual([0, 1])
  })
  test('steps without a raceGroup change nothing', () => {
    expect(planRaceGroups([{ type: 'javascript', data: {} }, { type: 'javascript', data: {} }]).size).toBe(0)
  })
})

describe('raceFirstSuccess', () => {
  test('the first success wins and the others are stopped', async () => {
    const out = await raceFirstSuccess([run(80, 'slow'), run(5, 'fast'), run(60, 'mid')])
    expect(out.winner).toBe(1)
    expect(out.results[1]).toEqual({ value: 'fast' })
    expect((out.results[0] as any).error.code).toBe('ABORTED')
    expect((out.results[2] as any).error.code).toBe('ABORTED')
  })
  test('a fast failure does not win; the next success does', async () => {
    const out = await raceFirstSuccess([run(2, 'bad', true), run(20, 'good')])
    expect(out.winner).toBe(1)
    expect((out.results[0] as any).error.code).toBe('BOOM')
  })
  test('when every member fails there is no winner and each failure is kept', async () => {
    const out = await raceFirstSuccess([run(2, 'a', true), run(4, 'b', true)])
    expect(out.winner).toBe(-1)
    expect(out.results.map((r: any) => r.error.code)).toEqual(['BOOM', 'BOOM'])
  })
  test('an abort from the parent stops everyone and nobody wins', async () => {
    const parent = new AbortController()
    setTimeout(() => parent.abort(), 5)
    const out = await raceFirstSuccess([run(100, 'a'), run(100, 'b')], parent.signal)
    expect(out.winner).toBe(-1)
  })
  test('waits for every run to settle before returning', async () => {
    let settled = 0
    const slowToStop = async (signal: AbortSignal): Promise<{ value: string; error?: { code: string } }> => { await new Promise<void>(r => signal.addEventListener('abort', () => r(), { once: true })); await wait(15); settled += 1; return { value: '', error: { code: 'ABORTED' } } }
    const out = await raceFirstSuccess([run(1, 'win'), slowToStop])
    expect(out.winner).toBe(0)
    expect(settled).toBe(1)
  })
})

describe('engine wiring', () => {
  const { readFileSync } = require('node:fs') as typeof import('node:fs')
  const engine = readFileSync('src/services/execution-engine.ts', 'utf8')
  test('races run inside the branch wave and losers are recorded as skipped, not failed', () => {
    expect(engine).toContain("from './execution-race'")
    const wave = engine.indexOf('planRaceGroups(wave.map')
    expect(wave).toBeGreaterThan(engine.indexOf("rpc('begin_branch_node_executions'"))
    expect(engine).toContain('raceFirstSuccess(')
    const lost = engine.indexOf('if (raceLost.has(index))')
    expect(lost).toBeGreaterThan(wave)
    expect(lost).toBeLessThan(engine.indexOf("rpc('checkpoint_node_success'", lost))
    expect(engine).toContain("code: 'RACE_LOST'")
    expect(engine).toContain("status: 'skipped'")
  })
  test('the race helpers only run for members that declare a raceGroup', () => {
    // planRaceGroups returns nothing without data.raceGroup, so ordinary waves keep the plain path.
    expect(planRaceGroups([{ type: 'http_request', data: {} }, { type: 'http_request', data: {} }]).size).toBe(0)
  })
})

describe('property panel', () => {
  const { readFileSync } = require('node:fs') as typeof import('node:fs')
  const panel = readFileSync('src/components/canvas/property-panel.tsx', 'utf8')
  test('eligible steps get a race group field and it clears when emptied', () => {
    expect(panel).toContain('isRaceEligible(selectedNode.type, selectedNode.data) && <RaceGroupField')
    expect(panel).toContain("raceGroup: e.target.value.trim() === '' ? undefined : e.target.value")
  })
})
