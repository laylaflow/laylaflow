import { createHash } from 'node:crypto'
import { z } from 'zod'
import { redactSecrets } from '@/lib/redaction'
import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@/lib/types'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { parseBuildableDefinition } from '@/services/mcp-build-tools'
import { buildDraftReview, emptyDraftReviewData, type DraftReviewData } from '@/services/ai/draft-review'
import { computeWorkflowPrDiff } from '@/services/workflow-pr-diff'

/**
 * LayPilot canvas edits.
 *
 * LayPilot never writes a workflow. It proposes a short list of edit steps ("add this node", "connect these
 * two", "change this setting"). This module applies the steps to a COPY of the saved draft, checks the result
 * with the same validators the Save button and the MCP tools use, and describes what would change. The copy is
 * only ever handed to the canvas after the person confirms; the canvas applies it as one undoable change and the
 * person still presses Save, which validates again on the server.
 *
 * The steps are deterministic: the same steps on the same draft always give the same result. That is what lets the
 * server re-apply them when the person confirms and refuse if the draft moved in the meantime.
 */

export const EDIT_LIMITS = { maxOps: 20, maxOpsBytes: 8_000, maxStringChars: 4_000, maxIdChars: 60 } as const

const Id = z.string().regex(/^[A-Za-z0-9_-]+$/, 'ids use letters, digits, - and _').min(1).max(EDIT_LIMITS.maxIdChars)
const Handle = z.string().min(1).max(60)
const Position = z.object({ x: z.number().finite().min(-100_000).max(100_000), y: z.number().finite().min(-100_000).max(100_000) }).strict()
const Settings = z.record(z.string().min(1).max(80), z.unknown())

export const EditOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add_node'), id: Id, type: z.string().min(1).max(60), label: z.string().max(120).optional(), data: Settings.optional(), position: Position.optional() }).strict(),
  z.object({ op: z.literal('update_node'), nodeId: Id, label: z.string().max(120).optional(), set: Settings.optional(), unset: z.array(z.string().min(1).max(80)).max(20).optional() }).strict(),
  z.object({ op: z.literal('remove_node'), nodeId: Id }).strict(),
  z.object({ op: z.literal('connect'), source: Id, target: Id, sourceHandle: Handle.optional(), targetHandle: Handle.optional() }).strict(),
  z.object({ op: z.literal('disconnect'), source: Id, target: Id, sourceHandle: Handle.optional() }).strict(),
])

export type EditOp = z.infer<typeof EditOpSchema>

export const EditOpsSchema = z.array(EditOpSchema).min(1).max(EDIT_LIMITS.maxOps)

export class EditError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EditError'
  }
}

/** Settings that hold secrets. The assistant never sets these: connections are made on the Connections page. */
const SECRET_KEY = /(secret|password|passwd|api[-_]?key|authorization|bearer|private[-_]?key|access[-_]?token|refresh[-_]?token)/i
const BLOCKED_KEY = /^(__proto__|constructor|prototype)$/

function assertSafeSettings(settings: Record<string, unknown>, where: string): void {
  for (const [key, value] of Object.entries(settings)) {
    if (BLOCKED_KEY.test(key) || key.startsWith('__')) throw new EditError(`${where}: "${key}" is an internal setting and cannot be changed here.`)
    if (SECRET_KEY.test(key)) throw new EditError(`${where}: "${key}" looks like a secret. Secrets are added on the Connections page, never by LayPilot.`)
    assertSafeValue(value, `${where} "${key}"`, 0)
  }
}

function assertSafeValue(value: unknown, where: string, depth: number): void {
  if (depth > 6) throw new EditError(`${where} is nested too deeply.`)
  if (typeof value === 'string') {
    if (value.length > EDIT_LIMITS.maxStringChars) throw new EditError(`${where} is too long.`)
    if (redactSecrets(value) !== value) throw new EditError(`${where} contains what looks like a secret. Secrets are added on the Connections page, never by LayPilot.`)
    return
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new EditError(`${where} must be a finite number.`)
    return
  }
  if (Array.isArray(value)) {
    if (value.length > 100) throw new EditError(`${where} has too many items.`)
    value.forEach(item => assertSafeValue(item, where, depth + 1))
    return
  }
  if (typeof value === 'object') {
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (BLOCKED_KEY.test(key)) throw new EditError(`${where} contains a blocked key.`)
      if (SECRET_KEY.test(key)) throw new EditError(`${where} has "${key}", which looks like a secret.`)
      assertSafeValue(inner, where, depth + 1)
    }
    return
  }
  throw new EditError(`${where} has an unsupported value.`)
}

