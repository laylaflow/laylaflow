/**
 * Test one node on its own, and pin its output.
 *
 * Only steps that cannot change anything outside LaylaFlow are testable here:
 * pure transforms, routing steps, and HTTP reads (GET/HEAD) with no saved
 * credential. Everything else (AI, messages, email, credentials, delays,
 * approvals, sub-workflows, MCP tools, custom connectors) needs the full run.
 *
 * A pinned output is stored on the node as `data.pinned`. It is only ever used
 * as stand-in upstream data when testing a later node; a real workflow run
 * always executes the node for real.
 *
 * Client-safe and pure, so the route and the panel share one set of rules.
 */

import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'
import { isReadOperationKey } from '@/lib/write-operations'

export const PIN_KEY = 'pinned'
/** Accept the `pinnedOutput` alias for the pinned sample (same value, either key). */
export const PIN_OUTPUT_KEY = 'pinnedOutput'
export const MAX_PIN_BYTES = 50_000
export const MAX_TEST_BYTES = 500_000

const PURE_TYPES = new Set(['set_variable', 'formula', 'code', 'mapper', 'condition', 'router', 'merge', 'iterator', 'aggregator'])

function bytes(value: unknown): number {
  try { return JSON.stringify(value)?.length ?? 0 } catch { return Number.POSITIVE_INFINITY }
}

/** Why a node cannot be tested alone, or null when it can. */
export function testBlockReason(node: { type: string; data?: Record<string, unknown> }): string | null {
  if (PURE_TYPES.has(node.type)) return null
  const data = node.data ?? {}
  if (node.type === 'http_request') {
    const method = String(data.method ?? data.httpMethod ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') return `${method} requests can change data, so they only run in a full workflow run.`
    if (data.credentialId || data.credential_id) return 'This request uses a saved credential, so it only runs in a full workflow run.'
    return null
  }
  if (node.type === 'integration_action') {
    const operation = String(data.operation ?? '')
    // An unselected app or operation is reported by the step itself ("Select an app for this step").
    if (!operation) return null
    if (!isReadOperationKey(operation)) {
      return 'This action can publish or change data in the app, so it only runs in a full workflow run. Put a Human Approval step before it.'
    }
    return null
  }
  return 'This step can reach outside services or wait, so it only runs in a full workflow run.'
}

export interface TestFailure { message: string; code?: string; retryable?: boolean }

/** Plain-language next step for a failed test, from the error code the runtime reported. */
export function testRetryGuidance(error: TestFailure | null | undefined): string | null {
  if (!error) return null
  const code = String(error.code ?? '')
  if (code === 'INTEGRATION_ACTION_CREDENTIAL_REQUIRED') return 'Choose a connection for this step, then test again.'
  if (code === 'INTEGRATION_ACTION_CONFIG') return 'Finish choosing the app, operation and connection, then test again.'
  if (/AUTH|CREDENTIAL|REAUTH|REFRESH|TOKEN|UNAUTHORI[SZ]ED|FORBIDDEN/i.test(code)) return 'The connection was refused. Reconnect the account in Credentials and check it has the permissions this step needs.'
  if (/RATE|THROTTL|429/i.test(code)) return 'The app is limiting requests. Wait a minute and test again.'
  if (/TIMEOUT|ABORT/i.test(code)) return 'The app took too long to answer. Test again; if it keeps happening, the app may be down.'
  if (/INVALID|REQUIRED|VALIDATION|BAD_REQUEST/i.test(code)) return 'Check the highlighted fields for a missing or wrong value, then test again.'
  if (error.retryable === true) return 'This looks temporary. Test again in a moment.'
  return 'Check the message above, fix the step, then test again.'
}

export function getPinned(node: Pick<WorkflowNode, 'data'> | undefined | null): Record<string, unknown> | null {
  const value = node?.data?.[PIN_KEY] ?? node?.data?.[PIN_OUTPUT_KEY]
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/** Settings of a node without its pinned sample, which is not a setting. */
export function withoutPinned(data: Record<string, unknown>): Record<string, unknown> {
  const { [PIN_KEY]: _pinned, [PIN_OUTPUT_KEY]: _pinnedOutput, ...rest } = data
  void _pinned
  void _pinnedOutput
  return rest
}

export type PinResult = { ok: true; data: Record<string, unknown> } | { ok: false; reason: string }

export function pinOutput(data: Record<string, unknown>, output: unknown): PinResult {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return { ok: false, reason: 'Only an object result can be pinned.' }
  if (bytes(output) > MAX_PIN_BYTES) return { ok: false, reason: 'That result is too large to pin (limit 50 KB).' }
  return { ok: true, data: { ...data, [PIN_KEY]: output } }
}

/**
 * Patch for updateNodeData, which merges: an undefined value drops the key when saved.
 * Clears both the canonical key and the `pinnedOutput` alias.
 */
export function unpinPatch(): Record<string, unknown> {
  return { [PIN_KEY]: undefined, [PIN_OUTPUT_KEY]: undefined }
}

/**
 * Stand-in outputs for every other node: a pinned output wins, otherwise the
 * output from the run being viewed. Nodes with neither are left out, so a
 * reference to them evaluates empty, exactly as it would in a real run that
 * has not reached them.
 */
export function collectTestOutputs(
  definition: WorkflowDefinition,
  nodeId: string,
  lastRun: Record<string, Record<string, unknown> | undefined> = {},
): Record<string, Record<string, unknown>> {
  const outputs: Record<string, Record<string, unknown>> = {}
  for (const node of definition.nodes) {
    if (node.id === nodeId) continue
    const stand = getPinned(node) ?? lastRun[node.id]
    if (stand && typeof stand === 'object' && bytes(stand) <= MAX_PIN_BYTES) outputs[node.id] = stand
  }
  return outputs
}

export interface NodeTestRequest {
  node: { id: string; type: string; data: Record<string, unknown> }
  outputs: Record<string, Record<string, unknown>>
  triggerData: Record<string, unknown>
}

/** Validate a request body. Returns a message when it is not acceptable. */
export function parseNodeTestRequest(body: unknown): { ok: true; value: NodeTestRequest } | { ok: false; reason: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, reason: 'Expected a JSON object' }
  const { node, outputs, triggerData } = body as Record<string, unknown>
  if (!node || typeof node !== 'object' || Array.isArray(node)) return { ok: false, reason: 'node is required' }
  const n = node as Record<string, unknown>
  if (typeof n.id !== 'string' || !n.id || n.id.length > 100 || typeof n.type !== 'string') return { ok: false, reason: 'node needs an id and a type' }
  const data = n.data === undefined ? {} : n.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'node.data must be an object' }
  const out = outputs === undefined ? {} : outputs
  if (!out || typeof out !== 'object' || Array.isArray(out)) return { ok: false, reason: 'outputs must be an object' }
  for (const value of Object.values(out)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'each output must be an object' }
  }
  const trigger = triggerData === undefined ? {} : triggerData
  if (!trigger || typeof trigger !== 'object' || Array.isArray(trigger)) return { ok: false, reason: 'triggerData must be an object' }
  if (bytes({ data, out, trigger }) > MAX_TEST_BYTES) return { ok: false, reason: 'Test input is larger than 500 KB' }
  return { ok: true, value: { node: { id: n.id, type: n.type, data: data as Record<string, unknown> }, outputs: out as NodeTestRequest['outputs'], triggerData: trigger as Record<string, unknown> } }
}
