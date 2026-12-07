import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from './types'

/**
 * Sub-nodes: small nodes that plug into the bottom of a step instead of sitting in its flow (for example a Chat
 * Model plugged into an AI step). A sub-node is never run as a step. Before a workflow runs or is validated, each
 * sub-node is folded into the step it is plugged into, so the engine keeps seeing ordinary steps and every existing
 * rule (model policy, budgets, credentials) applies to the folded values.
 *
 * Plugging in is an ordinary edge: source = the sub-node (handle `attach`), target = the step, targetHandle = the
 * step's port name (`model`). Nothing about stored workflows changes shape, and a step with no sub-node keeps using
 * the values typed into the step itself.
 */

export type SubNodeType = 'chat_model' | 'memory' | 'tool'
export const SUB_NODE_TYPES: readonly SubNodeType[] = ['chat_model', 'memory', 'tool']
export const SUB_NODE_SOURCE_HANDLE = 'attach'

export interface AttachmentPort {
  /** Target handle id on the step. */
  handle: string
  accepts: SubNodeType
  /** Most sub-nodes of this kind that may plug in. */
  max: number
  label: string
}

/** Which steps have ports, and what plugs into each. */
export const ATTACHMENT_PORTS: Record<string, AttachmentPort[]> = {
  ai_agent: [
    { handle: 'model', accepts: 'chat_model', max: 1, label: 'Chat Model' },
    { handle: 'memory', accepts: 'memory', max: 1, label: 'Memory' },
    ...Array.from({ length: TOOL_MAX_PER_STEP }, (_, index) => ({ handle: `tool-${index + 1}`, accepts: 'tool' as const, max: 1, label: `Tool ${index + 1}` })),
  ],
}

/** Values a Chat Model sub-node may set on its step. Anything else in the sub-node is ignored. */
const CHAT_MODEL_FIELDS = ['provider', 'model', 'modelTier', 'credentialId', 'temperature', 'maxTokens'] as const

/** Which notes a Memory sub-node may recall. Never private notes: a workflow run is not one person's chat. */
export type MemoryRecallScopes = 'org' | 'project' | 'both'
export interface MemoryRecallSettings { scopes: MemoryRecallScopes; limit: number }
export const MEMORY_RECALL_DEFAULT_LIMIT = 5
export const MEMORY_RECALL_MAX_LIMIT = 8
/** Extra prompt characters a recall can add (the notes plus the fixed note), counted in the AI budget estimate. */
export const MEMORY_RECALL_BUDGET_CHARS = 5_000

/** Turns whatever a Memory sub-node holds into safe recall settings. Unknown values fall back to the safe defaults. */
export function normalizeMemoryRecall(value: unknown): MemoryRecallSettings {
  const data = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>
  const scopes: MemoryRecallScopes = data.scopes === 'org' || data.scopes === 'project' ? data.scopes : 'both'
  const raw = Number(data.limit)
  const limit = Number.isFinite(raw) ? Math.max(1, Math.min(MEMORY_RECALL_MAX_LIMIT, Math.trunc(raw))) : MEMORY_RECALL_DEFAULT_LIMIT
  return { scopes, limit }
}

/**
 * Tool sub-nodes. A Tool is one of the project's saved credentials, lent to the AI step. The step may READ through it,
 * and, only if the Tool allows it and the organization's tool policy does, ask for a WRITE as an approval proposal that
 * a second person must approve. It never writes directly. The server (src/services/workflow-tools.ts) decides which
 * operations exist; this list only tells the canvas which integrations to offer.
 */
