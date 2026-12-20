/**
 * AI Agent Time-Travel Debugging — POST /api/v1/ai/workflows/replay-step
 * source-level contract (Track 4, increment 1).
 *
 * The route provides "step-by-step time-travel debugging" by
 * letting users click any past AI/LLM trace, tweak a narrow allowlist of
 * node parameters (system prompt / tool schema / model / temperature /
 * maxTokens / etc.) at that exact step, and replay from there as a NEW
 * execution — without re-running upstream steps and without modifying
 * the saved workflow.
 *
 * These are the repo's established source-level route contracts: the
 * route file follows the handler conventions, the service enforces the
 * security invariants (patchable-type allowlist, field allowlist, secret
 * stripping, schema+DAG validation, idempotency key binding), and the
 * OpenAPI inventory declares the new path with a 409 response.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('POST /api/v1/ai/workflows/replay-step — route handler contract', () => {
  const source = () => readSource('src/app/api/v1/ai/workflows/replay-step/route.ts')

  it('uses the shared handler wrapper and exports only POST', () => {
    expect(source()).toContain('const handlers = createHandlers({')
    expect(source()).toContain('export const { POST } = handlers')
  })

  it('gates members and above', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
  })

  it('bounds the request body to defend against oversized patches', () => {
    expect(source()).toContain('readBoundedRequestJson(req, MAX_BODY_BYTES)')
    expect(source()).toContain('MAX_BODY_BYTES = 256 * 1024')
  })

  it('requires executionId and fromNodeId', () => {
    expect(source()).toContain("typeof record.executionId === 'string'")
    expect(source()).toContain("typeof record.fromNodeId === 'string'")
    expect(source()).toContain("'executionId is required'")
    expect(source()).toContain("'fromNodeId is required'")
  })

  it('requires explicit confirmation that side effects may repeat', () => {
    expect(source()).toContain('record.confirmSideEffects !== true')
    expect(source()).toContain('may repeat external side effects')
  })

  it('caps the number of node overrides at the route boundary', () => {
    expect(source()).toContain('MAX_NODE_OVERRIDES = 25')
    expect(source()).toContain('rawOverrides.length > MAX_NODE_OVERRIDES')
  })

  it('rejects malformed nodeOverride entries before touching the service', () => {
    expect(source()).toContain('Each nodeOverride must be an object')
    expect(source()).toContain('Each nodeOverride must reference a valid nodeId')
    expect(source()).toContain('Duplicate nodeOverride for node')
    expect(source()).toContain('must include a data object')
  })

  it('authorizes the execution through verifyOrgAccess before any service call', () => {
    expect(source()).toContain("verifyOrgAccess(TABLES.executions, executionId, ctx.orgId)")
    expect(source()).toContain("notFound('Execution not found')")
    // The verifyOrgAccess CALL must appear before the service CALL — not
    // before the import statement (which is at the top of the file).
    // Match the actual invocation patterns, not the bare symbol names.
    const src = source()
    const authzCall = src.indexOf('verifyOrgAccess(TABLES.executions, executionId, ctx.orgId)')
    const serviceCall = src.indexOf('await replayExecutionFromStepWithOverrides(executionId')
    expect(authzCall).toBeGreaterThan(-1)
    expect(serviceCall).toBeGreaterThan(-1)
    expect(authzCall).toBeLessThan(serviceCall)
  })

  it('delegates to the new service function, never the strict replay path', () => {
    expect(source()).toContain('replayExecutionFromStepWithOverrides')
    expect(source()).not.toContain('replayExecutionFromStep(')
  })

  it('maps known service rejections to 409 / 400, never leaks internal details', () => {
    const src = source()
    expect(src).toContain("'REPLAY_SOURCE_NOT_TERMINAL'")
    expect(src).toContain("'REPLAY_SNAPSHOT_INVALID'")
    expect(src).toContain("'REPLAY_NODE_NOT_FOUND'")
    expect(src).toContain("'REPLAY_OUTCOME_UNKNOWN'")
    expect(src).toContain("'REPLAY_RECONCILED_SIDE_EFFECT'")
    expect(src).toContain("'REPLAY_CARRIED_STEPS_CHANGED'")
    expect(src).toContain('does not support debug-replay overrides')
    expect(src).toContain('Override references a node that is not part of this run')
    expect(src).toContain('Duplicate override for node')
    expect(src).toContain('exceeds the 200 KB limit')
    expect(src).toContain('failed schema validation')
    // Unknown errors fall through to a generic 500 with a fixed message
    expect(src).toContain('Failed to start the debug replay from the chosen step')
  })

  it('returns the new execution id and the applied-override summary, never the patched definition', () => {
    const src = source()
    expect(src).toContain('executionId: result.executionId')
    expect(src).toContain('fromNodeId: result.fromNodeId')
    expect(src).toContain('appliedOverrides: result.appliedOverrides')
    expect(src).toContain('debugReplay: true')
    // The patched definition may contain secret-bearing patches from the
    // caller; only the field-list summary is returned. The full patched
    // definition is persisted inside the new execution's snapshot for
    // inspection via the existing execution detail APIs.
    expect(src).not.toContain('patchedDefinition: result.patchedDefinition')
  })
})

describe('replayExecutionFromStepWithOverrides — service invariants', () => {
  const source = () => readSource('src/services/execution-engine.ts')

  it('exports the new function and the patchable-type allowlist', () => {
    const src = source()
    expect(src).toContain('export async function replayExecutionFromStepWithOverrides')
    expect(src).toContain('export const DEBUG_REPLAY_PATCHABLE_NODE_TYPES = new Set([')
    expect(src).toContain("'ai_agent'")
    expect(src).toContain("'openai_completion'")
    expect(src).toContain("'rag_query'")
    expect(src).toContain("'condition'")
    expect(src).toContain("'code'")
    expect(src).toContain("'set_variable'")
    expect(src).toContain("'formula'")
  })

  it('forbids patching external-system nodes (custom_connector, integration_action, http_request, sub_workflow, slack, gmail, whatsapp)', () => {
    const src = source()
    // Extract just the patchable-type set definition (between the start of
    // the set literal and the matching close paren). The rest of the file
    // legitimately references these node types elsewhere (e.g. the
    // generator's credential-bearing-node list), so the negative
    // assertion must be scoped to the set itself.
    const start = src.indexOf('DEBUG_REPLAY_PATCHABLE_NODE_TYPES = new Set([')
    expect(start).toBeGreaterThan(-1)
    const end = src.indexOf('])', start)
    expect(end).toBeGreaterThan(start)
    const setDefinition = src.slice(start, end)
    expect(setDefinition).toContain("'ai_agent'")
    expect(setDefinition).toContain("'openai_completion'")
    expect(setDefinition).toContain("'rag_query'")
    expect(setDefinition).toContain("'condition'")
    expect(setDefinition).toContain("'code'")
    expect(setDefinition).toContain("'set_variable'")
    expect(setDefinition).toContain("'formula'")
    // The patchable set excludes every external-system node type.
    expect(setDefinition).not.toContain("'custom_connector'")
    expect(setDefinition).not.toContain("'integration_action'")
    expect(setDefinition).not.toContain("'http_request'")
    expect(setDefinition).not.toContain("'sub_workflow'")
    expect(setDefinition).not.toContain("'slack_message'")
    expect(setDefinition).not.toContain("'gmail_send'")
    expect(setDefinition).not.toContain("'whatsapp_message'")
    expect(setDefinition).not.toContain("'human_approval'")
    // The service still rejects a non-allowlisted node at runtime.
    expect(src).toContain('does not support debug-replay overrides')
  })

  it('uses a field allowlist that excludes credentialId / connectorId / workflowId / operation', () => {
    const src = source()
    const start = src.indexOf('DEBUG_REPLAY_ALLOWED_DATA_KEYS = new Set([')
    expect(start).toBeGreaterThan(-1)
    const end = src.indexOf('])', start)
    expect(end).toBeGreaterThan(start)
    const keysDefinition = src.slice(start, end)
    expect(keysDefinition).toContain("'systemPrompt'")
    expect(keysDefinition).toContain("'userMessage'")
    expect(keysDefinition).toContain("'model'")
    expect(keysDefinition).toContain("'temperature'")
    expect(keysDefinition).toContain("'maxTokens'")
    expect(keysDefinition).toContain("'tools'")
    expect(keysDefinition).toContain("'toolChoice'")
    expect(keysDefinition).toContain("'maxIterations'")
    // The reference fields the saved workflow holds are NOT in the allowlist.
    expect(keysDefinition).not.toContain("'credentialId'")
    expect(keysDefinition).not.toContain("'connectorId'")
    expect(keysDefinition).not.toContain("'workflowId'")
    expect(keysDefinition).not.toContain("'operation'")
  })

  it('strips secret values that a user might paste into a prompt or code field', () => {
    const src = source()
    expect(src).toContain('DEBUG_REPLAY_SECRET_VALUE = /(?:sk-[A-Za-z0-9_-]{20,}')
    expect(src).toContain('gh[pousr]_[A-Za-z0-9]{20,}')
    expect(src).toContain('xox[baprs]-[A-Za-z0-9-]{15,}')
    expect(src).toContain('AIza[0-9A-Za-z_-]{30,}')
    expect(src).toContain('-----BEGIN [A-Z]+ PRIVATE KEY-----')
    expect(src).toContain('if (DEBUG_REPLAY_SECRET_VALUE.test(value)) return \'\'')
  })

  it('requires explicit confirmation at the service boundary, not just the route', () => {
    expect(source()).toContain("options?.confirmSideEffects !== true")
    expect(source()).toContain("'Explicit confirmation is required before replaying external side effects'")
  })

  it('accepts any terminal execution (completed/failed/timeout/cancelled) for time-travel debugging', () => {
    const src = source()
    // Unlike the strict replay-from-step (which only accepts failed/timeout),
    // the debug replay accepts completed runs so users can iterate on a
    // past successful AI step's prompt.
    expect(src).toContain("['completed', 'failed', 'timeout', 'cancelled'].includes(status)")
    expect(src).toContain("'Only terminal executions can be replayed from a step'")
  })

  it('validates the patched definition against the workflow schema and the DAG validator before any state is touched', () => {
    const src = source()
    expect(src).toContain('WorkflowDefinitionSchema.safeParse(currentDefinition)')
    expect(src).toContain('The patched workflow definition failed schema validation')
    expect(src).toContain('validateWorkflowDAG(patchedDefinition)')
    expect(src).toContain('The patched workflow failed structural validation')
  })

  it('clones the saved workflow before patching, never writes back to the workflows table from the new function', () => {
    const src = source()
    expect(src).toContain('structuredClone(workflow.definition as WorkflowDefinition)')
    // The new function body never persists the patched definition back to
    // the workflows table — it only passes the clone into startExecution.
    // Scope the assertion to the function body, and check that every
    // .from(TABLES.workflows) call in that body is a SELECT (not an UPDATE).
    const fnStart = src.indexOf('export async function replayExecutionFromStepWithOverrides')
    expect(fnStart).toBeGreaterThan(-1)
    const fnEnd = src.indexOf('\nexport async function cancelExecution', fnStart)
    expect(fnEnd).toBeGreaterThan(fnStart)
    const fnBody = src.slice(fnStart, fnEnd)
    // Walk every .from(TABLES.workflows) occurrence and check the next
    // chained method is `.select(`, not `.update(` or `.upsert(` or `.insert(`.
    let cursor = 0
    let workflowsFromCount = 0
    while (cursor < fnBody.length) {
      const idx = fnBody.indexOf('.from(TABLES.workflows)', cursor)
      if (idx < 0) break
      workflowsFromCount += 1
      // Look ahead up to 80 chars for the next method call on the builder.
      const window = fnBody.slice(idx, idx + 200)
      expect(window).toMatch(/\.from\(TABLES\.workflows\)\s*\n?\s*\.select\(/)
      cursor = idx + 1
    }
    expect(workflowsFromCount).toBeGreaterThan(0)
    // The function body contains no `.update(`, `.upsert(`, or `.insert(`
    // chained on a Supabase query builder. (The crypto-hash `.update(` is
    // on a different object type, not a DB write — guard against that
    // false positive by checking for the DB-write method names explicitly.)
    expect(fnBody).not.toMatch(/\.from\(TABLES\.[A-Za-z_]+\)\s*\n?\s*\.update\(/)
    expect(fnBody).not.toMatch(/\.from\(TABLES\.[A-Za-z_]+\)\s*\n?\s*\.upsert\(/)
    expect(fnBody).not.toMatch(/\.from\(TABLES\.[A-Za-z_]+\)\s*\n?\s*\.insert\(/)
  })

  it('binds the idempotency key to (executionId, fromNodeId, overrides digest)', () => {
    const src = source()
    expect(src).toContain('overridesDigest')
    expect(src).toContain('JSON.stringify([executionId, fromNodeId, overridesDigest])')
    expect(src).toContain('debug-replay-step:')
  })

  it('marks the new execution as a debug replay in the trigger data, so the UI can label it', () => {
    const src = source()
    expect(src).toContain('__laylaflow_debug_replay: true')
    expect(src).toContain('__laylaflow_debug_replay_overrides:')
    expect(src).toContain('__laylaflow_debug_replay_from: fromNodeId')
  })

  it('preserves the strict replay\'s safety checks: snapshot node presence, unknown-outcome, carried-steps-changed', () => {
    const src = source()
    // All three checks appear inside the new function body — assert
    // presence (not order) since the function body is long.
    const fnStart = src.indexOf('export async function replayExecutionFromStepWithOverrides')
    const fnEnd = src.indexOf('\nexport async function cancelExecution', fnStart)
    const fnBody = src.slice(fnStart, fnEnd)
    expect(fnBody).toContain('definitionHasNode(snapshot, fromNodeId)')
    expect(fnBody).toContain('findUnknownOutcomeStep(steps)')
    expect(fnBody).toContain('findReconciledSuccessInReplayRange(snapshot, fromNodeId, reconciledSuccessNodes)')
    expect(fnBody).toContain('would repeat an external action already confirmed successful')
    expect(fnBody).toContain('findChangedCarriedSteps(snapshot, currentDefinition, checkpointedCarried)')
    expect(fnBody).toContain('A step in this run may already have acted on an outside service and its outcome is unknown')
  })

  it('caps individual override payload and overrides-per-request at sane limits', () => {
    const src = source()
    expect(src).toContain('DEBUG_REPLAY_MAX_OVERRIDES = 25')
    expect(src).toContain('DEBUG_REPLAY_MAX_OVERRIDE_BYTES = 200_000')
    expect(src).toContain('overrides.length > DEBUG_REPLAY_MAX_OVERRIDES')
    expect(src).toContain('dataBytes > DEBUG_REPLAY_MAX_OVERRIDE_BYTES')
  })

  it('rejects overrides for nodeIds that are not part of the run snapshot', () => {
    const src = source()
    expect(src).toContain("if (!snapshotNodeById.has(override.nodeId))")
    expect(src).toContain('Override references a node that is not part of this run')
  })

  it('rejects duplicate overrides for the same nodeId', () => {
    const src = source()
    expect(src).toContain('if (overridesByNodeId.has(override.nodeId))')
    expect(src).toContain('Duplicate override for node:')
  })
})

describe('POST /api/v1/ai/workflows/replay-step — OpenAPI inventory', () => {
  it('declares the new route with the 409 conflict response', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/ai/workflows/replay-step']).toBeDefined()
    expect(spec.paths['/api/v1/ai/workflows/replay-step'].post).toBeDefined()
    expect(spec.paths['/api/v1/ai/workflows/replay-step'].post.responses['409']).toBeDefined()
    expect(spec.paths['/api/v1/ai/workflows/replay-step'].post.responses['400']).toBeDefined()
    expect(spec.paths['/api/v1/ai/workflows/replay-step'].post.responses['401']).toBeDefined()
    expect(spec.paths['/api/v1/ai/workflows/replay-step'].post.responses['403']).toBeDefined()
    expect(spec.paths['/api/v1/ai/workflows/replay-step'].post.responses['500']).toBeDefined()
  })

  it('the OpenAPI generator explicitly lists the new route as a conflict route', () => {
    const gen = readSource('scripts/generate-openapi.mjs')
    expect(gen).toContain("'/api/v1/ai/workflows/replay-step'")
  })
})
