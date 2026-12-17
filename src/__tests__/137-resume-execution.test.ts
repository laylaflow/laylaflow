import { describe, it, expect } from 'bun:test'
import fs from 'node:fs'
import { carriedStepIds, findChangedCarriedSteps, findUnknownOutcomeStep, downstreamNodeIds, findReconciledSuccessInReplayRange } from '@/services/execution-resume'
import type { WorkflowDefinition } from '@/lib/types'

const n = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type: type as never, position: { x: 0, y: 0 }, data })
const def = (nodes: ReturnType<typeof n>[], edges: Array<[string, string]>): WorkflowDefinition => ({ nodes, edges: edges.map(([source, target], i) => ({ id: `e${i}`, source, target })), variables: [] })

describe('findUnknownOutcomeStep', () => {
  it('blocks resume when a failed write timed out after the provider may have accepted it', () => {
    const emailTimeout = { node_type: 'gmail_send', status: 'timeout', error: { code: 'TIMEOUT' } }
    expect(findUnknownOutcomeStep([emailTimeout])).toBe(emailTimeout)

    const httpPost = { node_type: 'http_request', status: 'error', input: { method: 'POST' }, error: { code: 'EXECUTION_ERROR' } }
    expect(findUnknownOutcomeStep([httpPost])).toBe(httpPost)
  })

  it('allows resume after failed pure work or explicitly read-only requests', () => {
    expect(findUnknownOutcomeStep([{ node_type: 'formula', status: 'timeout', error: { code: 'TIMEOUT' } }])).toBeUndefined()
    expect(findUnknownOutcomeStep([{ node_type: 'http_request', status: 'timeout', input: { method: 'GET' }, error: { code: 'TIMEOUT' } }])).toBeUndefined()
  })

  it('flags steps whose outcome is not known, and nothing else', () => {
    expect(findUnknownOutcomeStep([{ status: 'error', error: { code: 'PROVIDER_OUTCOME_UNKNOWN' } }])).toBeDefined()
    expect(findUnknownOutcomeStep([{ status: 'error', error: { code: 'WORKER_CRASH_DURING_NODE' } }])).toBeDefined()
    expect(findUnknownOutcomeStep([{ status: 'timeout', error: { outcome: 'unknown' } }])).toBeDefined()
    expect(findUnknownOutcomeStep([{ status: 'error', error: { code: 'HTTP_401', message: 'nope' } }])).toBeUndefined()
    expect(findUnknownOutcomeStep([{ status: 'success', error: null }, { status: 'skipped', error: { code: 'UPSTREAM_NODE_SKIPPED' } }])).toBeUndefined()
    expect(findUnknownOutcomeStep([])).toBeUndefined()
  })
})

describe('reconciled success replay boundaries', () => {
  const graph = def([n('a','trigger'),n('b','slack_message'),n('c','formula'),n('d','http_request'),n('x','formula')],[['a','b'],['b','c'],['c','d']])
  it('computes the selected node and all downstream nodes once', () => {
    expect(downstreamNodeIds(graph,'b').sort()).toEqual(['b','c','d'])
  })
  it('allows replay only when every confirmed-success action is carried as an upstream checkpoint', () => {
    expect(findReconciledSuccessInReplayRange(graph,'a',['b'])).toBe('b')
    expect(findReconciledSuccessInReplayRange(graph,'b',['b'])).toBe('b')
    expect(findReconciledSuccessInReplayRange(graph,'c',['b'])).toBeUndefined()
    expect(findReconciledSuccessInReplayRange(graph,'c',['x'])).toBe('x')
    expect(findReconciledSuccessInReplayRange(graph,'x',['b'])).toBe('b')
    expect(findReconciledSuccessInReplayRange(graph,'d',['b','c'])).toBeUndefined()
  })
})

describe('carriedStepIds', () => {
  it('carries success and skipped steps once each, never failed ones', () => {
    expect(carriedStepIds([
      { node_id: 'a', status: 'success' }, { node_id: 'a', status: 'success' }, { node_id: 'b', status: 'skipped' },
      { node_id: 'c', status: 'error' }, { node_id: 'd', status: 'running' }, { node_id: 5, status: 'success' },
    ]).sort()).toEqual(['a', 'b'])
  })
})

