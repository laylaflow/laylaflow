/**
 * Durable "Run once per item": lists above FOR_EACH_DURABLE_THRESHOLD items run
 * through a checkpointed iterator run, so a loop can process thousands of
 * records across many execution attempts without repeating a side effect.
 *
 * Why this exists: the in-memory loop (`runForEachStep`) holds every output in
 * the execution context and cannot survive the run's own time budget. A
 * durable loop instead:
 *
 *  1. Spills its progress to `workflow_iterator_runs` +
 *    `workflow_iterator_items` — one row per settled item (completed or
 *    skipped), flushed before the loop stops, so a worker crash never repeats
 *    an item that already acted.
 *  2. Pauses the execution transactionally (`pause_execution_for_iterator_wait`,
 *     wait_kind 'iterator') before its slice of the attempt's time budget runs
 *    out. A worker sweep flips due waits back to 'pending' WITHOUT completing
 *    the step's checkpoint, so the engine re-enters the step and the loop
 *    continues from its cursor. This is what lets a 10,000-item loop outlive
 *    the per-attempt time budget: each attempt processes a slice, pauses,
 *    resumes.
 *  3. Returns a bounded summary — `results` keeps the first
 *    FOR_EACH_DURABLE_SAMPLE_SIZE item outputs plus `resultsTruncated`,
 *    `count` and `total` — so thousands of outputs never enter the execution
 *    context (the 4 MiB cap stays intact). Full per-item outputs remain in
 *    `workflow_iterator_items`, sealed at rest like node outputs.
 *
 * Resume semantics (all continuation is scoped to one execution + node, so
 * replays that start a new execution always start a fresh loop):
 *  - a 'running' run continues from its first unsettled index;
 *  - a 'failed' run continues the same way — the user's "Resume from failed
 *    step" replays only the failed item onward, never the items that acted;
 *  - a 'completed' run rebuilds its summary from the item rows (a crash between
 *    marking the run complete and writing the step checkpoint replays the
 *    summary without re-running any item);
 *  - a list whose length or content hash changed against the recorded run is
 *    refused with FOR_EACH_SOURCE_CHANGED — the recorded run is aborted and the
 *    error tells the person to inspect what already ran.
 *
 * AI and sub-workflow steps never reach this path: their lists are capped at 50
 * items, so they stay on the in-memory loop with their per-item budget
 * settlement unchanged.
 */

import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { encodeSensitiveField } from './data-encryption'
import {
  FOR_EACH_DURABLE_BATCH_MAX, FOR_EACH_DURABLE_SAMPLE_SIZE, FOR_EACH_PAUSE_MARGIN_MS,
  evaluateForEachCondition, itemContext, partialFailure, readForEachConditions, withoutForEach,
  type ForEachSetting, type StepNode, type StepResult,
} from './for-each'
import { resolveWorkflowTemplates } from './workflow-template'

export const FOR_EACH_ITERATOR_WAIT_KIND = 'iterator'
/** How long a paused loop waits before the sweep resumes it. */
export const FOR_EACH_ITERATOR_RESUME_DELAY_MS = 2_000

export type IteratorRunStatus = 'running' | 'completed' | 'failed' | 'aborted'
export type IteratorItemStatus = 'completed' | 'skipped' | 'failed'

export interface IteratorRunRecord {
  id: string
  execution_id: string
  node_id: string
  items_total: number
  batch_size: number
  completed_through: number
  source_hash: string | null
  status: IteratorRunStatus
  stopped_at: number | null
}

export interface IteratorItemRow {
  item_index: number
  status: IteratorItemStatus
  output: unknown
  error: unknown
  duration_ms: number | null
}

/**
 * Persistence for the durable loop, injected so the orchestrator stays
 * testable: the engine wires `createSupabaseIteratorStore()`, tests wire an
 * in-memory store. Every method may reject; a rejected persistence call fails
 * the node loudly while the run row stays 'running' — a loop whose checkpoints
 * cannot be written must not mark itself finished, and the resume continues
 * from the cursor instead of repeating items that already acted.
 */