/** Parse what the model sent. Throws EditError with a plain sentence the model can act on. */
export function parseEditOps(raw: unknown): EditOp[] {
  let json: string
  try { json = JSON.stringify(raw) ?? '' } catch { throw new EditError('The edit steps are not valid JSON.') }
  if (json.length > EDIT_LIMITS.maxOpsBytes) throw new EditError(`Too many edit steps at once (limit ${EDIT_LIMITS.maxOpsBytes} characters). Split the change into smaller proposals.`)
  const parsed = EditOpsSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const at = issue?.path.length ? `steps.${issue.path.join('.')}` : 'steps'
    throw new EditError(`Invalid ${at}: ${issue?.message ?? 'invalid value'}`)
  }
  return parsed.data
}

function edgeId(source: string, target: string, sourceHandle?: string, targetHandle?: string): string {
  return ['e', source, sourceHandle || 'out', target, targetHandle || 'in'].join('-')
}

function nodeLabel(node: WorkflowNode): string {
  const label = node.data?.label
  return typeof label === 'string' && label.trim() ? label.trim() : node.id
}

function freePosition(nodes: WorkflowNode[], wanted?: { x: number; y: number }): { x: number; y: number } {
  const taken = (p: { x: number; y: number }) => nodes.some(n => Math.abs(n.position.x - p.x) < 200 && Math.abs(n.position.y - p.y) < 100)
  const start = wanted ?? (nodes.length ? { x: Math.max(...nodes.map(n => n.position.x)) + 280, y: nodes[nodes.length - 1].position.y } : { x: 80, y: 120 })
  const spot = { x: Math.round(start.x), y: Math.round(start.y) }
  while (taken(spot)) spot.y += 140
  return spot
}

export interface AppliedEdit { definition: WorkflowDefinition; steps: string[] }

/** Apply the steps to a copy. The input is never changed. Throws EditError on the first step that cannot be applied. */
export function applyEditOps(base: WorkflowDefinition, ops: readonly EditOp[]): AppliedEdit {
  const definition = structuredClone(base) as WorkflowDefinition
  const steps: string[] = []
  const nodeById = (id: string) => definition.nodes.find(n => n.id === id)

  ops.forEach((op, index) => {
    const at = `Step ${index + 1}`
    switch (op.op) {
      case 'add_node': {
        if (nodeById(op.id)) throw new EditError(`${at}: a step with id "${op.id}" already exists. Choose another id.`)
        if (op.data) assertSafeSettings(op.data, `${at}`)
        const label = op.label?.trim() || op.id
        assertSafeValue(label, `${at} label`, 0)
        const node: WorkflowNode = {
          id: op.id,
          type: op.type as WorkflowNode['type'],
          position: freePosition(definition.nodes, op.position),
          data: { ...(op.data ?? {}), label },
        }
        definition.nodes.push(node)
        steps.push(`Add "${label}" (${op.type})`)
        break
      }
      case 'update_node': {
        const node = nodeById(op.nodeId)
        if (!node) throw new EditError(`${at}: there is no step with id "${op.nodeId}".`)
        if (op.set === undefined && op.unset === undefined && op.label === undefined) throw new EditError(`${at}: nothing to change on "${op.nodeId}".`)
        if (op.set) assertSafeSettings(op.set, at)
        for (const key of op.unset ?? []) {
          if (BLOCKED_KEY.test(key) || key.startsWith('__')) throw new EditError(`${at}: "${key}" is an internal setting and cannot be changed here.`)
        }
        const before = nodeLabel(node)
        const data: Record<string, unknown> = { ...(node.data ?? {}) }
        for (const key of op.unset ?? []) delete data[key]
        for (const [key, value] of Object.entries(op.set ?? {})) data[key] = value
        if (op.label !== undefined) { assertSafeValue(op.label, `${at} label`, 0); data.label = op.label.trim() || op.nodeId }
        node.data = data
        const keys = [...Object.keys(op.set ?? {}), ...(op.unset ?? []), ...(op.label !== undefined ? ['label'] : [])]
        steps.push(`Change ${keys.slice(0, 6).join(', ')} on "${before}"`)
        break
      }
      case 'remove_node': {
        const node = nodeById(op.nodeId)
        if (!node) throw new EditError(`${at}: there is no step with id "${op.nodeId}".`)
        const label = nodeLabel(node)
        definition.nodes = definition.nodes.filter(n => n.id !== op.nodeId)
        const before = definition.edges.length
        definition.edges = definition.edges.filter(e => e.source !== op.nodeId && e.target !== op.nodeId)
        const dropped = before - definition.edges.length
        steps.push(`Remove "${label}"${dropped ? ` and ${dropped} connection${dropped === 1 ? '' : 's'}` : ''}`)
        break
      }
      case 'connect': {
        const from = nodeById(op.source)
        const to = nodeById(op.target)
        if (!from) throw new EditError(`${at}: there is no step with id "${op.source}".`)
        if (!to) throw new EditError(`${at}: there is no step with id "${op.target}".`)
        if (op.source === op.target) throw new EditError(`${at}: a step cannot connect to itself.`)
        const id = edgeId(op.source, op.target, op.sourceHandle, op.targetHandle)
        if (definition.edges.some(e => e.id === id || (e.source === op.source && e.target === op.target && (e.sourceHandle ?? '') === (op.sourceHandle ?? '') && (e.targetHandle ?? '') === (op.targetHandle ?? '')))) {
          throw new EditError(`${at}: "${nodeLabel(from)}" is already connected to "${nodeLabel(to)}".`)
        }
        const edge: WorkflowEdge = { id, source: op.source, target: op.target, ...(op.sourceHandle ? { sourceHandle: op.sourceHandle } : {}), ...(op.targetHandle ? { targetHandle: op.targetHandle } : {}) }
        definition.edges.push(edge)
        steps.push(`Connect "${nodeLabel(from)}" to "${nodeLabel(to)}"${op.sourceHandle ? ` (${op.sourceHandle})` : ''}`)
        break
      }
      case 'disconnect': {
        const matching = definition.edges.filter(e => e.source === op.source && e.target === op.target && (op.sourceHandle === undefined || e.sourceHandle === op.sourceHandle))
        if (matching.length === 0) throw new EditError(`${at}: "${op.source}" is not connected to "${op.target}".`)
        const ids = new Set(matching.map(e => e.id))
        definition.edges = definition.edges.filter(e => !ids.has(e.id))
        const from = nodeById(op.source)
        const to = nodeById(op.target)
        steps.push(`Disconnect "${from ? nodeLabel(from) : op.source}" from "${to ? nodeLabel(to) : op.target}"`)
        break
      }
    }
  })
  return { definition, steps }
}

