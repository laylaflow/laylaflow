import type { NodeExecution } from '@/lib/types'

export interface NodeRunSummary {
  tone: 'ok' | 'waiting' | 'failed' | 'skipped' | 'running'
  headline: string
  durationMs: number | null
  tokens: number | null
  retries: number
  detail: string
}

const HEADLINE: Record<string, { tone: NodeRunSummary['tone']; text: string }> = {
  success: { tone: 'ok', text: 'Worked' },
  waiting: { tone: 'waiting', text: 'Waiting for a person' },
  error: { tone: 'failed', text: 'Failed' },
  timeout: { tone: 'failed', text: 'Took too long' },
  skipped: { tone: 'skipped', text: 'Skipped' },
  running: { tone: 'running', text: 'Running' },
  pending: { tone: 'running', text: 'Queued' },
}

const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null)

/** Tokens the provider reported for this step, or null when it did not report any (nothing is estimated). */
export function tokensFromOutput(output: Record<string, unknown> | null | undefined): number | null {
  const usage = output && typeof output.usage === 'object' && output.usage ? output.usage as Record<string, unknown> : null
  if (!usage) return count(output?.usage)
  const total = count(usage.totalTokens) ?? count(usage.total_tokens)
  if (total !== null && total > 0) return total
  const input = count(usage.promptTokens) ?? count(usage.input_tokens) ?? count(usage.inputTokens)
  const out = count(usage.completionTokens) ?? count(usage.output_tokens) ?? count(usage.outputTokens)
  if (input === null && out === null) return null
  const sum = (input ?? 0) + (out ?? 0)
  return sum > 0 ? sum : null
}

/** The latest record for one step across a run's per-step records. */
export function latestStepRecord(records: NodeExecution[] | undefined, nodeId: string): NodeExecution | undefined {
  if (!records) return undefined
  let found: NodeExecution | undefined
  for (const record of records) {
    if (record.nodeId !== nodeId) continue
    if (!found || (record.startedAt ?? '') >= (found.startedAt ?? '')) found = record
  }
  return found
}

export function summarizeStepRun(record: NodeExecution): NodeRunSummary {
  const base = HEADLINE[record.status] ?? { tone: 'skipped' as const, text: record.status }
  const message = record.error?.message
  return {
    tone: base.tone,
    headline: base.text,
    durationMs: record.durationMs ?? null,
    tokens: tokensFromOutput(record.output),
    retries: record.retryCount > 0 ? record.retryCount : 0,
    detail: typeof message === 'string' ? message.slice(0, 240) : '',
  }
}
