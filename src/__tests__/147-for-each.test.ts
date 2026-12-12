import { describe, expect, test } from 'bun:test'
import { executeNode } from '@/services/execution-engine'
import { validateWorkflowDAG } from '@/services/dag-validator'
import {
  FOR_EACH_AI_DEFAULT_MAX, FOR_EACH_ALLOWED_TYPES, FOR_EACH_DEFAULT_MAX, FOR_EACH_HARD_MAX, FOR_EACH_DURABLE_BATCH_DEFAULT,
  pickForEachItems, readForEachSetting, runForEachStep, withoutForEach, type StepResult,
} from '@/services/for-each'

const setting = (source = '{{ read.records }}', max = 50) => ({ source, max, hardMax: FOR_EACH_HARD_MAX, batchSize: FOR_EACH_DURABLE_BATCH_DEFAULT })
const ctx = { read: { records: [{ name: 'Ada', n: 1 }, { name: 'Bo', n: 2 }, { name: 'Cy', n: 3 }] } }

describe('readForEachSetting', () => {
  test('is null unless a reference is given', () => {
    expect(readForEachSetting({})).toBeNull()
    expect(readForEachSetting({ forEach: '   ' })).toBeNull()
    expect(readForEachSetting({ forEach: 5 })).toBeNull()
  })
  test('defaults and caps the item limit', () => {
    expect(readForEachSetting({ forEach: '{{ a.b }}' })).toEqual({ source: '{{ a.b }}', max: FOR_EACH_DEFAULT_MAX, hardMax: FOR_EACH_HARD_MAX, batchSize: FOR_EACH_DURABLE_BATCH_DEFAULT })
    expect(readForEachSetting({ forEach: '{{ a.b }}', forEachMax: 10 })?.max).toBe(10)
    expect(readForEachSetting({ forEach: '{{ a.b }}', forEachMax: 99999 })?.max).toBe(FOR_EACH_HARD_MAX)
    expect(readForEachSetting({ forEach: '{{ a.b }}', forEachMax: 0 })?.max).toBe(FOR_EACH_DEFAULT_MAX)
  })
  test('AI steps default to 20 and are capped at 50', () => {
    expect(readForEachSetting({ forEach: '{{ a.b }}' }, 'openai_completion')).toMatchObject({ max: 20, hardMax: 50 })
    expect(readForEachSetting({ forEach: '{{ a.b }}', forEachMax: 500 }, 'ai_agent')?.max).toBe(50)
    expect(readForEachSetting({ forEach: '{{ a.b }}', forEachMax: 500 }, 'rag_query')?.max).toBe(50)
    expect(readForEachSetting({ forEach: '{{ a.b }}', forEachMax: 500 }, 'http_request')?.max).toBe(500)
    expect(readForEachSetting({ forEach: '{{ a.b }}', forEachMax: 50000 }, 'http_request')?.max).toBe(FOR_EACH_HARD_MAX)
    expect(FOR_EACH_AI_DEFAULT_MAX).toBe(20)
  })
  test('withoutForEach drops only the loop settings', () => {
    expect(withoutForEach({ forEach: 'x', forEachMax: 3, text: 'hi' })).toEqual({ text: 'hi' })
  })
})

describe('pickForEachItems', () => {
  test('accepts a list, including an empty one', () => {
    expect(pickForEachItems([1, 2], setting())).toEqual({ ok: true, items: [1, 2] })
    expect(pickForEachItems([], setting())).toEqual({ ok: true, items: [] })
  })
  test('refuses a non-list and an over-long list before doing anything', () => {
    for (const bad of ['', 'text', { a: 1 }, null, undefined, 5]) {
      const r = pickForEachItems(bad, setting())
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('FOR_EACH_NOT_A_LIST')
    }
    const long = pickForEachItems([1, 2, 3], setting('{{ x }}', 2))
    expect(long.ok).toBe(false)
    if (!long.ok) { expect(long.code).toBe('FOR_EACH_TOO_MANY_ITEMS'); expect(long.message).toContain('Nothing was done') }
  })
})

