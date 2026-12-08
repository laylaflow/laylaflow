import { describe, expect, test } from 'bun:test'
import { executeNode } from '@/services/execution-engine'
import {
  FOR_EACH_DURABLE_BATCH_MAX, FOR_EACH_DURABLE_BATCH_DEFAULT, FOR_EACH_DURABLE_THRESHOLD, FOR_EACH_DURABLE_SAMPLE_SIZE,
  readForEachSetting,
} from '@/services/for-each'
import {
  createSupabaseIteratorStore, runDurableForEachStep,
  type IteratorItemRow, type IteratorRunRecord, type IteratorRunStore, type IteratorRunStatus,
} from '@/services/iterator-run'

/** Enough time for a whole test-sized loop: no pause unless the test asks for one. */
const GENEROUS_DEADLINE = () => Date.now() + 120_000

/** An item step that records the value it was resolved with, so tests can assert order and repeats. */
const seen: unknown[] = []
const loopNode = (extra: Record<string, unknown> = {}) => ({
  id: 'loop',
  type: 'set_variable',
  data: { variableName: 'v', value: '{{ item }}', forEach: '{{ read.records }}', ...extra },
})

type StoredItem = IteratorItemRow & { run_id: string }

function memoryStore(): IteratorRunStore & { debug: () => { runs: IteratorRunRecord[]; items: StoredItem[]; pauses: number } } {
  const runs: IteratorRunRecord[] = []
  const items: StoredItem[] = []
  let pauseCount = 0
  const store: IteratorRunStore = {
    async findRun(executionId, nodeId) {
      const mine = runs.filter(r => r.execution_id === executionId && r.node_id === nodeId)
      return mine.length ? mine[mine.length - 1] : null
    },
    async createRun(input) {
      const run: IteratorRunRecord = {
        id: `run-${runs.length + 1}`,
        execution_id: input.executionId,
        node_id: input.nodeId,
        items_total: input.itemsTotal,
        batch_size: input.batchSize,
        completed_through: -1,
        source_hash: input.sourceHash,
        stopped_at: null,
        status: 'running',
      }
      runs.push(run)
      return run
    },
    async setStatus(runId, status, stoppedAt) {
      const run = runs.find(r => r.id === runId)
      if (!run) throw new Error('run missing')
      run.status = status as IteratorRunStatus
      if (stoppedAt !== undefined) run.stopped_at = stoppedAt
    },
    async bumpProgress(runId, completedThrough) {
      const run = runs.find(r => r.id === runId)
      if (!run) throw new Error('run missing')
      if (run.completed_through < completedThrough) run.completed_through = completedThrough
    },
    async listSettledItems(runId) {
      return items.filter(row => row.run_id === runId && row.status !== 'failed')
    },
    async recordItemOutcome(runId, index, outcome) {
      const existing = items.find(row => row.run_id === runId && row.item_index === index)
      if (existing) {
        existing.status = outcome.status
        existing.output = outcome.output ?? null
        existing.error = outcome.error ?? null
        existing.duration_ms = outcome.durationMs ?? null
        return
      }
      items.push({ run_id: runId, item_index: index, status: outcome.status, output: outcome.output ?? null, error: outcome.error ?? null, duration_ms: outcome.durationMs ?? null })
    },
    async pauseExecutionForIteratorWait() { pauseCount++ },
  }
  return { ...store, debug: () => ({ runs, items, pauses: pauseCount }) }
}

function baseParams(overrides: Partial<Parameters<typeof runDurableForEachStep>[0]> = {}) {
  const items = overrides.items ?? Array.from({ length: FOR_EACH_DURABLE_THRESHOLD + 50 }, (_, i) => i)
  return {
    executionId: 'exec-1',
    nodeId: 'loop',
    nodeExecutionId: 'ne-1',
    workflowId: 'wf-1',
    projectId: 'proj-1',
    orgId: 'org-1',
    node: loopNode(),
    setting: { source: '{{ read.records }}', max: 10_000, hardMax: 10_000, batchSize: FOR_EACH_DURABLE_BATCH_DEFAULT },
    items,
    context: { read: { records: items } },
    runOne: async (node: { data: Record<string, unknown> }, stepContext: Record<string, unknown>) => {
      seen.push(stepContext.item)
      return { output: { value: stepContext.item, index: stepContext.index }, durationMs: 1 }
    },
    signal: undefined,
    deadlineAt: GENEROUS_DEADLINE(),
    workerLeaseId: 'lease-1',
    store: memoryStore() as IteratorRunStore,
    ...overrides,
  } as Parameters<typeof runDurableForEachStep>[0]
}