export interface ToolBinding { credentialId: string; proposals: boolean }
/** Integrations that have reviewed read operations for agents (keep in step with SAFE_AGENT_READ_OPERATIONS; a test checks it). */
export const TOOL_INTEGRATIONS: readonly string[] = ['airtable', 'stripe', 'google_sheets', 'gmail', 'notion', 'github', 'whatsapp']
export const TOOL_MAX_PER_STEP = 5
/** The app a Tool is meant for ("github"), kept on the Tool so a template can say what it needs before any connection exists. Never a secret. */
export function readToolIntegration(data: unknown): string {
  const value = data && typeof data === 'object' ? (data as Record<string, unknown>).integration : undefined
  return typeof value === 'string' && TOOL_INTEGRATIONS.includes(value) ? value : ''
}
export const TOOL_DEFAULT_ITERATIONS = 6
export const TOOL_MAX_ITERATIONS = 10
/** Prompt characters one lent tool adds (its name, description and parameters), counted in the AI budget estimate. */
export const TOOL_BUDGET_CHARS_EACH = 2_500

export function normalizeToolBinding(value: unknown): ToolBinding | null {
  const data = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>
  const credentialId = typeof data.credentialId === 'string' ? data.credentialId.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(credentialId)) return null
  return { credentialId, proposals: data.proposals === true }
}

/** The step's tool bindings, cleaned: valid, no repeats, at most five. Anything else about them is ignored. */
export function readToolBindings(value: unknown): ToolBinding[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: ToolBinding[] = []
  for (const item of value) {
    const binding = normalizeToolBinding(item)
    if (!binding || seen.has(binding.credentialId)) continue
    seen.add(binding.credentialId)
    out.push(binding)
    if (out.length >= TOOL_MAX_PER_STEP) break
  }
  return out
}

export const isSubNodeType = (type: string): type is SubNodeType => (SUB_NODE_TYPES as readonly string[]).includes(type)
const LEGACY_TOOL_PORT: AttachmentPort = { handle: 'tools', accepts: 'tool', max: TOOL_MAX_PER_STEP, label: 'Tools' }
export const portsFor = (nodeType: string): AttachmentPort[] => ATTACHMENT_PORTS[nodeType] ?? []
export const attachmentPortFor = (nodeType: string, handle: string | null | undefined): AttachmentPort | undefined => {
  if (!handle) return undefined
  if (nodeType === 'ai_agent' && handle === LEGACY_TOOL_PORT.handle) return LEGACY_TOOL_PORT
  return portsFor(nodeType).find(port => port.handle === handle)
}
export const isPortHandle = (handle: string | null | undefined): boolean => Boolean(handle) && (handle === LEGACY_TOOL_PORT.handle || Object.values(ATTACHMENT_PORTS).some(ports => ports.some(port => port.handle === handle)))

type Attachments = { valid: Array<{ edge: WorkflowEdge; sub: WorkflowNode; parent: WorkflowNode; port: AttachmentPort }>; issues: string[] }