describe('runForEachStep with real steps', () => {
  const run = (node: any, c: Record<string, unknown> = ctx, s = setting()) => runForEachStep(node, s, c, (n, cc) => executeNode(n, cc) as Promise<StepResult>)
  test('runs a Set Variable step once per item with item, index and total', async () => {
    const r = await run({ id: 's', type: 'set_variable', data: { variableName: 'v', value: '{{ index }}/{{ total }}: {{ item.name }}', forEach: '{{ read.records }}' } })
    expect(r.error).toBeUndefined()
    expect(r.output.count).toBe(3)
    expect(r.output.total).toBe(3)
    expect((r.output.results as any[]).map(x => x.value)).toEqual(['0/3: Ada', '1/3: Bo', '2/3: Cy'])
  })
  test('an empty list is a success with no results', async () => {
    const r = await run({ id: 's', type: 'set_variable', data: { variableName: 'v', value: 'x' } }, { read: { records: [] } })
    expect(r.error).toBeUndefined()
    expect(r.output).toEqual({ results: [], count: 0, total: 0 })
  })
  test('does not change the base context', async () => {
    const c = JSON.parse(JSON.stringify(ctx))
    await run({ id: 's', type: 'set_variable', data: { variableName: 'v', value: '{{ item.name }}' } }, c)
    expect(c).toEqual(ctx)
    expect('item' in c).toBe(false)
  })
  test('a list that is not a list fails with a plain message', async () => {
    const r = await run({ id: 's', type: 'set_variable', data: { variableName: 'v', value: 'x' } }, { read: {} })
    expect(r.error?.code).toBe('FOR_EACH_NOT_A_LIST')
  })
})

describe('runForEachStep failure handling', () => {
  const node = { id: 's', type: 'slack_message', data: { text: '{{ item.name }}' } }
  const failing = (at: number) => { const seen: string[] = []; const fn = async (n: any): Promise<StepResult> => { seen.push(n.data.text); return seen.length - 1 === at ? { output: {}, error: { message: 'boom', code: 'X' }, durationMs: 1 } : { output: { ok: true }, durationMs: 1 } }; return { fn, seen } }
  test('failing on the first item is a normal failure that can be run again', async () => {
    const { fn, seen } = failing(0)
    const r = await runForEachStep(node, setting(), ctx, fn)
    expect(seen).toEqual(['Ada'])
    expect(r.error?.code).toBe('X')
    expect(r.error?.outcome).toBeUndefined()
    expect(r.error?.message).toContain('Stopped at item 1 of 3')
  })
  test('failing after earlier items acted marks the outcome unknown and stops', async () => {
    const { fn, seen } = failing(2)
    const r = await runForEachStep(node, setting(), ctx, fn)
    expect(seen).toEqual(['Ada', 'Bo', 'Cy'])
    expect(r.error?.code).toBe('FOR_EACH_PARTIAL')
    expect(r.error?.outcome).toBe('unknown')
    expect(r.error?.retryable).toBe(false)
    expect(r.error?.message).toContain('The first 2 items already ran')
  })
  test('a stopped run does not start the next item', async () => {
    const ac = new AbortController()
    const seen: string[] = []
    const r = await runForEachStep(node, setting(), ctx, async (n: any) => { seen.push(n.data.text); ac.abort(); return { output: {}, durationMs: 1 } }, ac.signal)
    expect(seen).toEqual(['Ada'])
    expect(r.error?.outcome).toBe('unknown')
  })
})

