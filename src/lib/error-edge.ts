/**
 * The node-level `error` output port.
 *
 * Steps that opt into "Continue on Error" may declare a second output:
 * when the step fails (and the failure is safe to continue from), the run
 * no longer stops — the failure travels down the connected `error` edge as
 * `{ failed: true, error: { message, code } }` and the step's normal output
 * edge stays inactive, so downstream steps can react to the failure instead
 * of the workflow dying.
 *
 * The safety rules stay in `continue-on-error.ts`: cancellation,
 * unknown-outcome and worker-crash failures never continue, and triggers
 * have no error port at all. Pure logic only — the engine, the canvas and
 * the tests share one decision.
 */

import { canContinueAfterError, readStepOnError } from './continue-on-error'
import type { WorkflowEdge } from './types'

/** The handle id of the optional error output port. */
export const ERROR_PORT_HANDLE = 'error'

/**
 * Step types that may show an error output port. Kept deliberately narrow
 * (AI, HTTP and integration-style steps — the ones whose providers fail in
 * ways a workflow can react to), matching the "Continue on Error" setting.
 */
export const ERROR_PORT_NODE_TYPES: ReadonlySet<string> = new Set([
  'ai_agent',
  'openai_completion',
  'rag_query',
  'http_request',
  'integration_action',
  'custom_connector',
  'gmail_send',
  'slack_message',
  'whatsapp_message',
  'mcp_tool',
  'file',
  'sub_workflow',
  'code',
  // Failure-prone app writes: a rejected row append, a refused PR comment, a
  // bounced support reply or a calendar invite that fails to send are exactly
  // the failures a workflow wants to react to instead of dying on.
  'spreadsheet',
  'github',
  'calendar_event',
  'zendesk_ticket',
  'freshdesk_ticket',
  'helpscout_conversation',
])

export function supportsErrorPort(nodeType: string): boolean {
  return ERROR_PORT_NODE_TYPES.has(nodeType)
}

/** Whether a step currently exposes its error port (setting on + type eligible). */
export function exposesErrorPort(
  nodeType: string,
  data: Record<string, unknown> | undefined,
): boolean {
  return supportsErrorPort(nodeType) && readStepOnError(data) === 'continue'
}

/** Whether any of a node's outgoing edges is connected to its error port. */
export function hasConnectedErrorPort(edges: readonly WorkflowEdge[], nodeId: string): boolean {
  return edges.some(edge => edge.source === nodeId && edge.sourceHandle === ERROR_PORT_HANDLE)
}

export type ErrorRoute = 'error-port' | 'continue-output' | 'fail'

/**
 * What the engine should do with a failed step. `fail` also covers every
 * failure the safety rules never let continue (cancellations, unknown
 * outcomes, triggers, steps without the opt-in).
 */
export function resolveErrorRoute(
  nodeType: string,
  data: Record<string, unknown> | undefined,
  error: { code?: string } | undefined,
  errorPortConnected: boolean,
): ErrorRoute {
  if (!error) return 'fail'
  if (!canContinueAfterError(nodeType, data, error)) return 'fail'
  return errorPortConnected ? 'error-port' : 'continue-output'
}