describe('runDurableForEachStep', () => {
  test('processes the whole list, marks the run completed, and keeps the summary bounded', async () => {
    seen.length = 0
    const store = memoryStore()
    const result = await runDurableForEachStep(baseParams({ store }))
    if (!('output' in result)) throw new Error('expected a step result')
    expect(result.error).toBeUndefined()
    const output = result.output as Record<string, unknown>
    expect(output.count).toBe(250)
    expect(output.total).toBe(250)
    expect(output.resultsTruncated).toBe(true)
    expect((output.results as unknown[]).length).toBe(FOR_EACH_DURABLE_SAMPLE_SIZE)
    expect(output.runId).toBe('run-1')
    expect(output.batchSize).toBe(FOR_EACH_DURABLE_BATCH_DEFAULT)
    expect(seen).toHaveLength(250)
    expect(seen[0]).toBe(0)
    expect(seen[249]).toBe(249)
    const { runs, items, pauses } = store.debug()
    expect(runs[0].status).toBe('completed')
    expect(runs[0].completed_through).toBe(249)
    expect(items).toHaveLength(250)
    expect(pauses).toBe(0)
  })

  test('a fresh run does not repeat when the same context is replayed by templates with shuffled key order', async () => {
    seen.length = 0
    const store = memoryStore()
    await runDurableForEachStep(baseParams({ store }))
    const firstHash = (store.debug().runs[0] as unknown as { source_hash: string }).source_hash
    // A different key order is the same content: the hash must match so a resumed slice is not refused.
    const shuffled = [3, 1, 2]
    const shuffledItems = shuffled.map(i => ({ b: i, a: i }))
    expect(firstHash).toBeTruthy()
    expect(typeof firstHash).toBe('string')
    // Directly exercising the hash contract via a second run over reordered objects.
    const store2 = memoryStore()
    await runDurableForEachStep(baseParams({ store: store2, items: shuffledItems }))
    await runDurableForEachStep(baseParams({ store: store2, items: shuffledItems.map(x => ({ a: x.a, b: x.b })) }))
    expect(store2.debug().runs).toHaveLength(1)
  })

  test('pauses before the deadline and runs nothing that slice', async () => {
    seen.length = 0
    const store = memoryStore()
    const result = await runDurableForEachStep(baseParams({ store, deadlineAt: Date.now() }))
    expect('paused' in result && result.paused).toBe(true)
    expect(seen).toHaveLength(0)
    expect(store.debug().pauses).toBe(1)
    expect(store.debug().runs[0].status).toBe('running')
  })

  test('a second attempt continues from the cursor and never repeats settled items', async () => {
    seen.length = 0
    const store = memoryStore()
    // Slice 1: only 10 items fit the budget, then the loop pauses.
    const budget = { remaining: 10 }
    const result1 = await runDurableForEachStep(baseParams({
      store,
      runOne: async (node, stepContext) => {
        seen.push(stepContext.item)
        budget.remaining--
        if (budget.remaining <= 0) return { output: {}, error: { message: 'slice budget marker', code: 'SLICE_END' }, durationMs: 1 }
        return { output: { value: stepContext.item }, durationMs: 1 }
      },
    }))
    // The slice ends in a failure (the honest way a slice can end mid-item without a pause RPC).
    if (!('output' in result1) || !result1.error) throw new Error('expected a failed step result')
    expect(result1.error.code).toBe('FOR_EACH_PARTIAL')
    expect(store.debug().runs[0].status).toBe('failed')
    const failedSeen = seen.length
    expect(failedSeen).toBe(10)
    // Slice 2 (the resume): settled items 0..8 are never re-run; item 9 (the failed one) retries.
    const result2 = await runDurableForEachStep(baseParams({ store }))
    if (!('output' in result2)) throw new Error('expected a step result')
    expect(result2.error).toBeUndefined()
    expect(seen).toHaveLength(failedSeen + 241)
    expect(seen[0]).toBe(0)
    expect(seen[failedSeen - 2]).toBe(8)
    expect(seen[failedSeen - 1]).toBe(9)
    expect(seen[failedSeen]).toBe(9)
    expect((result2.output as Record<string, unknown>).count).toBe(250)
    expect(store.debug().runs[0].status).toBe('completed')
  })

  test('a completed run whose step checkpoint never landed replays its summary without re-running items', async () => {
    seen.length = 0
    const store = memoryStore()
    await runDurableForEachStep(baseParams({ store }))
    const callsBefore = seen.length
    const result = await runDurableForEachStep(baseParams({ store }))
    if (!('output' in result)) throw new Error('expected a step result')
    expect(result.error).toBeUndefined()
    expect(seen).toHaveLength(callsBefore)
    expect((result.output as Record<string, unknown>).count).toBe(250)
  })

  test('a stop-early completed run replays its summary and never runs past its stop point', async () => {
    seen.length = 0
    const store = memoryStore()
    const node = loopNode({ forEachStopWhen: '$.item === 2' })
    await runDurableForEachStep(baseParams({ store, node, items: [1, 2, 3, 4, 5] }))
    expect(seen).toEqual([1, 2])
    const result = await runDurableForEachStep(baseParams({ store, node, items: [1, 2, 3, 4, 5] }))
    if (!('output' in result)) throw new Error('expected a step result')
    expect(result.error).toBeUndefined()
    expect(seen).toEqual([1, 2])
    const output = result.output as Record<string, unknown>
    expect(output.stoppedEarly).toBe(true)
    expect(output.stoppedAt).toBe(1)
    expect(output.count).toBe(2)
    expect(store.debug().runs[0].status).toBe('completed')
  })

  test('a changed list refuses to run and aborts the recorded run', async () => {
    seen.length = 0
    const store = memoryStore()
    await runDurableForEachStep(baseParams({ store, items: [1, 2, 3] }))
    const result = await runDurableForEachStep(baseParams({ store, items: [1, 2, 3, 4] }))
    if (!('output' in result) || !result.error) throw new Error('expected an error result')
    expect(result.error.code).toBe('FOR_EACH_SOURCE_CHANGED')
    expect(seen).toHaveLength(3)
    expect(store.debug().runs[0].status).toBe('aborted')
  })

  test('skip and stop conditions work on the durable path and are counted', async () => {
    seen.length = 0
    const store = memoryStore()
    const node = loopNode({ forEachSkipWhen: '$.item % 2 === 0', forEachStopWhen: '$.item === 5' })
    const result = await runDurableForEachStep(baseParams({ store, node, items: [1, 2, 3, 4, 5, 6, 7] }))
    if (!('output' in result)) throw new Error('expected a step result')
    expect(result.error).toBeUndefined()
    const output = result.output as Record<string, unknown>
    expect(output.stoppedEarly).toBe(true)
    expect(output.stoppedAt).toBe(4)
    expect(output.skipped).toBe(2)
    expect(output.count).toBe(3)
    expect(seen).toEqual([1, 3, 5])
    expect(store.debug().runs[0].status).toBe('completed')
    expect(store.debug().runs[0].stopped_at).toBe(4)
  })

  test('an abort signal stops the loop and aborts the run', async () => {
    seen.length = 0
    const store = memoryStore()
    const controller = new AbortController()
    const result = await runDurableForEachStep(baseParams({
      store,
      signal: controller.signal,
      runOne: async (node, stepContext) => {
        seen.push(stepContext.item)
        controller.abort()
        return { output: { value: stepContext.item }, durationMs: 1 }
      },
    }))
    if (!('output' in result) || !result.error) throw new Error('expected an error result')
    expect(result.error.code).toBe('FOR_EACH_PARTIAL')
    expect(result.error.message).toContain('The run was stopped')
    expect(seen).toHaveLength(1)
    expect(store.debug().runs[0].status).toBe('aborted')
  })

  test('item outputs are checkpointed as they settle, not only at the end', async () => {
    seen.length = 0
    const store = memoryStore()
    await runDurableForEachStep(baseParams({ store, items: [1, 2, 3], setting: { source: '{{ read.records }}', max: 10_000, hardMax: 10_000, batchSize: 1 } }))
    const rows = store.debug().items
    expect(rows).toHaveLength(3)
    expect(rows.map(row => row.status)).toEqual(['completed', 'completed', 'completed'])
    expect((rows[0].output as Record<string, unknown>).value).toBe(1)
  })
})

