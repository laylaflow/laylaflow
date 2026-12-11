import type { WorkflowExecutionContext } from '@/features/workflow-canvas/types/datastore'

type UnknownRecord = Record<string, unknown>
const NODE_IDS_KEY = '__laylaflow_node_ids'

const RESERVED_CONTEXT_KEYS = new Set([
  'triggerData', 'vars', 'secrets', 'system', 'store', 'nodes',
  '__proto__', 'prototype', 'constructor',
])

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function copyRecord(value: unknown): UnknownRecord {
  const copy: UnknownRecord = Object.create(null) as UnknownRecord
  if (!isRecord(value)) return copy
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(copy, key, { configurable: true, enumerable: true, writable: true, value: item })
  }
  return copy
}

function defineRuntimeIndex(target: UnknownRecord, key: 'store' | 'nodes' | 'secrets', value: UnknownRecord): void {
  // Derived indexes stay out of durable JSON. Node outputs and the compact
  // node-id list are checkpointed; the indexes are rebuilt after a worker restart.
  Object.defineProperty(target, key, { configurable: true, enumerable: false, writable: true, value })
}

function writeOwn(target: UnknownRecord, key: string, value: unknown): void {
  Object.defineProperty(target, key, { configurable: true, enumerable: true, writable: true, value })
}

function readNodeIds(context: Record<string, unknown>): string[] {
  const ids = Array.isArray(context[NODE_IDS_KEY])
    ? (context[NODE_IDS_KEY] as unknown[]).filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200)
    : []
  return [...new Set(ids)]
}

function applyDataStoreOutput(store: UnknownRecord, output: UnknownRecord): void {
  const namespace = typeof output.store === 'string' ? output.store.trim() : ''
  if (!namespace || namespace.length > 120) return

  const values = copyRecord(store[namespace])
  if (Array.isArray(output.records)) {
    for (const item of output.records) {
      if (!isRecord(item) || typeof item.key !== 'string' || !Object.prototype.hasOwnProperty.call(item, 'value')) continue
      writeOwn(values, item.key, item.value)
    }
  }

  const key = typeof output.key === 'string' ? output.key : ''
  if (key) {
    if (output.deleted === true) delete values[key]
    else if (Object.prototype.hasOwnProperty.call(output, 'value')) writeOwn(values, key, output.value)
    else if (Object.prototype.hasOwnProperty.call(output, 'row')) writeOwn(values, key, output.row)
  }
  writeOwn(store, namespace, values)
}

function deriveNodesContext(context: Record<string, unknown>, nodeIds: string[]): UnknownRecord {
  const nodes: UnknownRecord = Object.create(null) as UnknownRecord
  for (const id of nodeIds) {
    if (Object.prototype.hasOwnProperty.call(context, id) && isRecord(context[id])) writeOwn(nodes, id, context[id])
  }
  return nodes
}

/** Rebuild the store index from durable Data Store node outputs when needed. */
export function deriveWorkflowStoreContext(context: Record<string, unknown>): UnknownRecord {
  const store: UnknownRecord = Object.create(null) as UnknownRecord
  const nodeIds = readNodeIds(context)
  for (const id of nodeIds) {
    const output = context[id]
    if (isRecord(output)) applyDataStoreOutput(store, output)
  }
  if (isRecord(context.store)) {
    for (const [namespace, rows] of Object.entries(context.store)) writeOwn(store, namespace, copyRecord(rows))
  }
  return store
}

/**
 * Merge one node output into workflow context. Legacy {{nodeId.field}} paths
 * remain available. {{nodes.nodeId.field}} and {{store.namespace.key}} use
 * runtime indexes reconstructed from durable node checkpoints.
 */
export function mergeWorkflowNodeOutput(
  context: Record<string, unknown>,
  nodeId: string,
  output: Record<string, unknown>,
): Record<string, unknown> {
  const publicOutput = Object.fromEntries(
    Object.entries(output).filter(([key]) => !RESERVED_CONTEXT_KEYS.has(key) && !key.startsWith('__laylaflow_')),
  )

  const merged: Record<string, unknown> = { ...context, [nodeId]: output, ...publicOutput }
  for (const key of ['triggerData', 'vars', 'system', '__laylaflow_subflow_depth']) {
    if (Object.prototype.hasOwnProperty.call(context, key)) merged[key] = context[key]
  }

  const nodeIds = readNodeIds(context)
  if (!nodeIds.includes(nodeId)) nodeIds.push(nodeId)
  writeOwn(merged, NODE_IDS_KEY, nodeIds)

  const nodes = deriveNodesContext(context, nodeIds)
  writeOwn(nodes, nodeId, output)

  const store = deriveWorkflowStoreContext(context)
  applyDataStoreOutput(store, output)

  // Credential secrets remain in the credential vault and are never template-resolvable.
  const secrets = copyRecord(context.secrets)
  defineRuntimeIndex(merged, 'nodes', nodes)
  defineRuntimeIndex(merged, 'store', store)
  defineRuntimeIndex(merged, 'secrets', secrets)

  return merged as Record<string, unknown> & Partial<WorkflowExecutionContext>
}