describe('runForEachStep precheck (AI budget)', () => {
  const node = { id: 'a', type: 'openai_completion', data: { prompt: '{{ item.name }}' } }
  test('a failed precheck stops before any item runs', async () => {
    let ran = 0
    const r = await runForEachStep(node, setting(), ctx, async () => { ran++; return { output: {}, durationMs: 1 } }, undefined,
      async items => ({ message: `needs budget for ${items.length}`, code: 'AI_DAILY_BUDGET_EXCEEDED', retryable: false }))
    expect(ran).toBe(0)
    expect(r.error?.code).toBe('AI_DAILY_BUDGET_EXCEEDED')
    expect(r.error?.outcome).toBeUndefined()
  })
  test('a passing precheck lets every item run, with each item\'s own prompt', async () => {
    const prompts: string[] = []
    const r = await runForEachStep(node, setting(), ctx, async n => { prompts.push(String(n.data.prompt)); return { output: { response: 'ok' }, durationMs: 1 } }, undefined, async () => null)
    expect(prompts).toEqual(['Ada', 'Bo', 'Cy'])
    expect(r.output.count).toBe(3)
  })
})

describe('validation', () => {
  const wf = (data: Record<string, unknown>, type = 'http_request') => ({
    nodes: [
      { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'n', type: type as any, position: { x: 1, y: 0 }, data: { url: 'https://api.example.com/x', method: 'POST', ...data } },
    ],
    edges: [{ id: 'e', source: 't', target: 'n' }], variables: [],
  }) as any
  test('allowed step with a reference passes', () => {
    expect(validateWorkflowDAG(wf({ forEach: '{{ t.trigger.items }}' })).errors).toEqual([])
  })
  test('approval, trigger and branching steps are refused', () => {
    for (const type of ['human_approval', 'manual_trigger', 'condition']) {
      expect(FOR_EACH_ALLOWED_TYPES.has(type)).toBe(false)
      expect(validateWorkflowDAG(wf({ forEach: '{{ t.trigger.items }}', prompt: 'x', workflowId: 'w', condition: 'true' }, type)).errors.join(' ')).toContain('cannot run once per item')
    }
  })
  test('sub-workflow steps may repeat and are validated like the others', () => {
    expect(FOR_EACH_ALLOWED_TYPES.has('sub_workflow')).toBe(true)
    expect(validateWorkflowDAG(wf({ forEach: '{{ t.trigger.items }}', workflowId: 'w' }, 'sub_workflow')).errors).toEqual([])
  })
  test('AI steps may repeat and are validated like the others', () => {
    for (const type of ['openai_completion', 'ai_agent', 'rag_query']) expect(FOR_EACH_ALLOWED_TYPES.has(type)).toBe(true)
    expect(validateWorkflowDAG(wf({ forEach: '{{ t.trigger.items }}', prompt: 'Rate {{ item.name }}' }, 'openai_completion')).errors).toEqual([])
  })
  test('a list that is not a reference and a bad limit are reported', () => {
    expect(validateWorkflowDAG(wf({ forEach: 'a, b' })).errors.join(' ')).toContain('must be a reference')
    expect(validateWorkflowDAG(wf({ forEach: '{{ t.trigger.items }}', forEachMax: 'lots' })).errors.join(' ')).toContain('Most items')
  })
})

describe('engine wiring', () => {
  test('a step set to repeat is resolved per item and the AI path is skipped for it', async () => {
    const src = await Bun.file('src/services/execution-engine.ts').text()
    expect(src).toContain('const forEachSetting = readForEachSetting(node.data, node.type)')
    expect(src).toContain('forEachSetting ? node.data : resolveWorkflowTemplates(node.data, context)')
    expect(src).toContain('aiReservationTokens > 0 && !forEachBlocked')
    expect(src).toContain('runForEachStep(resolvedNode, forEachSetting, context')
  })
  test('a repeating AI step checks the whole list first, then reserves and settles each item', async () => {
    const src = await Bun.file('src/services/execution-engine.ts').text()
    expect(src).toContain('FOR_EACH_AI_TYPES.has(node.type)')
    expect(src).toContain('peekAiBudgetRemaining(executionOrgId)')
    expect(src).toContain("`${executionId}:${nodeExecId}:${String(stepContext.index)}`")
    expect(src).toContain('await reserveAiRunBudget(executionOrgId, reservationId, tokens')
    expect(src).toContain('await finalizeAiRunBudget(executionOrgId, reservationId')
    expect(src).toContain('await gateAiModel({ orgId: executionOrgId, provider, model')
  })
})