export interface IteratorRunStore {
  /** The most recent run for this execution + node regardless of status, or null. */
  findRun(executionId: string, nodeId: string): Promise<IteratorRunRecord | null>
  createRun(input: { executionId: string; nodeId: string; workflowId: string; projectId: string; orgId: string; itemsTotal: number; batchSize: number; sourceHash: string }): Promise<IteratorRunRecord>
  setStatus(runId: string, status: IteratorRunStatus, stoppedAt?: number | null): Promise<void>
  bumpProgress(runId: string, completedThrough: number): Promise<void>
  listSettledItems(runId: string): Promise<IteratorItemRow[]>
  recordItemOutcome(runId: string, index: number, outcome: { status: IteratorItemStatus; output?: Record<string, unknown>; error?: Record<string, unknown>; durationMs?: number }): Promise<void>
  /** Transactional pause: node row to 'waiting', execution to wait_kind 'iterator'. */
  pauseExecutionForIteratorWait(input: { executionId: string; nodeExecutionId: string; nodeId: string; orgId: string; workerLeaseId: string | null; resumeAt: string }): Promise<void>
}

/** Supabase-backed store for production workers. */
export function createSupabaseIteratorStore(): IteratorRunStore {
  const runs = () => supabaseAdmin.from(TABLES.workflow_iterator_runs)
  const items = () => supabaseAdmin.from(TABLES.workflow_iterator_items)

  async function findRun(executionId: string, nodeId: string): Promise<IteratorRunRecord | null> {
    const { data, error } = await runs()
      .select('id, execution_id, node_id, items_total, batch_size, completed_through, source_hash, status, stopped_at')
      .eq('execution_id', executionId)
      .eq('node_id', nodeId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) throw error
    return (data as IteratorRunRecord | null) ?? null
  }

  async function createRun(input: { executionId: string; nodeId: string; workflowId: string; projectId: string; orgId: string; itemsTotal: number; batchSize: number; sourceHash: string }): Promise<IteratorRunRecord> {
    const { data, error } = await runs()
      .insert({
        execution_id: input.executionId,
        node_id: input.nodeId,
        workflow_id: input.workflowId,
        project_id: input.projectId,
        org_id: input.orgId,
        items_total: input.itemsTotal,
        batch_size: input.batchSize,
        source_hash: input.sourceHash,
        completed_through: -1,
        status: 'running',
      })
      .select('id, execution_id, node_id, items_total, batch_size, completed_through, source_hash, status, stopped_at')
      .single()
    if (error) throw error
    return data as IteratorRunRecord
  }

  async function setStatus(runId: string, status: IteratorRunStatus, stoppedAt?: number | null): Promise<void> {
    const changes: Record<string, unknown> = { status, updated_at: new Date().toISOString() }
    if (stoppedAt !== undefined) changes.stopped_at = stoppedAt
    const { error } = await runs().update(changes).eq('id', runId)
    if (error) throw error
  }

  async function bumpProgress(runId: string, completedThrough: number): Promise<void> {
    // Monotonic: a stale attempt (or a pause between batches) never lowers the cursor.
    const { error } = await runs()
      .update({ completed_through: completedThrough, updated_at: new Date().toISOString() })
      .eq('id', runId)
      .lt('completed_through', completedThrough)
    if (error) throw error
  }

  async function listSettledItems(runId: string): Promise<IteratorItemRow[]> {
    const { data, error } = await items()
      .select('item_index, status, output, error, duration_ms')
      .eq('run_id', runId)
      .in('status', ['completed', 'skipped'])
      .order('item_index', { ascending: true })
    if (error) throw error
    return (data ?? []) as IteratorItemRow[]
  }

  async function recordItemOutcome(runId: string, index: number, outcome: { status: IteratorItemStatus; output?: Record<string, unknown>; error?: Record<string, unknown>; durationMs?: number }): Promise<void> {
    // Upsert: re-running a previously failed item overwrites its failed attempt.
    const { error } = await items()
      .upsert({
        run_id: runId,
        item_index: index,
        status: outcome.status,
        output: encodeSensitiveField(TABLES.workflow_iterator_items, 'output', outcome.output ?? {}),
        error: encodeSensitiveField(TABLES.workflow_iterator_items, 'error', outcome.error ?? null),
        duration_ms: outcome.durationMs ?? null,
      }, { onConflict: 'run_id,item_index' })
    if (error) throw error
  }

  async function pauseExecutionForIteratorWait(input: { executionId: string; nodeExecutionId: string; nodeId: string; orgId: string; workerLeaseId: string | null; resumeAt: string }): Promise<void> {
    const { data, error } = await supabaseAdmin.rpc('pause_execution_for_iterator_wait', {
      p_execution_id: input.executionId,
      p_node_execution_id: input.nodeExecutionId,
      p_node_id: input.nodeId,
      p_org_id: input.orgId,
      p_worker_id: input.workerLeaseId,
      p_resume_at: input.resumeAt,
    })
    if (error) throw error
    if (!data || typeof data !== 'object' || !('wait' in data)) {
      const reason = data && typeof data === 'object' && 'error' in data ? String(data.error) : 'unknown_error'
      throw new Error(`Could not pause the durable loop for its next slice: ${reason}`)
    }
  }

  return { findRun, createRun, setStatus, bumpProgress, listSettledItems, recordItemOutcome, pauseExecutionForIteratorWait }
}

