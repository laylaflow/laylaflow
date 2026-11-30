/**
 * Controlled revision loops: a Human Approval node with two typed decision
 * ports (approved / rejected) routes the run forward on approval and, on
 * rejection, re-opens the loop target along the rejected edge — under a
 * per-node maxIterations cap (default 3). Covers the shared loop-edges
 * module, the DAG validator's loop rules, the engine wiring, and an
 * approved-vs-rejected routing walkthrough on a real graph shape.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { validateWorkflowDAG } from '@/services/dag-validator'
import {
  approvalBranchFromOutput,
  computeLoopReopen,
  DEFAULT_LOOP_MAX_ITERATIONS,
  isLoopSourceHandle,
  loopEdgeIsActive,
  loopReopenAllowed,
  MAX_LOOP_MAX_ITERATIONS,
  readApprovalFeedback,
  readApprovalIteration,
  readLoopIteration,
  readLoopMaxIterations,
  withLoopIteration,
} from '@/lib/loop-edges'
import type { WorkflowDefinition } from '@/lib/types'

const read = (path: string) => readFileSync(path, 'utf8')

function node(id: string, type: WorkflowDefinition['nodes'][0]['type'], data: Record<string, unknown> = {}): WorkflowDefinition['nodes'][0] {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, ...data } }
}

function edge(id: string, source: string, target: string, sourceHandle?: string): WorkflowDefinition['edges'][0] {
  return { id, source, target, ...(sourceHandle ? { sourceHandle } : {}) }
}

/** trigger → draft → approval(→ save on approved, → draft on rejected) */
function loopDefinition(maxIterations?: number): WorkflowDefinition {
  return {
    nodes: [
      node('t', 'webhook_trigger', { path: 'content' }),
      node('d', 'ai_agent', { userMessage: 'draft' }),
      node('a', 'human_approval', { message: 'ok', ...(maxIterations !== undefined ? { maxIterations } : {}) }),
      node('p', 'integration_action', { integration: 'linkedin', operation: 'post_share', credentialId: 'c1' }),
    ],
    edges: [
      edge('e1', 't', 'd'),
      edge('e2', 'd', 'a'),
      edge('e3', 'a', 'p', 'approved'),
      edge('loop', 'a', 'd', 'rejected'),
    ],
    variables: [],
  }
}

describe('loop-edge primitives', () => {
  test('only rejected and retry handles are loop ports', () => {
    expect(isLoopSourceHandle('rejected')).toBe(true)
    expect(isLoopSourceHandle('retry')).toBe(true)
    expect(isLoopSourceHandle('approved')).toBe(false)
    expect(isLoopSourceHandle('true')).toBe(false)
    expect(isLoopSourceHandle(undefined)).toBe(false)
    expect(isLoopSourceHandle(null)).toBe(false)
  })

  test('maxIterations defaults to 3 and clamps to 1–20', () => {
    expect(DEFAULT_LOOP_MAX_ITERATIONS).toBe(3)
    expect(readLoopMaxIterations({})).toBe(3)
    expect(readLoopMaxIterations(undefined)).toBe(3)
    expect(readLoopMaxIterations({ maxIterations: 5 })).toBe(5)
    expect(readLoopMaxIterations({ maxIterations: 0 })).toBe(1)
    expect(readLoopMaxIterations({ maxIterations: 99 })).toBe(MAX_LOOP_MAX_ITERATIONS)
    expect(readLoopMaxIterations({ maxIterations: '7' })).toBe(7)
  })

  test('the cap boundary is inclusive: the revision AT the cap may still re-open', () => {
    expect(loopReopenAllowed(0, 3)).toBe(true)
    expect(loopReopenAllowed(3, 3)).toBe(true)
    expect(loopReopenAllowed(4, 3)).toBe(false)
  })

  test('approval branch comes from status, falling back to the decision field', () => {
    expect(approvalBranchFromOutput({ status: 'rejected', response: { decision: 'rejected', feedback: 'shorter', iteration: 1 } })).toBe('rejected')
    expect(approvalBranchFromOutput({ status: 'approved', response: { decision: 'approved' } })).toBe('approved')
    expect(approvalBranchFromOutput({ response: { decision: 'rejected' } })).toBe('rejected')
    expect(approvalBranchFromOutput({ status: 'pending' })).toBe(null)
    expect(approvalBranchFromOutput(null)).toBe(null)
    expect(approvalBranchFromOutput(undefined)).toBe(null)
  })

  test('feedback and iteration are read from the response payload', () => {
    const output = { status: 'rejected', response: { decision: 'rejected', feedback: 'Make the intro shorter', iteration: 2 } }
    expect(readApprovalFeedback(output)).toBe('Make the intro shorter')
    expect(readApprovalIteration(output)).toBe(2)
    expect(readApprovalFeedback({})).toBe('')
    expect(readApprovalIteration({})).toBe(0)
  })

  test('loop edges activate only for their decision', () => {
    const rejected = { status: 'rejected', response: { decision: 'rejected' } }
    const approved = { status: 'approved', response: { decision: 'approved' } }
    expect(loopEdgeIsActive('rejected', 'human_approval', rejected)).toBe(true)
    expect(loopEdgeIsActive('rejected', 'human_approval', approved)).toBe(false)
    // A rejected port on anything other than a Human Approval never activates.
    expect(loopEdgeIsActive('rejected', 'ai_agent', rejected)).toBe(false)
    expect(loopEdgeIsActive('retry', 'ai_agent', { retryRequested: true })).toBe(true)
    expect(loopEdgeIsActive('retry', 'ai_agent', approved)).toBe(false)
  })

  test('the iteration counter lives in the reserved context key', () => {
    const next = withLoopIteration({ triggerData: {} }, 'a', 2)
    expect(readLoopIteration(next, 'a')).toBe(2)
    expect(readLoopIteration(next, 'b')).toBe(0)
    expect(readLoopIteration({ triggerData: {} }, 'a')).toBe(0)
    expect(readLoopIteration(null, 'a')).toBe(0)
    expect(next.triggerData).toEqual({})
  })
})

