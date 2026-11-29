/**
 * "Run once per item": any allowed step can be told to repeat for every entry of a list.
 *
 * Settings live on the step's data:
 *   forEach     a reference to a list, e.g. `{{ read.records }}`
 *   forEachMax  most items to process (default 50, at most 200)
 *
 * Inside the step, `{{ item.field }}` is the current entry, `{{ index }}` its position
 * (starting at 0) and `{{ total }}` the list length. The step's result is one entry:
 *   { results: [one output per item], count, total }
 *
 * The run stays one step in the engine, so saved progress, approvals and resume keep
 * working as they do for any other step. Pure functions, no I/O.
 */

import { resolveWorkflowTemplates } from './workflow-template'

export const FOR_EACH_DEFAULT_MAX = 50
export const FOR_EACH_HARD_MAX = 200
/** AI steps spend tokens on every item, so their list is capped lower. */
export const FOR_EACH_AI_DEFAULT_MAX = 20
export const FOR_EACH_AI_HARD_MAX = 50
export const FOR_EACH_AI_TYPES: ReadonlySet<string> = new Set(['openai_completion', 'ai_agent', 'rag_query', 'format_social'])

/** A sub-workflow item is a whole durable run of its own, so its list is capped like AI steps. */
export const FOR_EACH_SUBFLOW_TYPES: ReadonlySet<string> = new Set(['sub_workflow'])

export function forEachLimits(nodeType?: string): { defaultMax: number; hardMax: number } {
  return nodeType && (FOR_EACH_AI_TYPES.has(nodeType) || FOR_EACH_SUBFLOW_TYPES.has(nodeType))
    ? { defaultMax: FOR_EACH_AI_DEFAULT_MAX, hardMax: FOR_EACH_AI_HARD_MAX }
    : { defaultMax: FOR_EACH_DEFAULT_MAX, hardMax: FOR_EACH_HARD_MAX }
}

/**
 * Steps that may repeat. AI steps are included: each item reserves and settles its own
 * share of the organization's daily AI budget. Sub-workflows are included: each item starts its own
 * run, which is how a loop body of several steps is built. Left out on purpose: approvals (one pause
 * per item makes no sense), triggers and branching steps.
 */
export const FOR_EACH_ALLOWED_TYPES: ReadonlySet<string> = new Set([
  'spreadsheet', 'http_request', 'slack_message', 'whatsapp_message', 'gmail_send', 'set_variable', 'formula', 'code', 'javascript', 'custom_connector', 'integration_action',
  ...FOR_EACH_SUBFLOW_TYPES,
  ...FOR_EACH_AI_TYPES,
])

export interface ForEachSetting {
  /** The raw reference, e.g. `{{ read.records }}`. */
  source: string
  max: number
  /** The highest "Most items" this kind of step allows. */
  hardMax: number
}

/** The for-each setting of a step, or null when the step runs once as usual. */
export function readForEachSetting(data: Record<string, unknown> | undefined, nodeType?: string): ForEachSetting | null {
  const raw = data?.forEach
  if (typeof raw !== 'string' || !raw.trim()) return null
  const configured = Number(data?.forEachMax)
  const limits = forEachLimits(nodeType)
  const max = Number.isFinite(configured) && configured >= 1 ? Math.min(Math.trunc(configured), limits.hardMax) : limits.defaultMax
  return { source: raw.trim(), max, hardMax: limits.hardMax }
}

export type ForEachItems = { ok: true; items: unknown[] } | { ok: false; code: string; message: string }

/** Turn the already-resolved value of `forEach` into the list to process. */
export function pickForEachItems(resolved: unknown, setting: ForEachSetting): ForEachItems {
  if (!Array.isArray(resolved)) {
    return { ok: false, code: 'FOR_EACH_NOT_A_LIST', message: `"Run once per item" needs a list, but ${setting.source} did not give one. Point it at a step's list output, for example {{ read.records }}.` }
  }
  if (resolved.length > setting.max) {
    return { ok: false, code: 'FOR_EACH_TOO_MANY_ITEMS', message: `The list has ${resolved.length} items, more than the limit of ${setting.max} for this step. Nothing was done. Raise "Most items" (up to ${setting.hardMax}) or shorten the list.` }
  }
  return { ok: true, items: resolved }
}

