import type { Execution, ExecutionStatus, NodeExecution, NodeExecutionStatus } from '@/lib/types'

export type EdgeRunState = 'idle' | 'flowing' | 'done' | 'failed' | 'skipped'

const TERMINAL: ReadonlySet<ExecutionStatus> = new Set(['completed', 'failed', 'timeout', 'cancelled'])

export function isTerminalExecution(status: ExecutionStatus | undefined): boolean {
  return !!status && TERMINAL.has(status)
}

/** Latest record for a node: an in-flight one wins, otherwise the last recorded. */
export function latestNodeExecution(entries: readonly NodeExecution[] | undefined, nodeId: string): NodeExecution | undefined {
  if (!entries) return undefined
  const mine = entries.filter(entry => entry.nodeId === nodeId)
  if (mine.length === 0) return undefined
  return mine.find(entry => entry.status === 'running' || entry.status === 'waiting') ?? mine[mine.length - 1]
}

const IN_FLIGHT: ReadonlySet<NodeExecutionStatus> = new Set(['pending', 'running', 'waiting'])

/**
 * What a connection did during a run, from the recorded node executions.
 * `runActive` is true while the run has not reached a terminal status; a
 * target that never ran then simply has not been reached yet, but after the
 * run it means the branch was not taken.
 */
export function edgeRunState(
  entries: readonly NodeExecution[] | undefined,
  sourceId: string,
  targetId: string,
  runActive: boolean,
): EdgeRunState {
  if (!entries || entries.length === 0) return 'idle'
  const source = latestNodeExecution(entries, sourceId)
  const target = latestNodeExecution(entries, targetId)
  if (!source || IN_FLIGHT.has(source.status)) return 'idle'
  if (source.status === 'error' || source.status === 'timeout') return 'failed'
  if (source.status === 'skipped') return 'skipped'
  // Source succeeded, so its output travels along this connection.
  if (!target) return runActive ? 'flowing' : 'skipped'
  if (target.status === 'skipped') return 'skipped'
  if (IN_FLIGHT.has(target.status)) return 'flowing'
  return 'done'
}

export interface EdgePayload {
  sourceStatus: NodeExecutionStatus
  sourceDurationMs: number | null
  /** What the source node produced, which is what travels along the connection. */
  output: Record<string, unknown>
  targetStatus: NodeExecutionStatus | null
  error: string | null
}

export function edgePayload(entries: readonly NodeExecution[] | undefined, sourceId: string, targetId: string): EdgePayload | null {
  const source = latestNodeExecution(entries, sourceId)
  if (!source) return null
  const target = latestNodeExecution(entries, targetId)
  return {
    sourceStatus: source.status,
    sourceDurationMs: source.durationMs,
    output: source.output,
    targetStatus: target?.status ?? null,
    error: source.error?.message ?? null,
  }
}

/** Pretty JSON capped so a huge payload never freezes the canvas. */
export function previewJson(value: unknown, maxChars = 4000): { text: string; truncated: boolean } {
  let text: string
  try { text = JSON.stringify(value, null, 2) ?? 'null' } catch { text = '[unserializable]' }
  if (text.length <= maxChars) return { text, truncated: false }
  return { text: text.slice(0, maxChars), truncated: true }
}

export function pickActiveRun(executions: readonly Execution[], id: string | null): Execution | undefined {
  return id ? executions.find(execution => execution.id === id) : undefined
}
