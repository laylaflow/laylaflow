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

export type RunBlocker = 'invalid'

/**
 * Why the editor's Run button cannot start a run right now, or null when it
 * can. Run is a manual test run, so an inactive workflow is allowed (see
 * `executionGate`); only an invalid one is blocked.
 */
export function runBlocker(workflow: WorkflowGateState | undefined): RunBlocker | null {
  if (!workflow) return null
  if (!workflow.isValid) return 'invalid'
  return null
}

export interface ExecutionGateInput {
  /** The caller enforces the active/valid gate (every trigger except test runs). */
  requireActive: boolean
  /** Permit an inactive (but still valid) workflow, e.g. an interactive manual run. */
  allowInactive?: boolean
  isActive: boolean
  isValid: boolean
}

export interface ExecutionGateFailure {
  status: 400 | 409
  message: string
}

/**
 * Server-side gate for starting an execution. Returns why the run must be
 * refused, or null when it may proceed.
 *
 * Webhooks, schedules, sub-workflows, API tokens and MCP runs require an
 * active, valid workflow. An interactive manual run may additionally run an
 * inactive workflow so it can be tested before activation, but an invalid
 * workflow never runs. When a workflow is both inactive and invalid and
 * inactivity is not permitted, it is reported as inactive (established
 * behaviour, relied on by the MCP run tool's message matching).
 */
export function executionGate(input: ExecutionGateInput): ExecutionGateFailure | null {
  if (!input.requireActive) return null
  const inactiveBlocks = !input.isActive && !input.allowInactive
  if (input.isValid && !inactiveBlocks) return null
  if (input.isActive || input.allowInactive) {
    return { status: 400, message: 'Workflow is invalid and cannot be executed' }
  }
  return { status: 409, message: 'Workflow is inactive and cannot be executed' }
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
