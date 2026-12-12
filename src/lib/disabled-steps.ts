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
  'trigger', 'manual_trigger', 'webhook_trigger', 'schedule_trigger', 'event_trigger', 'conversation_trigger', 'jarvis_trigger',
  'human_approval',
  'condition', 'router', 'loop', 'iterator', 'aggregator', 'merge',
  'chat_model', 'memory', 'tool',
])

export function canDisableStep(type: string): boolean {
  return !NEVER_DISABLED.has(type)
}

export function isStepDisabled(node: { type: string; data?: unknown }): boolean {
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

/** What a "disable / enable" action should do to a group of steps: turn them all off unless every one that can be is already off. */
export function nextDisabledState(nodes: Array<{ id: string; type: string; data?: unknown }>): { ids: string[]; disabled: boolean } | null {
  const eligible = nodes.filter(node => canDisableStep(node.type))
  if (!eligible.length) return null
  return { ids: eligible.map(node => node.id), disabled: !eligible.every(node => isStepDisabled(node)) }
}

/** Set or clear `disabled` on the named steps in one change, so a single Undo restores them all. Steps that can never be disabled are left alone. */
export function setStepsDisabled<T extends Pick<WorkflowDefinition, 'nodes'>>(definition: T, ids: string[], disabled: boolean): T {
  const wanted = new Set(ids)
  return {
    ...definition,
    nodes: definition.nodes.map(node => {
      if (!wanted.has(node.id) || !canDisableStep(node.type)) return node
      const data = { ...(node.data as Record<string, unknown> | undefined) }
      if (disabled) data.disabled = true
      else delete data.disabled
      return { ...node, data } as typeof node
    }),
  }
}