/** Reads every connection that touches a sub-node and says which are proper attachments and which are mistakes. */
export function readAttachments(definition: Pick<WorkflowDefinition, 'nodes' | 'edges'>): Attachments {
  const byId = new Map(definition.nodes.map(node => [node.id, node]))
  const valid: Attachments['valid'] = []
  const issues: string[] = []
  const attachedTo = new Map<string, string[]>()
  const perPort = new Map<string, number>()
  const toolsPerAgent = new Map<string, number>()

  for (const edge of definition.edges) {
    const source = byId.get(edge.source), target = byId.get(edge.target)
    if (target && isSubNodeType(target.type)) { issues.push(`Connection '${edge.id}' ends at ${label(target)}; a ${typeName(target.type)} only plugs into a step and cannot receive connections.`); continue }
    const sourceIsSub = Boolean(source && isSubNodeType(source.type))
    const handleIsPort = isPortHandle(edge.targetHandle)
    if (!sourceIsSub) {
      if (handleIsPort) issues.push(`Connection '${edge.id}' goes into the ${edge.targetHandle} port of ${target ? label(target) : edge.target}; only a matching sub-node can plug in there.`)
      continue
    }
    if (!source || !target) { issues.push(`Connection '${edge.id}' references a step that no longer exists.`); continue }
    const port = attachmentPortFor(target.type, edge.targetHandle)
    if (!port) { issues.push(`${label(source)} is plugged into ${label(target)}, which has no '${edge.targetHandle ?? ''}' port.`); continue }
    if (port.accepts !== source.type) { issues.push(`${label(source)} cannot plug into the ${port.label} port of ${label(target)}.`); continue }
    const key = `${target.id}:${port.handle}`
    perPort.set(key, (perPort.get(key) ?? 0) + 1)
    if ((perPort.get(key) ?? 0) > port.max) { issues.push(`${label(target)} accepts at most ${port.max} ${port.label}${port.max === 1 ? '' : 's'}.`); continue }
    if (port.accepts === 'tool') {
      const total = (toolsPerAgent.get(target.id) ?? 0) + 1
      toolsPerAgent.set(target.id, total)
      if (total > TOOL_MAX_PER_STEP) { issues.push(`${label(target)} accepts at most ${TOOL_MAX_PER_STEP} Tools.`); continue }
    }
    attachedTo.set(source.id, [...(attachedTo.get(source.id) ?? []), target.id])
    valid.push({ edge, sub: source, parent: target, port })
  }
  for (const [subId, parents] of attachedTo) if (parents.length > 1) issues.push(`${label(byId.get(subId)!)} is plugged into ${parents.length} steps; each sub-node belongs to exactly one step.`)
  for (const node of definition.nodes) {
    if (isSubNodeType(node.type) && !attachedTo.has(node.id)) issues.push(`${label(node)} is not plugged into a step.`)
  }
  return { valid, issues }
}

function typeName(type: string) { return type === 'chat_model' ? 'Chat Model' : type === 'memory' ? 'Memory' : type === 'tool' ? 'Tool' : type }
function label(node: WorkflowNode) { return `${typeName(node.type)} '${String(node.data.label || node.id)}'` }

/** Why a proposed connection would be refused, or null. Used while the person drags a connection. */
export function validateAttachmentConnection(
  candidate: { source?: string | null; target?: string | null; sourceHandle?: string | null; targetHandle?: string | null },
  definition: Pick<WorkflowDefinition, 'nodes' | 'edges'>,
): string | null {
  const source = definition.nodes.find(node => node.id === candidate.source)
  const target = definition.nodes.find(node => node.id === candidate.target)
  if (!source || !target) return null
  if (isSubNodeType(target.type)) return `A ${typeName(target.type)} only plugs into a step; nothing connects into it.`
  const sourceIsSub = isSubNodeType(source.type)
  if (!sourceIsSub) return isPortHandle(candidate.targetHandle) ? 'Only a matching sub-node can plug into that port.' : null
  const port = attachmentPortFor(target.type, candidate.targetHandle)
  if (!port) return `${typeName(source.type)} plugs into a port at the bottom of a step.`
  if (port.accepts !== source.type) return `That port takes a ${typeName(port.accepts)}.`
  const already = definition.edges.filter(edge => edge.target === target.id && edge.targetHandle === port.handle && edge.source !== source.id).length
  if (already >= port.max) return `${label(target)} already has a ${port.label}. Remove it first or replace it.`
  if (port.accepts === 'tool') {
    const totalTools = definition.edges.filter(edge => edge.target === target.id && edge.source !== source.id && attachmentPortFor(target.type, edge.targetHandle)?.accepts === 'tool').length
    if (totalTools >= TOOL_MAX_PER_STEP) return `${label(target)} accepts at most ${TOOL_MAX_PER_STEP} Tools.`
  }
  const elsewhere = definition.edges.some(edge => edge.source === source.id && edge.target !== target.id)
  if (elsewhere) return `${label(source)} is already plugged into another step.`
  return null
}

/** The values a Chat Model sets, copied onto a step's own data. Blank or missing values leave the step's own. */
export function applyChatModelFields(stepData: Record<string, unknown>, subData: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!subData) return stepData
  const patch: Record<string, unknown> = {}
  for (const field of CHAT_MODEL_FIELDS) {
    const value = subData[field]
    if (value !== undefined && value !== null && value !== '') patch[field] = value
  }
  return { ...stepData, ...patch }
}