describe('findChangedCarriedSteps', () => {
  const before = def([n('a', 'set_variable', { variableName: 'v', label: 'Start' }), n('b', 'slack_message', { channel: '#x', label: 'Notify' }), n('c', 'http_request', { url: 'https://old' })], [['a', 'b'], ['b', 'c']])
  it('allows fixing only the failed step and later ones', () => {
    const after = def([n('a', 'set_variable', { variableName: 'v', label: 'Start' }), n('b', 'slack_message', { channel: '#x', label: 'Notify' }), n('c', 'http_request', { url: 'https://fixed' }), n('d', 'formula', { expression: '1' })], [['a', 'b'], ['b', 'c'], ['c', 'd']])
    expect(findChangedCarriedSteps(before, after, ['a', 'b'])).toEqual([])
  })
  it('ignores label, position and pinned samples', () => {
    const after = def([n('a', 'set_variable', { variableName: 'v', label: 'Renamed', pinned: { x: 1 } }), { ...n('b', 'slack_message', { channel: '#x' }), position: { x: 99, y: 99 } }, n('c', 'http_request', { url: 'https://old' })], [['a', 'b'], ['b', 'c']])
    expect(findChangedCarriedSteps(before, after, ['a', 'b'])).toEqual([])
  })
  it('names carried steps that were changed, rewired or removed', () => {
    const edited = def([n('a', 'set_variable', { variableName: 'other' }), n('b', 'slack_message', { channel: '#x' }), n('c', 'http_request', { url: 'https://old' })], [['a', 'b'], ['b', 'c']])
    expect(findChangedCarriedSteps(before, edited, ['a', 'b'])).toEqual(['Start'])
    const rewired = def([n('a', 'set_variable', { variableName: 'v' }), n('b', 'slack_message', { channel: '#x' }), n('c', 'http_request', { url: 'https://old' })], [['b', 'c']])
    expect(findChangedCarriedSteps(before, rewired, ['a', 'b'])).toEqual(['Notify'])
    const removed = def([n('a', 'set_variable', { variableName: 'v' })], [])
    expect(findChangedCarriedSteps(before, removed, ['a', 'b'])).toEqual(['Notify'])
    const retyped = def([n('a', 'set_variable', { variableName: 'v' }), n('b', 'gmail_send', { channel: '#x' })], [['a', 'b']])
    expect(findChangedCarriedSteps(before, retyped, ['b'])).toEqual(['Notify'])
  })
  it('rejects a carried checkpoint that has no node in the source snapshot', () => {
    const current = def([n('legacy-node', 'gmail_send', { to: 'new@example.com' })], [])
    // The checkpoint exists in node_executions, but the source workflow snapshot
    // cannot explain it. Never reuse its output based on a coincidental ID match.
    expect(findChangedCarriedSteps(def([], []), current, ['legacy-node'])).toEqual(['gmail_send'])
    expect(findChangedCarriedSteps(def([], []), def([], []), ['orphaned-node'])).toEqual(['orphaned-node'])
  })
  it('key order in settings does not count as a change', () => {
    const a = def([n('x', 'http_request', { url: 'u', method: 'GET', headers: { a: 1, b: 2 } })], [])
    const b = def([n('x', 'http_request', { headers: { b: 2, a: 1 }, method: 'GET', url: 'u' })], [])
    expect(findChangedCarriedSteps(a, b, ['x'])).toEqual([])
  })
})

describe('resume wiring', () => {
  const route = fs.readFileSync('src/app/api/v1/executions/[id]/resume/route.ts', 'utf8')
  const engine = fs.readFileSync('src/services/execution-engine.ts', 'utf8')
  it('checks access, status, unknown outcomes and changed steps before starting, and uses the atomic copy', () => {
    const order = ['verifyOrgAccess', "execution.status !== 'failed'", 'findUnknownOutcomeStep(', 'findChangedCarriedSteps(', 'startExecution('].map(token => route.indexOf(token))
    expect(order.every(index => index > -1)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(route).toContain('resumeFrom: id')
    expect(route).toContain(".select('node_id, node_type, input, status, error')")
    expect(route).toContain("input: decodeSensitiveField('node_executions', 'input', row.input)")
    expect(engine).toContain("rpc(rpcName,")
    expect(engine).toContain("'resume_execution_from_checkpoints'")
    expect(engine).toContain("'resume_execution_from_node_checkpoints'")
    expect(engine).toContain('resumeNodeFilter')
    expect(engine).toContain('resumeFrom')
    expect(engine).toContain(".select('id,node_id,node_type,input,status,error')")
    expect(engine).toContain(".select('id, node_id, node_type, input, status, error')")
    // The pattern `input: decodeSensitiveField('node_executions', 'input', row.input)`
    // appears once per replay/resume entry point that does its own step-row
    // lookup: replayExecution, replayExecutionFromStep, and the
    // debug-replay-with-overrides path all decode the same sensitive
    // columns. Assert at least two occurrences so the count is allowed
    // to grow as more replay paths are added, but never shrink below the
    // original two.
    const decodeMatches = engine.match(/input: decodeSensitiveField\('node_executions', 'input', row\.input\)/g) || []
    expect(decodeMatches.length).toBeGreaterThanOrEqual(2)
    // Same for the error-column decode — every step-row lookup decodes both.
    const errorDecodes = engine.match(/error: decodeSensitiveField\('node_executions', 'error', row\.error\)/g) || []
    expect(errorDecodes.length).toBeGreaterThanOrEqual(2)
  })
  it('the migration copies checkpoints and the run in one function and is service-role only', () => {
    const sql = fs.readFileSync('supabase/migrations/0088_resume_execution_from_checkpoints.sql', 'utf8')
    expect(sql).toContain('insert into public.executions')
    expect(sql).toContain('insert into public.node_executions')
    expect(sql).toContain("status in ('success', 'skipped')")
    expect(sql).toContain('to service_role')
    expect(sql).toContain('from public, anon, authenticated')
  })
  it('the page offers the button only on failed runs', () => {
    const page = fs.readFileSync('src/components/executions/execution-detail-page.tsx', 'utf8')
    expect(page).toMatch(/execution\.status === 'failed' && \(\s*<Button[\s\S]{0,200}resume-from-failed/)
  })
})
