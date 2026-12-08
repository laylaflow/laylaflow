import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSensitive, sanitizeErrorMessage } from '@/lib/redaction'
import { decodeSensitiveField } from '@/services/data-encryption'

/**
 * What an assistant (or a person debugging) needs from a run: each step in order, what it received,
 * what it produced and why it failed. Values are redacted and shortened so one step cannot flood a reply.
 */

export const STEP_VALUE_MAX_CHARS = 4_000
export const STEPS_MAX = 200

export interface StepValue { value: unknown; truncated: boolean }

/** Keep a value as it is when small; otherwise a text preview with the original size. */
export function shapeStepValue(value: unknown, maxChars: number = STEP_VALUE_MAX_CHARS): StepValue {
  let text: string
  try { text = JSON.stringify(value) ?? '' } catch { return { value: '[could not be shown]', truncated: true } }
  if (text.length <= maxChars) return { value, truncated: false }
  return { value: { preview: text.slice(0, maxChars), originalLength: text.length }, truncated: true }
}

export interface ExecutionStepView {
  nodeId: string; nodeType: string; status: string
  startedAt: string | null; finishedAt: string | null; durationMs: number | null; retryCount: number
  input?: unknown; output?: unknown
  error?: { message: string; code?: string } | null
  truncated?: boolean
}

export interface StepRow {
  node_id: unknown; node_type: unknown; status: unknown; started_at?: unknown; finished_at?: unknown
  duration_ms?: unknown; retry_count?: unknown; input?: unknown; output?: unknown; error?: unknown
}

function errorView(raw: unknown): { message: string; code?: string } | null {
  if (!raw) return null
  const obj = typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : { message: String(raw) }
  const message = sanitizeErrorMessage(String(obj.message ?? obj.error ?? 'The step failed')).slice(0, 600)
  return { message, ...(typeof obj.code === 'string' ? { code: obj.code } : {}) }
}

/** Turn database rows into step views. Pure, so it can be tested without a database. */
export function shapeSteps(rows: StepRow[], includeData: boolean, decode: (field: 'input' | 'output' | 'error', value: unknown) => unknown = (_f, v) => v): ExecutionStepView[] {
  return rows.slice(0, STEPS_MAX).map(row => {
    const view: ExecutionStepView = {
      nodeId: String(row.node_id), nodeType: String(row.node_type), status: String(row.status),
      startedAt: row.started_at ? String(row.started_at) : null, finishedAt: row.finished_at ? String(row.finished_at) : null,
      durationMs: row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms),
      retryCount: typeof row.retry_count === 'number' ? row.retry_count : 0,
      error: errorView(decode('error', row.error)),
    }
    if (includeData) {
      const input = shapeStepValue(redactSensitive(decode('input', row.input)))
      const output = shapeStepValue(redactSensitive(decode('output', row.output)))
      view.input = input.value; view.output = output.value
      if (input.truncated || output.truncated) view.truncated = true
    }
    return view
  })
}

/** The first step that failed, for a one-line answer to "what went wrong". */
export function firstFailure(steps: ExecutionStepView[]): { nodeId: string; nodeType: string; message: string; code?: string } | null {
  const failed = steps.find(s => s.status === 'error' || s.status === 'timeout')
  if (!failed) return null
  return { nodeId: failed.nodeId, nodeType: failed.nodeType, message: failed.error?.message ?? `The step ${failed.status === 'timeout' ? 'timed out' : 'failed'}`, ...(failed.error?.code ? { code: failed.error.code } : {}) }
}

export async function loadExecutionSteps(executionId: string, includeData: boolean): Promise<ExecutionStepView[]> {
  const { data, error } = await supabaseAdmin.from(TABLES.node_executions)
    .select('node_id,node_type,status,started_at,finished_at,duration_ms,retry_count,input,output,error')
    .eq('execution_id', executionId).order('started_at', { ascending: true }).limit(STEPS_MAX)
  if (error) throw new Error('Failed to load the steps of this run')
  return shapeSteps((data ?? []) as StepRow[], includeData, (field, value) => decodeSensitiveField('node_executions', field, value))
}
