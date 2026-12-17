import { NextResponse } from 'next/server'
import {
  createHandlers,
  badRequest,
  notFound,
  ok,
  serverError,
  verifyOrgAccess,
  requireOrgRole,
} from '@/lib/api-handler'
import {
  replayExecutionFromStepWithOverrides,
  DEBUG_REPLAY_PATCHABLE_NODE_TYPES,
  type DebugReplayNodeOverride,
} from '@/services/execution-engine'
import { TABLES } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * POST /api/v1/ai/workflows/replay-step
 *
 * Time-travel debugging for AI agent traces. Lets the user pick any past
 * AI/LLM step on a terminal execution, tweak a narrow allowlist of node
 * parameters (system prompt / tool schema / model / temperature /
 * maxTokens / etc.), and replay from that step as a NEW execution —
 * without re-running the upstream steps and without modifying the saved
 * workflow.
 *
 * Body:
 *   {
 *     executionId: string,
 *     fromNodeId: string,
 *     confirmSideEffects: true,
 *     nodeOverrides?: Array<{ nodeId: string, data: Record<string, unknown> }>
 *   }
 *
 * The explicit `confirmSideEffects: true` is required because replaying
 * from a step re-runs that step and everything after it, which can repeat
 * external side effects (AI tool calls, downstream HTTP writes, etc.).
 *
 * Patches are restricted by `DEBUG_REPLAY_PATCHABLE_NODE_TYPES` and a
 * per-field allowlist enforced inside the service. Secret values inside
 * a patch are stripped before the patched definition reaches the engine.
 * Reference fields the saved workflow holds (credentialId, connectorId,
 * workflowId, operation, …) cannot be patched and stay whatever the
 * saved workflow already has, so a debug replay can never be used to talk
 * to a different external system than the original run did.
 *
 * Idempotent per (executionId, fromNodeId, overrides digest). Re-issuing
 * the same request returns the run created first instead of starting
 * another one.
 */
const MAX_NODE_OVERRIDES = 25
const MAX_BODY_BYTES = 256 * 1024

const handlers = createHandlers({
  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial

    let record: Record<string, unknown>
    try { record = await readBoundedRequestJson(req, MAX_BODY_BYTES) }
    catch { return badRequest('Replay-step request must be a valid JSON object no larger than 256 KB') }

    const executionId = typeof record.executionId === 'string' ? record.executionId.trim() : ''
    const fromNodeId = typeof record.fromNodeId === 'string' ? record.fromNodeId.trim() : ''
    if (!executionId || executionId.length > 200) return badRequest('executionId is required')
    if (!fromNodeId || fromNodeId.length > 200) return badRequest('fromNodeId is required')
    if (record.confirmSideEffects !== true) {
      return badRequest('Explicit confirmation is required because replaying from a step re-runs that step and everything after it, which may repeat external side effects')
    }

    // Validate nodeOverrides shape at the route boundary, so the service
    // never receives a malformed patch. The service enforces the deeper
    // invariants (patchable types, field allowlist, secret stripping).
    const rawOverrides = Array.isArray(record.nodeOverrides) ? record.nodeOverrides : []
    if (rawOverrides.length > MAX_NODE_OVERRIDES) {
      return badRequest(`Too many node overrides (max ${MAX_NODE_OVERRIDES})`)
    }
    const nodeOverrides: DebugReplayNodeOverride[] = []
    const seenNodeIds = new Set<string>()
    for (const raw of rawOverrides) {
      if (!raw || typeof raw !== 'object') {
        return badRequest('Each nodeOverride must be an object')
      }
      const r = raw as Record<string, unknown>
      const nodeId = typeof r.nodeId === 'string' ? r.nodeId.trim() : ''
      if (!nodeId || nodeId.length > 200) {
        return badRequest('Each nodeOverride must reference a valid nodeId')
      }
      if (seenNodeIds.has(nodeId)) {
        return badRequest(`Duplicate nodeOverride for node: ${nodeId}`)
      }
      seenNodeIds.add(nodeId)
      const data = r.data
      if (data === null || data === undefined || typeof data !== 'object' || Array.isArray(data)) {
        return badRequest(`nodeOverride for ${nodeId} must include a data object`)
      }
      nodeOverrides.push({ nodeId, data: data as Record<string, unknown> })
    }

    // Authorize the execution BEFORE we touch the service: a cross-org
    // probe must fail closed at the tenant boundary, never at the engine.
    const execution = await verifyOrgAccess(TABLES.executions, executionId, ctx.orgId)
    if (!execution) return notFound('Execution not found')

    try {
      const result = await replayExecutionFromStepWithOverrides(executionId, ctx.userId, fromNodeId, {
        confirmSideEffects: true,
        nodeOverrides,
      })
      return ok({
        executionId: result.executionId,
        fromNodeId: result.fromNodeId,
        appliedOverrides: result.appliedOverrides,
        saved: false,
        executed: true,
        debugReplay: true,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      // The service surfaces user-actionable rejections as plain messages;
      // map the known set to 400/409 so the UI can show them. Anything
      // unknown is a 500 to avoid leaking internal details.
      if (message.includes('Only terminal executions')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_SOURCE_NOT_TERMINAL' }, { status: 409 })
      }
      if (message.includes('no valid workflow snapshot')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_SNAPSHOT_INVALID' }, { status: 409 })
      }
      if (message.includes('not part of this run')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_NODE_NOT_FOUND' }, { status: 409 })
      }
      if (message.includes('would repeat an external action already confirmed successful')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_RECONCILED_SIDE_EFFECT' }, { status: 409 })
      }
      if (message.includes('outcome is unknown')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_OUTCOME_UNKNOWN' }, { status: 409 })
      }
      if (message.includes('carried steps have since changed')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_CARRIED_STEPS_CHANGED' }, { status: 409 })
      }
      if (message.includes('no completed upstream steps')) {
        return badRequest(message)
      }
      if (message.includes('does not support debug-replay overrides')) {
        return badRequest(message)
      }
      if (message.includes('Override references a node that is not part of this run')) {
        return badRequest(message)
      }
      if (message.includes('Duplicate override for node')) {
        return badRequest(message)
      }
      if (message.includes('exceeds the 200 KB limit')) {
        return badRequest(message)
      }
      if (message.includes('failed schema validation') || message.includes('failed structural validation')) {
        return badRequest('The patched workflow definition is invalid; simplify the overrides and try again')
      }
      if (message.startsWith('Workflow validation failed')) {
        return badRequest(message)
      }
      const known = [
        'Execution not found',
        'The run has no valid workflow snapshot',
        'The chosen step is not part of this run',
        'The workflow no longer exists',
        'A step in this run may already have acted',
        'would repeat an external action already confirmed successful',
        'The chosen step has no completed upstream steps',
        'These carried steps have since changed',
        'Explicit confirmation',
        'A valid step id',
        'Each override must reference a valid nodeId',
        `Too many node overrides`,
        'Node ',
      ].some((fragment) => message.includes(fragment))
      if (known) return badRequest(message)
      return serverError('Failed to start the debug replay from the chosen step')
    }
  },
})

export const { POST } = handlers

// Re-export the patchable type set so contract tests can assert against it
// without depending on the service symbol (keeps the route's public API
// self-contained for the OpenAPI consumer).
export const _DEBUG_REPLAY_PATCHABLE_NODE_TYPES = DEBUG_REPLAY_PATCHABLE_NODE_TYPES