/** The context a single item runs with. The base context is not modified. */
export function itemContext(base: Record<string, unknown>, item: unknown, index: number, total: number): Record<string, unknown> {
  return { ...base, item, index, total }
}

/** The step's data without the loop settings, so each item runs a normal step. */
export function withoutForEach(data: Record<string, unknown>): Record<string, unknown> {
  const { forEach: _forEach, forEachMax: _forEachMax, ...rest } = data
  void _forEach; void _forEachMax
  return rest
}

export function summarizeForEach(outputs: Record<string, unknown>[], total: number): Record<string, unknown> {
  return { results: outputs, count: outputs.length, total }
}

/**
 * Error for a step that stopped part-way. When earlier items already acted (a row was
 * added, a message was sent) the outcome is marked unknown, so a resume does not repeat them.
 */
export function partialFailure(index: number, total: number, cause: { message: string; code?: string }): { message: string; code: string; retryable: false; outcome?: 'unknown' } {
  const base = `Stopped at item ${index + 1} of ${total}: ${cause.message}`
  if (index === 0) return { message: base, code: cause.code || 'FOR_EACH_ITEM_FAILED', retryable: false }
  return {
    message: `${base} The first ${index} item${index === 1 ? '' : 's'} already ran. Check what they did before running this again.`,
    code: 'FOR_EACH_PARTIAL',
    retryable: false,
    outcome: 'unknown',
  }
}

type StepNode = { id: string; type: string; data: Record<string, unknown> }
export type StepResult = { output: Record<string, unknown>; error?: { message: string; code?: string; retryable?: boolean; outcome?: 'unknown' }; durationMs: number; retryCount?: number }

/**
 * Run a step once per item. `runOne` runs a normal single step for one item.
 * Items run one after another and stop at the first failure.
 */
export async function runForEachStep(
  node: StepNode,
  setting: ForEachSetting,
  context: Record<string, unknown>,
  runOne: (node: StepNode, context: Record<string, unknown>) => Promise<StepResult>,
  signal?: AbortSignal,
  /** Runs once after the list is read and before the first item. Return an error to stop with nothing done. */
  precheck?: (items: unknown[]) => Promise<NonNullable<StepResult['error']> | null>,
): Promise<StepResult> {
  const started = Date.now()
  const picked = pickForEachItems(resolveWorkflowTemplates(setting.source, context), setting)
  if (!picked.ok) return { output: {}, error: { message: picked.message, code: picked.code, retryable: false }, durationMs: Date.now() - started }
  const total = picked.items.length
  if (precheck) {
    const blocked = await precheck(picked.items)
    if (blocked) return { output: {}, error: blocked, durationMs: Date.now() - started }
  }
  const outputs: Record<string, unknown>[] = []
  let retries = 0
  for (let index = 0; index < total; index++) {
    if (signal?.aborted) return { output: {}, error: partialFailure(index, total, { message: 'The run was stopped.', code: 'EXECUTION_CANCELLED' }), durationMs: Date.now() - started }
    const ctx = itemContext(context, picked.items[index], index, total)
    const resolved = { ...node, data: resolveWorkflowTemplates(withoutForEach(node.data), ctx) }
    const result = await runOne(resolved, ctx)
    retries += result.retryCount || 0
    if (result.error) return { output: {}, error: partialFailure(index, total, result.error), durationMs: Date.now() - started, retryCount: retries }
    outputs.push(result.output)
  }
  return { output: summarizeForEach(outputs, total), durationMs: Date.now() - started, retryCount: retries }
}
