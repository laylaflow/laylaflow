/**
 * Disabled steps ("turn a step off without deleting it", as in Make and n8n).
 *
 * A disabled step is bypassed when a run starts: its incoming connections are joined straight to its
 * outgoing ones, so the flow continues around it and the step never runs, bills or calls anything.
 * Steps that downstream steps read from will find nothing from the disabled step.
 *
 * Some steps can never be disabled, because turning them off would change what the workflow is allowed
 * to do rather than just skip work: triggers (nothing would start it), approvals (a safety gate in front of
 * sends), and steps that branch, loop or merge (bypassing them has no sensible meaning).
 */
import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@/lib/types'

const NEVER_DISABLED = new Set([
  'trigger', 'manual_trigger', 'webhook_trigger', 'schedule_trigger', 'event_trigger',
  'human_approval',
  'condition', 'router', 'loop', 'iterator', 'aggregator', 'merge',
  'chat_model', 'memory', 'tool',
])

export function canDisableStep(type: string): boolean {
  return !NEVER_DISABLED.has(type)
}

export function isStepDisabled(node: Pick<WorkflowNode, 'type' | 'data'>): boolean {
  return canDisableStep(node.type) && (node.data as Record<string, unknown> | undefined)?.disabled === true
}

/** Remove disabled steps and reconnect around them. Returns the same object when nothing is disabled. */
export function bypassDisabledSteps<T extends Pick<WorkflowDefinition, 'nodes' | 'edges'>>(definition: T): T {
  if (!definition.nodes.some(isStepDisabled)) return definition
  let edges: WorkflowEdge[] = definition.edges.map(edge => ({ ...edge }))
  const disabledIds = definition.nodes.filter(isStepDisabled).map(node => node.id)
  for (const id of disabledIds) {
    const incoming = edges.filter(edge => edge.target === id)
    const outgoing = edges.filter(edge => edge.source === id)
    const joined: WorkflowEdge[] = []
    for (const from of incoming) {
      for (const to of outgoing) {
        if (from.source === to.target) continue
        joined.push({
          id: `${from.id}~${to.id}`,
          source: from.source,
          target: to.target,
          ...(from.sourceHandle !== undefined ? { sourceHandle: from.sourceHandle } : {}),
          ...(to.targetHandle !== undefined ? { targetHandle: to.targetHandle } : {}),
          ...(from.label !== undefined ? { label: from.label } : {}),
        })
      }
    }
    edges = [...edges.filter(edge => edge.source !== id && edge.target !== id), ...joined]
  }
  const seen = new Set<string>()
  edges = edges.filter(edge => {
    const key = `${edge.source}|${edge.sourceHandle ?? ''}|${edge.target}|${edge.targetHandle ?? ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const removed = new Set(disabledIds)
  return { ...definition, nodes: definition.nodes.filter(node => !removed.has(node.id)), edges }
}