describe('computeLoopReopen', () => {
  test('re-opens the loop target and every downstream node that already ran', () => {
    const def = loopDefinition()
    // Everything resolved after the first pass (the approval decided rejected).
    const resolved = new Set(['t', 'd', 'a', 'p'])
    const plan = computeLoopReopen('d', def.nodes, def.edges, resolved)
    expect(plan).not.toBeNull()
    // d first (breadth order), then its downstream closure a and p; the
    // trigger is untouched.
    expect(plan!.reopen[0]).toBe('d')
    expect(new Set(plan!.reopen)).toEqual(new Set(['d', 'a', 'p']))
    // Every closed node still has its intra-closure predecessors counted as
    // remaining; the approval feeds p through the approved edge.
    expect(plan!.remainingPredecessors['d']).toBe(1) // t → d (t is settled, but wait: t is OUTSIDE the closure)
    expect(plan!.remainingPredecessors['a']).toBe(1) // d → a
    expect(plan!.remainingPredecessors['p']).toBe(1) // a → p (approved edge)
    // Settled upstream feeds count as live inputs.
    expect(plan!.activePredecessors['d']).toBe(1) // t → d
    expect(plan!.activePredecessors['a']).toBe(0)
  })

  test('the loop edge from the approval back to the draft is not a remaining predecessor', () => {
    const def = loopDefinition()
    const resolved = new Set(['t', 'd', 'a', 'p'])
    const plan = computeLoopReopen('d', def.nodes, def.edges, resolved)
    // d's incoming edges: t → d (settled outside) and a → d rejected loop
    // (a is inside the closure and will propagate again).
    expect(plan!.remainingPredecessors['d']).toBe(1)
    expect(plan!.activePredecessors['d']).toBe(1)
  })

  test('returns null when the target never resolved or does not exist', () => {
    const def = loopDefinition()
    expect(computeLoopReopen('d', def.nodes, def.edges, new Set(['t']))).toBeNull()
    expect(computeLoopReopen('ghost', def.nodes, def.edges, new Set(['t']))).toBeNull()
  })
})

