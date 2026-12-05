/**
 * Decisions the canvas makes before running or activating a workflow.
 *
 * The server is the source of truth: production triggers (webhooks,
 * schedules, event triggers, forms, chat, sub-workflows, API tokens, MCP)
 * run the published snapshot and require an active workflow; a manual Run is
 * a test run that executes the draft and additionally requires the draft to
 * be valid. Validity is recomputed when a definition is saved; the published
 * snapshot was validated at the moment it was promoted. These helpers keep
 * the UI's checks aligned with that.
 */

export interface WorkflowGateState {
  isActive: boolean
  isValid: boolean
}

export type RunBlocker = 'invalid'

/**
 * Why the editor's Run button cannot start a run right now, or null when it
 * can. Run is a manual test run against the draft, so an inactive workflow
 * is allowed (see `executionGate`); only an invalid draft is blocked.
 */
export function runBlocker(workflow: WorkflowGateState | undefined): RunBlocker | null {
  if (!workflow) return null
  if (!workflow.isValid) return 'invalid'
  return null
}

export interface ExecutionGateInput {
  /** The caller enforces the active gate (every trigger except test runs). */
  requireActive: boolean
  /** Permit an inactive workflow — an interactive manual run, which executes the draft. */
  allowInactive?: boolean
  isActive: boolean
  /**
   * The draft's validation state. Only gates runs that execute the draft
   * (manual test runs); production runs serve the published snapshot, which
   * was validated at publish time, so a later draft edit cannot invalidate
   * them.
   */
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
 * Webhooks, schedules, sub-workflows, API tokens and MCP runs serve the
 * published snapshot and require an active workflow — a draft edit that
 * fails validation can never silence them. An interactive manual run
 * (allowInactive) executes the draft, so an inactive but valid workflow may
 * run while an invalid draft never does. When a workflow is both inactive
 * and invalid and inactivity is not permitted, it is reported as inactive
 * (established behaviour, relied on by the MCP run tool's message matching).
 */
export function executionGate(input: ExecutionGateInput): ExecutionGateFailure | null {
  if (!input.requireActive) return null
  const inactiveBlocks = !input.isActive && !input.allowInactive
  if (inactiveBlocks) return { status: 409, message: 'Workflow is inactive and cannot be executed' }
  if (input.allowInactive && !input.isValid) return { status: 400, message: 'Workflow is invalid and cannot be executed' }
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