/** A stable, key-sorted JSON encoding, so the same list always hashes the same. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
  }
  if (value === undefined) return 'null'
  return JSON.stringify(value)
}

function hashItems(items: unknown[]): string {
  return crypto.createHash('sha256').update(stableStringify(items)).digest('hex')
}

export type DurableForEachResult = StepResult | { paused: true }

export interface DurableForEachParams {
  executionId: string
  nodeId: string
  /** The current attempt's node execution row (the pause RPC moves it to 'waiting'). */
  nodeExecutionId: string
  workflowId: string
  projectId: string
  orgId: string
  node: StepNode
  setting: ForEachSetting
  /** The list, already resolved and length-validated by the engine. */
  items: unknown[]
  context: Record<string, unknown>
  runOne: (node: StepNode, context: Record<string, unknown>) => Promise<StepResult>
  signal?: AbortSignal
  /** Epoch ms: when this attempt's time budget ends. The loop pauses before it. */
  deadlineAt: number
  /** The worker lease fencing this attempt, passed through to the pause RPC. */
  workerLeaseId?: string | null
  store: IteratorRunStore
}

/**
 * The item rows that survive a pause or crash, restored from the store:
 * which indices are settled, the bounded output window, and the settled counts.
 */
interface RestoredProgress {
  settled: Map<number, IteratorItemRow>
  firstUnsettled: number
  settledOutputs: Record<string, unknown>[]
  settledCount: number
  skippedCount: number
}

function restoreProgress(rows: IteratorItemRow[], total: number): RestoredProgress {
  const settled = new Map<number, IteratorItemRow>()
  for (const row of rows) settled.set(row.item_index, row)
  let firstUnsettled = 0
  while (firstUnsettled < total && settled.has(firstUnsettled)) firstUnsettled++
  const settledOutputs: Record<string, unknown>[] = []
  let settledCount = 0
  let skippedCount = 0
  for (let index = 0; index < total; index++) {
    const row = settled.get(index)
    if (!row) continue
    if (row.status === 'skipped') { skippedCount++; continue }
    settledCount++
    if (settledOutputs.length < FOR_EACH_DURABLE_SAMPLE_SIZE && row.output && typeof row.output === 'object') {
      settledOutputs.push(row.output as Record<string, unknown>)
    }
  }
  return { settled, firstUnsettled, settledOutputs, settledCount, skippedCount }
}

/**
 * The durable loop's result, shaped like the in-memory loop's (`results`,
 * `count`, `total`, plus the skip/stop fields when conditions are used) with
 * the durable contract on top: `results` is a bounded window of the item
 * outputs, `resultsTruncated` says so, and `runId`/`batchSize` point at the
 * checkpointed run whose item rows hold every output.
 */