export interface EditEvaluation {
  definition: WorkflowDefinition
  steps: string[]
  /** Problems that exist after the edit and did not exist before. Empty when the edit is accepted. */
  newErrors: string[]
  /** Things still to set up (missing connection, empty field). Allowed, but the person sees them. */
  warnings: string[]
  /** Risks the person should read before confirming. */
  risks: string[]
  /** Short line for the review card header. */
  summary: string
  /** Fingerprint of the resulting definition, so a confirm can prove it is the same edit. */
  resultHash: string
}

export function hashDefinition(definition: WorkflowDefinition): string {
  return createHash('sha256').update(stableStringify(definition)).digest('hex').slice(0, 32)
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function newOnly(after: string[], before: string[]): string[] {
  const seen = new Set(before)
  return after.filter(item => !seen.has(item))
}

/**
 * Apply the steps and judge the result against the draft it started from.
 * An edit is refused when it makes the workflow worse (a new error), never because the draft already had problems:
 * fixing a broken workflow is the point of the feature.
 */
export function evaluateEdit(base: WorkflowDefinition, ops: readonly EditOp[], evidence: DraftReviewData = emptyDraftReviewData()): EditEvaluation {
  const applied = applyEditOps(base, ops)
  let head: WorkflowDefinition
  try {
    head = parseBuildableDefinition(applied.definition)
  } catch (error) {
    throw new EditError(error instanceof Error ? error.message : 'The edited workflow is not valid.')
  }
  const baseCheck = validateWorkflowDAG(base, { allowIncompleteConfig: true })
  const headCheck = validateWorkflowDAG(head, { allowIncompleteConfig: true })
  const newErrors = newOnly(headCheck.errors, baseCheck.errors).slice(0, 5)
  const warnings = newOnly(headCheck.warnings, baseCheck.warnings).slice(0, 8)

  const diff = computeWorkflowPrDiff(base, head, evidence)
  const risks: string[] = []
  // Steps that send or change things in other apps and are not behind a Human Approval step. Only NEW ones matter:
  // the edit may have added one, or removed the approval step that used to sit in front of one.
  const unapprovedBefore = new Set(buildDraftReview(base, evidence).publishRequirements.unapprovedWrites.map(w => w.nodeId))
  for (const write of buildDraftReview(head, evidence).publishRequirements.unapprovedWrites) {
    if (!unapprovedBefore.has(write.nodeId)) risks.push(`"${write.label}" has no approval step in front of it: ${write.summary}`)
  }
  for (const delta of diff.riskDeltas) {
    const label = head.nodes.find(n => n.id === delta.nodeId) ?? base.nodes.find(n => n.id === delta.nodeId)
    const name = label ? nodeLabel(label) : delta.nodeId
    if (delta.financialAdded) risks.push(`"${name}" moves money.`)
    if (delta.destructiveAdded) risks.push(`"${name}" deletes data.`)
    if (delta.credentialReferenceChanged) risks.push(`"${name}" uses a different connection.`)
  }
  for (const gap of diff.credentialGaps.headGaps) {
    if (!gap.satisfied && diff.credentialGaps.newGapNodeIds.includes(gap.nodeId)) risks.push(`"${gap.nodeLabel}" still needs a connection: ${gap.reason}`)
  }
  return {
    definition: head,
    steps: applied.steps,
    newErrors,
    warnings,
    risks: [...new Set(risks)].slice(0, 8),
    summary: diff.summary,
    resultHash: hashDefinition(head),
  }
}
