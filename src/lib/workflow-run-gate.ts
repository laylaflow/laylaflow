/**
 * Decisions the canvas makes before running or activating a workflow.
 *
 * The server is the source of truth: `POST /workflows/:id/execute` only runs a
 * workflow that is both active and valid, and validity is recomputed only when
 * a definition is saved. These helpers keep the UI's checks aligned with that.
 */

export interface WorkflowGateState {
  isActive: boolean
  isValid: boolean
}

export type RunBlocker = 'invalid' | 'inactive'

/** Why a workflow cannot run right now, or null when it can. */
export function runBlocker(workflow: WorkflowGateState | undefined): RunBlocker | null {
  if (!workflow) return null
  if (!workflow.isValid) return 'invalid'
  if (!workflow.isActive) return 'inactive'
  return null
}

/**
 * Whether the current definition must be saved before running or activating.
 *
 * Unsaved edits always must. A workflow reported invalid and never re-checked
 * in this session is also saved once: templates are installed with
 * `is_valid = false`, and a save is the only thing that makes the server
 * validate the definition. `revalidated` stops repeated clicks from creating a
 * new version each time for a workflow that is genuinely invalid.
 */
export function needsSaveBeforeRun(input: {
  isDirty: boolean
  workflow: WorkflowGateState | undefined
  revalidated: boolean
}): boolean {
  if (input.isDirty) return true
  return input.workflow?.isValid === false && !input.revalidated
}