describe('DAG validator — controlled loops', () => {
  test('accepts an approval with a rejected edge travelling backwards', () => {
    const result = validateWorkflowDAG(loopDefinition(3))
    expect(result.errors).toEqual([])
    expect(result.isValid).toBe(true)
  })

  test('still rejects plain cycles without a loop handle', () => {
    const def: WorkflowDefinition = {
      nodes: [
        node('t', 'webhook_trigger', { path: 'x' }),
        node('a', 'ai_agent', { userMessage: 'a' }),
        node('b', 'set_variable', { variableName: 'v' }),
      ],
      edges: [edge('e1', 't', 'a'), edge('e2', 'a', 'b'), edge('e3', 'b', 'a')],
      variables: [],
    }
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('Cycle detected'))).toBe(true)
  })

  test('rejects a rejected edge that does not originate from a Human Approval', () => {
    const def: WorkflowDefinition = {
      nodes: [
        node('t', 'webhook_trigger', { path: 'x' }),
        node('a', 'ai_agent', { userMessage: 'a' }),
        node('b', 'set_variable', { variableName: 'v' }),
      ],
      edges: [edge('e1', 't', 'a'), edge('e2', 'a', 'b'), edge('e3', 'a', 't', 'rejected')],
      variables: [],
    }
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('rejected'))).toBe(true)
  })

  test('rejects an out-of-range maxIterations on a looping approval', () => {
    const result = validateWorkflowDAG(loopDefinition(99))
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('Most revisions'))).toBe(true)
  })
})

describe('engine wiring — approval routing and loop re-open', () => {
  const engine = read('src/services/execution-engine.ts')

  test('loop edges are excluded from static scheduling', () => {
    expect(engine).toContain('const loopEdgesBySource = new Map<string, WorkflowDefinition[\'edges\']>()')
    expect(engine).toContain('isLoopSourceHandle(edge.sourceHandle) && nodeById.has(edge.source) && nodeById.has(edge.target)')
  })

  test('the replay maps a persisted approval decision onto its branch', () => {
    expect(engine).toContain('approvalBranchFromOutput(state.output)')
    expect(engine).toContain("node?.type === 'human_approval'")
  })

  test('a replayed rejection re-opens the loop target under the cap', () => {
    expect(engine).toContain('loopEdgeIsActive(loopEdge.sourceHandle, sourceNode.type, state.output)')
    expect(engine).toContain('if (!loopReopenAllowed(iteration, maxIterations)) continue')
    expect(engine).toContain('reopenClosure(loopEdge.target)')
  })

  test('an active forward edge reaching a resolved node re-opens its closure', () => {
    expect(engine).toContain('if (active) reopenClosure(nodeId)')
  })
})

describe('approved vs rejected routing with the cap — walkthrough', () => {
  test('approval continues forward; rejection re-opens the draft until the cap', () => {
    const def = loopDefinition(3)
    const settled = new Set(['t', 'd', 'a', 'p'])

    // APPROVED: the approved edge carries the run forward — nothing re-opens.
    const approvedOutput = { status: 'approved', response: { decision: 'approved', feedback: '', iteration: 0 } }
    expect(loopEdgeIsActive('rejected', 'human_approval', approvedOutput)).toBe(false)
    expect(computeLoopReopen('d', def.nodes, def.edges, settled)).not.toBeNull() // callable, but not triggered

    // REJECTED (revision 1 of 3): the loop activates and re-opens the draft.
    const rejected1 = { status: 'rejected', response: { decision: 'rejected', feedback: 'too long', iteration: 1 } }
    expect(loopEdgeIsActive('rejected', 'human_approval', rejected1)).toBe(true)
    const counters1 = withLoopIteration({ triggerData: {} }, 'a', 1)
    const maxIterations = readLoopMaxIterations(def.nodes.find(n => n.id === 'a')!.data)
    expect(loopReopenAllowed(readLoopIteration(counters1, 'a'), maxIterations)).toBe(true)
    const plan1 = computeLoopReopen('d', def.nodes, def.edges, settled)!
    expect(plan1.reopen[0]).toBe('d')

    // REJECTED (revision 3 of 3): still allowed — the third revision runs.
    const counters3 = withLoopIteration(counters1, 'a', 3)
    expect(loopReopenAllowed(readLoopIteration(counters3, 'a'), maxIterations)).toBe(true)

    // REJECTED (revision 4): the RPC cancels before resume; the engine guard
    // would also refuse to re-open, so the run settles with the rejection.
    const counters4 = withLoopIteration(counters3, 'a', 4)
    expect(loopReopenAllowed(readLoopIteration(counters4, 'a'), maxIterations)).toBe(false)
  })
})
