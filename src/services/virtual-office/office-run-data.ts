// ===== Virtual Office: run data sealed at rest =====
//
// What a run carries (the trigger payload, every step's input and output, the queued job) can hold customer
// data such as the body of an inbound email. With DATA_ENCRYPTION_KEY set it is sealed (AES-256-GCM) before it is
// written, exactly like canvas executions. Without the key nothing changes. Plain rows written earlier still read.

import logger from '@/lib/logger'
import { decodeSensitiveField, encodeSensitiveField } from '@/services/data-encryption'

type Row = Record<string, unknown>

const RUNS = 'virtual_office_runs'
const STEPS = 'office_run_steps'

export const SEALED_UNREADABLE = 'This record is sealed and could not be opened with the current key.'

export function sealRunContext(context: Row): unknown { return encodeSensitiveField(RUNS, 'context', context) }
export function sealRunJob(job: Row): unknown { return encodeSensitiveField(RUNS, 'job', job) }
export function sealStepData(column: 'input' | 'output', value: Row): unknown { return encodeSensitiveField(STEPS, column, value) }

function asObject(value: unknown): Row | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : null
}

/** The run's working data, or {} when none. Throws when it is sealed and cannot be opened: a run must never resume on empty data. */
export function openRunContext(value: unknown): Row {
  return asObject(decodeSensitiveField(RUNS, 'context', value)) ?? {}
}

/** The queued job, or {} when none. Throws when it is sealed and cannot be opened. */
export function openRunJob(value: unknown): Row {
  return asObject(decodeSensitiveField(RUNS, 'job', value)) ?? {}
}

/** A step's input or output for display. A sealed value that cannot be opened becomes a plain notice, not a crash. */
export function openStepData(column: 'input' | 'output', value: unknown): unknown {
  try {
    return decodeSensitiveField(STEPS, column, value)
  } catch (error) {
    logger.error({ column, error: error instanceof Error ? error.message : String(error) }, 'Office run step data could not be opened')
    return { unavailable: SEALED_UNREADABLE }
  }
}

/** The agent a step ran for, kept in its own plain column so history can find it without opening the output. */
export function stepAgentId(output: unknown): string | null {
  const id = asObject(output)?.agentId
  return typeof id === 'string' && id ? id : null
}