function summarizeDurable(
  run: IteratorRunRecord,
  outputs: Record<string, unknown>[],
  total: number,
  completedCount: number,
  skippedCount: number,
  stoppedAt: number | null,
  usesConditions: boolean,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    results: outputs,
    count: completedCount,
    total,
    resultsTruncated: completedCount > outputs.length,
    runId: run.id,
    batchSize: run.batch_size,
  }
  if (usesConditions) base.skipped = skippedCount
  if (usesConditions && stoppedAt !== null) { base.stoppedEarly = true; base.stoppedAt = stoppedAt }
  return base
}

/**
 * Run a repeating step over a large list through a checkpointed iterator run.
 * The engine calls this instead of `runForEachStep` when the resolved list is
 * longer than FOR_EACH_DURABLE_THRESHOLD. A `{ paused: true }` return means the
 * execution was transactionally paused for its next slice and the engine must
 * return without completing the step's checkpoint — the sweep will resume it.
 */
export async function runDurableForEachStep(params: DurableForEachParams): Promise<DurableForEachResult> {
  const started = Date.now()
  const { executionId, nodeId, nodeExecutionId, workflowId, projectId, orgId, node, setting, items, context, runOne, signal, deadlineAt, workerLeaseId, store } = params
  const total = items.length
  const sourceHash = hashItems(items)
  const { skipWhen, stopWhen } = readForEachConditions(node.data)
  const usesConditions = skipWhen !== null || stopWhen !== null

  // Find or create the checkpointed run for this execution + node.
  const existing = await store.findRun(executionId, nodeId)
  let run: IteratorRunRecord
  let progress: RestoredProgress = { settled: new Map(), firstUnsettled: 0, settledOutputs: [], settledCount: 0, skippedCount: 0 }

  if (existing) {
    const unchanged = existing.items_total === total && existing.source_hash === sourceHash
    if (!unchanged) {
      // The list feeding an unfinished loop changed. The recorded run cannot be
      // mapped onto the new list, so it is aborted — never silently restarted,
      // because its settled items already acted in the world. The error keeps
      // its own code (and the unknown-outcome marker) instead of routing through
      // partialFailure, which would rename it FOR_EACH_PARTIAL.
      await store.setStatus(existing.id, 'aborted')
      return {
        output: {},
        error: {
          message: `The list feeding this loop changed while the run was paused (was ${existing.items_total} items, now ${total}). The first ${existing.completed_through + 1} item${existing.completed_through + 1 === 1 ? '' : 's'} already ran. Check what they did, then start the run again.`,
          code: 'FOR_EACH_SOURCE_CHANGED',
          retryable: false,
          outcome: 'unknown' as const,
        },
        durationMs: Date.now() - started,
      }
    }
    run = existing
    progress = restoreProgress(await store.listSettledItems(run.id), total)
    // A completed run is terminal, whatever the cursor says: a stop-early run
    // finishes with items after its stop point deliberately unsettled, and a
    // crash between marking the run complete and writing the step checkpoint
    // leaves the whole list settled. Either way the summary replays from the
    // item rows and nothing runs again — and the completed status is left
    // exactly as it stands, so a repeated re-entry replays the same summary.
    if (existing.status === 'completed') {
      return {
        output: summarizeDurable(run, progress.settledOutputs, total, progress.settledCount, progress.skippedCount, run.stopped_at, usesConditions),
        durationMs: Date.now() - started,
      }
    }
    // Failed and aborted runs resume: settled items stay settled, the failed
    // item (and everything after it) runs again.
    if (run.status !== 'running') await store.setStatus(run.id, 'running')
  } else {
    // `setting.batchSize` is clamped to 1..FOR_EACH_DURABLE_BATCH_MAX by readForEachSetting.
    run = await store.createRun({
      executionId, nodeId, workflowId, projectId, orgId,
      itemsTotal: total,
      batchSize: Math.min(Math.max(1, Math.trunc(setting.batchSize)), FOR_EACH_DURABLE_BATCH_MAX),
      sourceHash,
    })
  }

  const outputs = progress.settledOutputs.slice()
  let completedCount = progress.settledCount
  let skippedCount = progress.skippedCount
  let stoppedAt: number | null = null
  /** Writes are pipelined: the previous outcome row is in flight while the next item runs. */
  let pendingWrite: Promise<void> = Promise.resolve()
  let observedAvgItemMs = 0
  let observedItems = 0

  const flush = async () => { const pending = pendingWrite; pendingWrite = Promise.resolve(); await pending }
  const recordOutcome = (index: number, outcome: { status: IteratorItemStatus; output?: Record<string, unknown>; error?: Record<string, unknown>; durationMs?: number }) => {
    pendingWrite = pendingWrite.then(() => store.recordItemOutcome(run.id, index, outcome))
  }

  for (let index = progress.firstUnsettled; index < total; index++) {
    // Pause before the attempt's time budget gets tight. A single item that
    // outlives the budget is not saved by pausing: it fails on its own timeout
    // like any step, which is honest and keeps semantics simple.
    const remaining = deadlineAt - Date.now()
    const required = Math.max(FOR_EACH_PAUSE_MARGIN_MS, observedAvgItemMs * 2)
    if (remaining < required) {
      await flush()
      await store.bumpProgress(run.id, index - 1)
      await store.pauseExecutionForIteratorWait({
        executionId, nodeExecutionId, nodeId, orgId, workerLeaseId: workerLeaseId ?? null,
        resumeAt: new Date(Date.now() + FOR_EACH_ITERATOR_RESUME_DELAY_MS).toISOString(),
      })
      return { paused: true }
    }

    if (signal?.aborted) {
      await flush()
      await store.setStatus(run.id, 'aborted')
      return { output: {}, error: partialFailure(index, total, { message: 'The run was stopped.', code: 'EXECUTION_CANCELLED' }), durationMs: Date.now() - started }
    }

    const ctx = itemContext(context, items[index], index, total)

    if (skipWhen) {
      const verdict = evaluateForEachCondition(skipWhen, ctx)
      if (!verdict.ok) {
        await flush()
        await store.setStatus(run.id, 'failed')
        return { output: {}, error: partialFailure(index, total, { message: `The "skip this item when" condition failed: ${verdict.message}`, code: 'FOR_EACH_CONDITION_INVALID' }), durationMs: Date.now() - started }
      }
      if (verdict.value) {
        skippedCount++
        recordOutcome(index, { status: 'skipped' })
        continue
      }
    }

    const resolved = { ...node, data: resolveWorkflowTemplates(withoutForEach(node.data), ctx) }
    const itemStart = Date.now()
    const result = await runOne(resolved, ctx)
    const itemMs = Date.now() - itemStart
    observedItems++
    observedAvgItemMs += (itemMs - observedAvgItemMs) / Math.min(observedItems, 20)

    if (result.error) {
      recordOutcome(index, { status: 'failed', error: result.error, durationMs: itemMs })
      await flush()
      await store.setStatus(run.id, 'failed')
      return { output: {}, error: partialFailure(index, total, result.error), durationMs: Date.now() - started }
    }

    completedCount++
    recordOutcome(index, { status: 'completed', output: result.output, durationMs: itemMs })
    if (outputs.length < FOR_EACH_DURABLE_SAMPLE_SIZE) outputs.push(result.output)

    if (stopWhen) {
      // `result` is what this item just produced, so a step can stop once it has found what it needs.
      const verdict = evaluateForEachCondition(stopWhen, { ...ctx, result: result.output })
      if (!verdict.ok) {
        await flush()
        await store.setStatus(run.id, 'failed', index)
        return { output: {}, error: partialFailure(index, total, { message: `The "stop after this item when" condition failed: ${verdict.message}`, code: 'FOR_EACH_CONDITION_INVALID' }), durationMs: Date.now() - started }
      }
      if (verdict.value) { stoppedAt = index; break }
    }

    // Wait for this item's checkpoint before its successor starts, and bump the
    // run's visible progress at each batch boundary.
    await pendingWrite
    if (index % run.batch_size === run.batch_size - 1 || index === total - 1) {
      await flush()
      await store.bumpProgress(run.id, index)
    }
  }

  await flush()
  await store.bumpProgress(run.id, total - 1)
  await store.setStatus(run.id, 'completed', stoppedAt)
  return {
    output: summarizeDurable(run, outputs, total, completedCount, skippedCount, stoppedAt, usesConditions),
    durationMs: Date.now() - started,
  }
}
