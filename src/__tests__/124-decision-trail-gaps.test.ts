import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createDelegationTool, type DelegationOutcome } from '@/services/agent-delegation'
import type { AgentRunTrace } from '@/services/agent-run-trace'
import type { ToolDef } from '@/services/ai-orchestrator'
import { describeTrace } from '@/lib/agent-run-trace-view'
import { buildDelegationHistory, type DelegationRow } from '@/services/agent-delegation-history'

// Decision trail gaps (Phase 3): sub-agent runs and runs the sweep closed now leave a trail too.

const lent: ToolDef = { name: 'read_things', description: '', parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }) }

async function delegate(child: (input: any) => Promise<unknown>) {
  const finished: Array<{ outcome: DelegationOutcome; trace: AgentRunTrace | undefined }> = []
  const tool = createDelegationTool({
    parentRunId: 'run-1', depth: 0, config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'k' },
    grantableTools: [lent],
    reserveBudget: async () => true, settleBudget: async () => {},
    onChildFinished: (_record, outcome, trace) => { finished.push({ outcome, trace }) },
    runChild: child as any,
  })!
  const outcome = await tool.execute({ task: 'look', tools: ['read_things'] }) as DelegationOutcome
  return { outcome, finished }
}

describe('sub-agent decision trail', () => {
  test('a child that answers records its steps, and the trail is handed to the recorder, not to the parent model', async () => {
    const { outcome, finished } = await delegate(async (input: any) => {
      input.onStep({ kind: 'tool', tool: 'read_things', argKeys: ['q'], outcome: 'ok', resultChars: 42 })
      input.onStep({ kind: 'answer', answerChars: 10 })
      return { finalAnswer: 'done', iterations: [], toolCalls: [{}], totalTokens: { totalTokens: 5, usageReported: true } }
    })
    expect(outcome.status).toBe('completed')
    expect(JSON.stringify(outcome)).not.toContain('stopReason')
    expect(JSON.stringify(outcome)).not.toContain('argKeys')
    expect(finished).toHaveLength(1)
    expect(finished[0].trace).toMatchObject({ version: 1, stopReason: 'answered', uncertainty: [] })
    expect(finished[0].trace!.steps).toEqual([
      { step: 1, kind: 'tool', tool: 'read_things', argKeys: ['q'], outcome: 'ok', resultChars: 42 },
      { step: 2, kind: 'answer', answerChars: 10 },
    ])
  })
  test('a child that fails after a tool error records why it stopped and what went wrong, never the error text', async () => {
    const { outcome, finished } = await delegate(async (input: any) => {
      input.onStep({ kind: 'tool', tool: 'read_things', argKeys: ['secret_argument_name'], outcome: 'error' })
      throw Object.assign(new Error('token sk-live-123 leaked in message'), { code: 'AGENT_DEADLINE' })
    })
    expect(outcome.status).toBe('failed')
    const trace = finished[0].trace!
    expect(trace.stopReason).toBe('deadline')
    expect(trace.uncertainty).toEqual(['tool_error', 'no_answer'])
    expect(JSON.stringify(trace)).not.toContain('sk-live-123')
  })
  test('a child that is refused before it starts has no run, so no trail is invented', async () => {
    const finished: unknown[] = []
    const tool = createDelegationTool({
      parentRunId: 'run-1', depth: 0, config: { provider: 'openai', model: 'm', apiKey: 'k' }, grantableTools: [lent],
      reserveBudget: async () => false, settleBudget: async () => {},
      onChildFinished: (_r, _o, trace) => { finished.push(trace) },
      runChild: (async () => { throw new Error('must not run') }) as any,
    })!
    expect(((await tool.execute({ task: 'x', tools: ['read_things'] })) as DelegationOutcome).status).toBe('refused')
    expect(finished).toHaveLength(0)
  })
  test('a trail recorder failure prevents an unpersisted child result being reported as successful', async () => {
    const tool = createDelegationTool({
      parentRunId: 'run-1', depth: 0, config: { provider: 'openai', model: 'm', apiKey: 'k' }, grantableTools: [lent],
      reserveBudget: async () => true, settleBudget: async () => {},
      onChildFinished: () => { throw new Error('db down') },
      runChild: (async () => ({ finalAnswer: 'ok', iterations: [], toolCalls: [], totalTokens: { totalTokens: 1 } })) as any,
    })!
    expect(await tool.execute({ task: 'x', tools: ['read_things'] })).toMatchObject({ status: 'failed', code: 'DELEGATION_PROVENANCE_UNAVAILABLE' })
  })
})

describe('where the trail is stored and shown', () => {
  const extensions = readFileSync('src/services/agent-run-extensions.ts', 'utf8')
  test('the run route stores the child trail with the outcome', () => {
    expect(extensions).toContain('onChildFinished: async (record, outcome, trace) =>')
    expect(extensions).toContain('...(trace ? { trace } : {})')
  })
  const row = (over: Partial<DelegationRow>): DelegationRow => ({ child_run_id: 'c1', parent_run_id: 'run-1', depth: 1, tool_names: [], status: 'completed', error_code: null, total_tokens: 1, tool_calls: 0, started_at: '2026-11-13T10:00:00Z', finished_at: '2026-11-13T10:00:05Z', ...over })
  test('the history carries the trail to the page, and old rows without one show null', () => {
    const trace = { version: 1, steps: [], droppedSteps: 0, stopReason: 'answered', uncertainty: [] }
    const entries = buildDelegationHistory([row({ trace }), row({ child_run_id: 'c2' })], new Map([['run-1', 'me']]), { userId: 'me', isAdmin: false })
    expect(entries.find(e => e.childRunId === 'c1')!.trace).toEqual(trace)
    expect(entries.find(e => e.childRunId === 'c2')!.trace).toBeNull()
  })
  test('the history query asks for the trail and the page renders it as text only', () => {
    expect(readFileSync('src/services/agent-delegation-history.ts', 'utf8')).toContain("finished_at,trace')")
    const page = readFileSync('src/components/settings/agent-memory-page.tsx', 'utf8')
    expect(page).toContain('<ChildTrail trace={entry.trace} />')
    expect(page).toContain("entry.status !== 'running' && entry.status !== 'refused'")
    expect(page).not.toMatch(/dangerouslySetInnerHTML/)
  })
})

describe('the interrupted trail reads plainly', () => {
  const swept = { version: 1, steps: [], droppedSteps: 0, stopReason: 'interrupted', uncertainty: ['steps_lost', 'no_answer'] }
  test('says the process ended and that the steps were not recorded', () => {
    const view = describeTrace(swept)!
    expect(view.stop).toEqual({ label: 'Stopped: the process running it ended before it finished', ok: false })
    expect(view.flags).toContain('What it did before it stopped was not recorded')
    expect(view.flags).toContain('The run did not produce an answer')
  })
  test('the exact trail the database writes (0092) is the one this page understands', () => {
    const sql = readFileSync('supabase/migrations/0092_agent_trace_for_children_and_interrupted_runs.sql', 'utf8')
    const literal = /v_interrupted jsonb := '(.+?)'::jsonb/.exec(sql)?.[1]
    expect(JSON.parse(literal!)).toEqual(swept)
  })
  test('the sweep script covers it against a real database', () => {
    expect(readFileSync('scripts/test-agent-sweep-sql.sh', 'utf8')).toContain('a swept run gets the interrupted trail')
  })
})
