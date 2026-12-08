// ===== Virtual Office — can an interrupted step be run again safely? (pure) =====
//
// A restart can stop a run in the middle of a step. A step that only thinks (a desk agent, a trigger,
// the approval pause, a data transform) can be run again with no harm. A step that reaches an outside
// system (a web request, sending a message, updating a record, an app action) may already have gone
// out, so it only runs again after a person confirms they checked the destination.

import type { OfficeWorkflowNode } from '@/lib/office-types'

const SAFE_ACTION_KINDS = new Set(['human_approval', 'transform_data'])

export function canRerunWithoutRisk(node: Pick<OfficeWorkflowNode, 'type' | 'config'>): boolean {
  if (node.type === 'agent' || node.type.startsWith('trigger_')) return true
  if (node.type === 'action') return SAFE_ACTION_KINDS.has(String((node.config as { actionKind?: string } | undefined)?.actionKind ?? ''))
  return false
}

export const RESUME_CONFIRM_CODE = 'CONFIRM_RESUME'

export const RESUME_CONFIRM_MESSAGE = 'The step that was interrupted reaches an outside app, so it may already have gone out. Check the destination first, then confirm to run it again.'

export const NOT_INTERRUPTED_MESSAGE = 'This run did not stop because of a restart, so it cannot be resumed. Start it again.'

/** Resume attempts the recovery sweep makes on its own for a safe step before leaving the run failed. */
export const AUTO_RESUME_MAX = 3

/** A run the recovery sweep ended because its worker stopped (the only kind that can be resumed). */
export function isInterruptedRunError(error: string | null | undefined): boolean {
  return String(error ?? '').startsWith('This run was interrupted because')
}