describe('durable settings', () => {
  test('the batch size is read and clamped', () => {
    expect(readForEachSetting({ forEach: '{{ a.b }}', forEachBatchSize: 10 })?.batchSize).toBe(10)
    expect(readForEachSetting({ forEach: '{{ a.b }}', forEachBatchSize: 5000 })?.batchSize).toBe(FOR_EACH_DURABLE_BATCH_MAX)
    expect(readForEachSetting({ forEach: '{{ a.b }}' })?.batchSize).toBe(FOR_EACH_DURABLE_BATCH_DEFAULT)
  })
  test('loop settings are stripped from item data, including the batch size', async () => {
    const { withoutForEach } = await import('@/services/for-each')
    expect(withoutForEach({ forEach: 'x', forEachMax: 3, forEachBatchSize: 5, text: 'hi' })).toEqual({ text: 'hi' })
  })
})

describe('wiring', () => {
  test('the engine dispatches long lists to the durable iterator and handles the paused return', async () => {
    const src = await Bun.file('src/services/execution-engine.ts').text()
    expect(src).toContain('list.items.length > FOR_EACH_DURABLE_THRESHOLD')
    expect(src).toContain('runDurableForEachStep({')
    expect(src).toContain("if ('paused' in durable) { clearExecutionCredentialCache(executionId); return }")
    expect(src).toContain('deadlineAt: start + effectiveTimeoutMs')
    expect(src).toContain('store: getDurableIteratorStore()')
  })
  test('the worker sweep resumes due iterator waits on the shared timer', async () => {
    const src = await Bun.file('src/services/execution-worker.ts').text()
    expect(src).toContain("rpc('resume_due_iterator_waits'")
    expect(src).toContain('iterator-resume-')
    expect(src).toContain('void resumeDueIteratorWaits()')
  })
  test('the supabase store exposes the full contract without touching the client', () => {
    const store = createSupabaseIteratorStore()
    for (const method of ['findRun', 'createRun', 'setStatus', 'bumpProgress', 'listSettledItems', 'recordItemOutcome', 'pauseExecutionForIteratorWait']) {
      expect(typeof (store as unknown as Record<string, unknown>)[method]).toBe('function')
    }
  })
  test('a repeating real step over a durable-sized list resolves per item through executeNode', async () => {
    seen.length = 0
    const items = Array.from({ length: FOR_EACH_DURABLE_THRESHOLD + 10 }, (_, i) => i)
    const store = memoryStore()
    const result = await runDurableForEachStep(baseParams({
      store,
      items,
      node: { id: 'loop', type: 'set_variable', data: { variableName: 'v', value: '{{ index }}:{{ total }}' } },
      runOne: (node, stepContext) => {
        seen.push(stepContext.item)
        return executeNode(node, stepContext) as Promise<{ output: Record<string, unknown>; error?: { message: string }; durationMs: number }>
      },
    }))
    if (!('output' in result)) throw new Error('expected a step result')
    expect(result.error).toBeUndefined()
    expect(seen).toHaveLength(items.length)
    const rows = store.debug().items
    expect((rows[0].output as Record<string, unknown>).value).toBe('0:210')
    expect((rows[209].output as Record<string, unknown>).value).toBe('209:210')
  })
})