/** What a Memory sub-node sets on its step: recall settings under `memoryRecall`. */
export function applyMemoryFields(stepData: Record<string, unknown>, subData: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!subData) return stepData
  return { ...stepData, memoryRecall: normalizeMemoryRecall(subData) }
}

/** What a Tool sub-node adds to its step: one more entry in `toolBindings`. A Tool with no credential yet adds nothing. */
export function applyToolFields(stepData: Record<string, unknown>, subData: Record<string, unknown> | undefined): Record<string, unknown> {
  const binding = normalizeToolBinding(subData)
  if (!binding) return stepData
  return { ...stepData, toolBindings: readToolBindings([...(Array.isArray(stepData.toolBindings) ? stepData.toolBindings : []), binding]) }
}

/** Applies whatever sub-node plugged in to a step's own data. */
export function applySubNodeFields(stepData: Record<string, unknown>, sub: WorkflowNode): Record<string, unknown> {
  if (sub.type === 'chat_model') return applyChatModelFields(stepData, sub.data)
  if (sub.type === 'memory') return applyMemoryFields(stepData, sub.data)
  if (sub.type === 'tool') return applyToolFields(stepData, sub.data)
  return stepData
}

/** The given ids plus every sub-node plugged into one of them, so copying a step keeps its model with it. */
export function withAttachedSubNodes(definition: Pick<WorkflowDefinition, 'nodes' | 'edges'>, ids: Iterable<string>): string[] {
  const wanted = new Set(ids)
  for (const { sub, parent } of readAttachments(definition).valid) if (wanted.has(parent.id)) wanted.add(sub.id)
  return [...wanted]
}

/** Settings only a plugged-in sub-node may give a step. A step never keeps its own: they are removed before folding. */
const SUB_NODE_ONLY_FIELDS = ['memoryRecall', 'toolBindings'] as const
const hasSubNodeOnlyFields = (data: Record<string, unknown>) => SUB_NODE_ONLY_FIELDS.some(field => field in data)
function withoutRecall(data: Record<string, unknown>): Record<string, unknown> {
  if (!hasSubNodeOnlyFields(data)) return data
  const rest = { ...data }
  for (const field of SUB_NODE_ONLY_FIELDS) delete rest[field]
  return rest
}

/**
 * The definition the engine and the validators see: sub-nodes and their plug-in connections removed, and the values
 * each sub-node sets copied onto the step it is plugged into. Pure: returns a new definition and leaves the input alone.
 */
export function foldAttachments<T extends Pick<WorkflowDefinition, 'nodes' | 'edges'>>(definition: T): T {
  if (!definition.nodes.some(node => isSubNodeType(node.type))) {
    // No sub-nodes: only strip memory and tool settings someone wrote straight onto a step.
    if (!definition.nodes.some(node => hasSubNodeOnlyFields(node.data))) return definition
    return { ...definition, nodes: definition.nodes.map(node => (hasSubNodeOnlyFields(node.data) ? { ...node, data: withoutRecall(node.data) } : node)) }
  }
  const { valid } = readAttachments(definition)
  const plugged = new Map<string, WorkflowNode[]>()
  for (const item of valid) plugged.set(item.parent.id, [...(plugged.get(item.parent.id) ?? []), item.sub])
  const subIds = new Set(definition.nodes.filter(node => isSubNodeType(node.type)).map(node => node.id))
  return {
    ...definition,
    nodes: definition.nodes.filter(node => !subIds.has(node.id)).map(node => ({ ...node, data: (plugged.get(node.id) ?? []).reduce((data, sub) => applySubNodeFields(data, sub), withoutRecall(node.data)) })),
    edges: definition.edges.filter(edge => !subIds.has(edge.source) && !subIds.has(edge.target)),
  }
}
