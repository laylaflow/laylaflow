/**
 * The runtime-wiring contract for built-in templates: what a real run does
 * with the graph, not just how it is drawn.
 *
 * The structural contract (edge ids, ports that exist, DAG validity) lives in
 * the template tests. This module adds what the eye cannot catch on the
 * canvas — the rules the execution engine actually applies to a run:
 *
 *  1. A Human Approval branches on the decision: on resume only the lines on
 *     the decided handle carry signal, so a handle-less line out of an
 *     approval can never fire. None may exist.
 *  2. A `rejected` / `retry` line is a revision loop: the engine runs
 *     zero-predecessor steps immediately, so a fresh step hanging off a
 *     decision port would fire at the very start of every run (before anything
 *     is declined) and its line would never carry signal. Decision lines must
 *     travel BACKWARD — to work the approval already reviewed.
 *  3. A merge card draws two named input ports; every line into a merge names
 *     the port it lands on.
 *  4. An error line only activates from a step that opted into "Continue on
 *     Error" and is of a type that can fail at all.
 *  5. Every step is reachable from the trigger with every decision port open:
 *     forward lines, any rendered decision branch, an error line from a step
 *     that can fail and opted in, and loop lines from steps that can
 *     legitimately emit them. A step no legitimate run can reach is dead work.
 *
 * Pure logic — no React, no database. The template tests and the dev runtime
 * check share this module so the library and the checks can never disagree.
 */
import { isLoopSourceHandle } from '@/lib/loop-edges'
import { supportsErrorPort } from '@/lib/error-edge'
import { readStepOnError } from '@/lib/continue-on-error'
import { isSubNodeType } from '@/lib/sub-nodes'
import type { WorkflowDefinition, WorkflowEdge } from '@/lib/types'

export function checkTemplateRuntimeWiring(definition: WorkflowDefinition): string[] {
  const findings: string[] = []
  const nodes = definition.nodes
  const edges = definition.edges
  const byId = new Map(nodes.map(node => [node.id, node]))
  const approvalIds = new Set(nodes.filter(node => node.type === 'human_approval').map(node => node.id))
  const mergeIds = new Set(nodes.filter(node => node.type === 'merge').map(node => node.id))

  // ── depth over the forward skeleton (loop lines excluded) ──
  const incoming: Map<string, string[]> = new Map()
  for (const edge of edges) {
    if (isLoopSourceHandle(edge.sourceHandle)) continue
    const list = incoming.get(edge.target) || []
    list.push(edge.source)
    incoming.set(edge.target, list)
  }
  const depth = new Map<string, number>()
  const resolveDepth = (id: string, seen: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!
    if (seen.has(id)) return 0
    seen.add(id)
    const parents = incoming.get(id) || []
    const value = parents.length ? Math.max(...parents.map(parent => resolveDepth(parent, seen))) + 1 : 0
    depth.set(id, value)
    return value
  }
  for (const node of nodes) resolveDepth(node.id, new Set())

  // ── 1–4: the lines themselves ──
  const outgoing = new Map<string, WorkflowEdge[]>()
  for (const edge of edges) {
    const list = outgoing.get(edge.source) || []
    list.push(edge)
    outgoing.set(edge.source, list)
  }
  for (const edge of edges) {
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    if (!source || !target) continue // structural checks cover dangling lines
    if (approvalIds.has(edge.source) && (edge.sourceHandle === undefined || edge.sourceHandle === null)) {
      findings.push(`${edge.id}: a handle-less line out of approval ${source.id} can never carry signal — the engine activates only the decided branch`)
    }
    if (edge.sourceHandle === 'rejected' && source.type !== 'human_approval') {
      findings.push(`${edge.id}: only a Human Approval decides rejected (${source.type} ${source.id})`)
    }
    if (edge.sourceHandle === 'error' && !(supportsErrorPort(source.type) && readStepOnError(source.data as Record<string, unknown>) === 'continue')) {
      findings.push(`${edge.id}: ${source.id} ships an error line but never opted into Continue on Error`)
    }
    if (mergeIds.has(edge.target) && edge.targetHandle !== 'target-1' && edge.targetHandle !== 'target-2') {
      findings.push(`${edge.id}: a line into merge ${target.id} must name target-1 or target-2`)
    }
    if (isLoopSourceHandle(edge.sourceHandle)) {
      const sourceDepth = depth.get(edge.source) ?? 0
      const targetDepth = depth.get(edge.target) ?? 0
      if (targetDepth > sourceDepth) {
        findings.push(`${edge.id}: a ${edge.sourceHandle} line to ${edge.target} travels forward — its target is a zero-predecessor step the engine runs at the start of every run, and the line itself never carries signal`)
      }
    }
  }

  // ── 5: reachability with every decision port open ──
  const outgoingOf = (nodeId: string): WorkflowEdge[] => outgoing.get(nodeId) || []
  const reachable = new Set<string>()
  const queue = nodes.filter(node => node.type.endsWith('_trigger')).map(node => node.id)
  if (!queue.length) queue.push(...nodes.filter(node => (depth.get(node.id) || 0) === 0).map(node => node.id))
  while (queue.length) {
    const id = queue.shift()!
    if (reachable.has(id)) continue
    reachable.add(id)
    const node = byId.get(id)
    if (!node) continue
    const optedIn = readStepOnError(node.data as Record<string, unknown>) === 'continue'
    for (const edge of outgoingOf(id)) {
      if (edge.sourceHandle === 'error' && !(supportsErrorPort(node.type) && optedIn)) continue
      if (isLoopSourceHandle(edge.sourceHandle) && !(node.type === 'human_approval' || optedIn)) continue
      queue.push(edge.target)
    }
  }
  for (const node of nodes) {
    // Plug-ins (Chat Model, Memory, Tool) never run as steps: a run folds them
    // into the step they plug into, so reachability does not apply to them.
    if (isSubNodeType(node.type)) continue
    if (reachable.has(node.id)) continue
    findings.push(`${node.id} (${node.type}) is unreachable from the trigger — no legitimate run can reach it`)
  }

  return findings
}
