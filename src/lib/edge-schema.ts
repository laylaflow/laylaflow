/**
 * Edge Schema Preview — JSON schema derivation from upstream node + handle.
 *
 * Users have to run the workflow and inspect the output to find out what
 * fields exist. LaylaFlow now lets users hover an edge to see the JSON
 * schema of the upstream node's output in a popover — closing the gap
 * between Commit 7 (typed ports) and Commit 14 (inline editor).
 *
 * Strictly additive: a new file. No existing code is modified. The
 * schema is derived entirely from the upstream node's type + the
 * existing NODE_CATEGORIES registry's `outputs` array; no AI calls, no
 * backend, no runtime inspection.
 *
 * The schema includes:
 *  - The upstream node's expected output fields (from NODE_CATEGORIES).
 *  - The typed-ports registry's source type (from Commit 7).
 *  - A representative sample value for each primitive field.
 */

import { getNodeTypeConfig } from '@/lib/node-config'
import type { WorkflowDefinition } from '@/lib/types'
import { supportsErrorPort } from '@/lib/error-edge'

/** A single field in the derived JSON schema. */
export interface SchemaField {
  /** Field name (from NODE_CATEGORIES.outputs). */
  name: string
  /** JSON type. */
  type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'any'
  /** Sample value, useful for the popover preview. */
  sample: unknown
  /** One-line description. */
  description?: string
}

export interface EdgeSchemaPreview {
  /** Upstream node id. */
  sourceNodeId: string
  /** Upstream node type. */
  sourceNodeType: string
  /** Upstream node label. */
  sourceNodeLabel: string
  /** The edge's source handle (e.g. "source-1", "true", "false"). */
  sourceHandle: string | undefined
  /** The typed-port source type, from the typed-ports registry (Commit 7). */
  sourcePortType: string | null
  /** The fields the upstream node emits on this handle. */
  fields: SchemaField[]
  /** Display label for the popover header. */
  title: string
}

/**
 * Type descriptions for the typed-ports registry's domain types, used
 * to make the popover useful even when we don't know the exact field
 * shape (e.g. for `event` or `ai_response`).
 */
const DOMAIN_TYPE_DESCRIPTIONS: Record<string, { fields: SchemaField[]; title: string }> = {
  event: {
    title: 'Webhook event payload',
    fields: [
      { name: 'headers', type: 'object', sample: { 'content-type': 'application/json' }, description: 'Request headers' },
      { name: 'body', type: 'object', sample: { id: 'evt_123', type: 'payment.succeeded' }, description: 'Request body' },
      { name: 'query', type: 'object', sample: { ref: 'abc' }, description: 'Query string params' },
      { name: 'method', type: 'string', sample: 'POST', description: 'HTTP method' },
    ],
  },
  email: {
    title: 'Email send result',
    fields: [
      { name: 'messageId', type: 'string', sample: 'msg_abc123', description: 'Provider message id' },
    ],
  },
  message: {
    title: 'Slack message result',
    fields: [
      { name: 'messageTs', type: 'string', sample: '1697000000.000100', description: 'Slack message timestamp' },
      { name: 'channelId', type: 'string', sample: 'C0123ABC', description: 'Channel id' },
    ],
  },
  ai_response: {
    title: 'AI response',
    fields: [
      { name: 'text', type: 'string', sample: 'Generated response text…', description: 'Completion text' },
      { name: 'usage', type: 'object', sample: { promptTokens: 12, completionTokens: 34 }, description: 'Token usage' },
    ],
  },
  approval_result: {
    title: 'Approval result',
    fields: [
      { name: 'status', type: 'string', sample: 'approved', description: 'approved or rejected' },
      { name: 'response', type: 'string', sample: 'Looks good, ship it', description: 'Reviewer comment' },
    ],
  },
}

/**
 * The output-field shape per node type, derived from the existing
 * NODE_CATEGORIES outputs array. Falls back to the typed-ports
 * domain-type description when the node type isn't in the table below.
 *
 * Each entry lists the known fields the node emits on its default
 * (source-1) handle. For nodes with multiple source handles
 * (condition, router), the sourceHandle parameter selects the
 * appropriate subset.
 */
const NODE_OUTPUT_SHAPES: Record<string, (sourceHandle?: string) => SchemaField[]> = {
  webhook_trigger: () => DOMAIN_TYPE_DESCRIPTIONS.event.fields,
  manual_trigger: () => [
    { name: 'trigger', type: 'object', sample: { at: '2026-11-11T12:00:00Z' }, description: 'Manual trigger metadata' },
  ],
  jarvis_trigger: () => [
    { name: 'trigger', type: 'object', sample: { event: 'jarvis_command' }, description: 'Verified Jarvis command event' },
    { name: 'command', type: 'string', sample: 'Summarize new enquiries', description: 'Incoming command text' },
    { name: 'intent', type: 'string', sample: 'Summarize enquiries', description: 'Matched trigger intent' },
    { name: 'entities', type: 'object', sample: { dateRange: 'today' }, description: 'Extracted command entities' },
    { name: 'channel', type: 'string', sample: 'web', description: 'Authenticated inbound channel' },
    { name: 'senderId', type: 'string', sample: 'user_123', description: 'Authenticated sender identifier' },
    { name: 'jarvisTriggered', type: 'boolean', sample: true, description: 'Confirms this run came through Jarvis' },
  ],
  trigger: () => DOMAIN_TYPE_DESCRIPTIONS.event.fields,
  http_request: () => [
    { name: 'status', type: 'number', sample: 200, description: 'HTTP status code' },
    { name: 'data', type: 'object', sample: { ok: true, result: '...' }, description: 'Response body (parsed)' },
    { name: 'headers', type: 'object', sample: { 'content-type': 'application/json' }, description: 'Response headers' },
  ],
  gmail_send: () => DOMAIN_TYPE_DESCRIPTIONS.email.fields,
  slack_message: () => DOMAIN_TYPE_DESCRIPTIONS.message.fields,
  whatsapp_message: () => DOMAIN_TYPE_DESCRIPTIONS.message.fields,
  integration_action: () => [
    { name: 'data', type: 'object', sample: { result: '...' }, description: 'Full connector response data' },
  ],
  custom_connector: () => [
    { name: 'data', type: 'object', sample: { result: '...' }, description: 'Connector response data' },
    { name: 'status', type: 'number', sample: 200, description: 'HTTP status code' },
  ],
  mcp_tool: () => [
    { name: 'text', type: 'string', sample: 'Tool output text…', description: 'Tool response text' },
    { name: 'truncated', type: 'boolean', sample: false, description: 'Whether output was truncated' },
  ],
  ai_agent: () => DOMAIN_TYPE_DESCRIPTIONS.ai_response.fields,
  openai_completion: () => DOMAIN_TYPE_DESCRIPTIONS.ai_response.fields,
  rag_query: () => [
    { name: 'answer', type: 'string', sample: 'Answer synthesized from knowledge base…', description: 'Generated answer' },
    { name: 'sources', type: 'array', sample: [{ id: 'kb_1', score: 0.92 }], description: 'Retrieved source chunks' },
    { name: 'usage', type: 'object', sample: { promptTokens: 50, completionTokens: 80 }, description: 'Token usage' },
  ],
  condition: (sourceHandle) => {
    // Both branches pass through the upstream input; the handle just
    // selects which branch fired.
    const branch = sourceHandle === 'true' || sourceHandle === 'false' ? sourceHandle : 'unknown'
    return [
      { name: 'branch', type: 'string', sample: branch, description: 'Which branch fired (true/false)' },
      { name: 'input', type: 'object', sample: { value: '...' }, description: 'Upstream input passed through' },
    ]
  },
  router: (sourceHandle) => {
    const route = sourceHandle ?? 'primary'
    return [
      { name: 'route', type: 'string', sample: route, description: 'Which route fired' },
      { name: 'input', type: 'object', sample: { value: '...' }, description: 'Upstream input passed through' },
    ]
  },
  merge: () => [
    { name: 'merged', type: 'array', sample: [{ item: 1 }, { item: 2 }], description: 'Merged branch outputs' },
  ],
  iterator: () => [
    { name: 'items', type: 'array', sample: [{ item: 1 }, { item: 2 }], description: 'Iterated items' },
    { name: 'count', type: 'number', sample: 2, description: 'Item count' },
  ],
  aggregator: () => [
    { name: 'items', type: 'array', sample: [{ group: 'a', count: 3 }], description: 'Aggregated items' },
    { name: 'groups', type: 'object', sample: { a: 3, b: 5 }, description: 'Group counts' },
  ],
  human_approval: (handle) => {
    // Decision-port aware: the rejected port resolves to a revision payload
    // (the reviewer's feedback and the revision number), the approved port
    // to the same approval result as before. No handle (legacy edges) keeps
    // the original approval-result fields.
    if (handle === 'rejected') {
      return [
        { name: 'status', type: 'string', sample: 'rejected', description: 'always rejected on this port' },
        { name: 'response', type: 'object', sample: { decision: 'rejected', feedback: 'Make the intro shorter', iteration: 1 }, description: 'decision, feedback and revision number' },
      ]
    }
    if (handle === 'approved') {
      return [
        { name: 'status', type: 'string', sample: 'approved', description: 'always approved on this port' },
        { name: 'response', type: 'object', sample: { decision: 'approved', feedback: '', iteration: 0 }, description: 'decision and reviewer comment' },
      ]
    }
    return DOMAIN_TYPE_DESCRIPTIONS.approval_result.fields
  },
  sub_workflow: () => [
    { name: 'childOutput', type: 'object', sample: { result: '...' }, description: 'Sub-workflow output' },
  ],
  set_variable: () => [
    { name: 'value', type: 'any', sample: 'the variable value', description: 'The stored variable value' },
    { name: 'context', type: 'object', sample: { myVar: '...' }, description: 'Updated workflow context' },
  ],
  transform: () => [
    { name: 'value', type: 'any', sample: 'transform result', description: 'The transform output' },
  ],
  formula: () => [
    { name: 'result', type: 'any', sample: true, description: 'Formula evaluation result' },
  ],
  mapper: () => [
    { name: 'result', type: 'object', sample: { mappedField: '...' }, description: 'Mapped output' },
  ],
  code: () => [
    { name: 'result', type: 'any', sample: 'code expression result', description: 'Code expression result' },
  ],
  convert: () => [
    { name: 'formatted', type: 'string', sample: '2025-03-01 10:00', description: 'A date written the way you asked' },
    { name: 'iso', type: 'string', sample: '2025-03-01T10:00:00.000Z', description: 'The date as UTC text' },
    { name: 'value', type: 'any', sample: 42, description: 'Days between two dates, or XML read as data' },
    { name: 'hash', type: 'string', sample: 'e3b0c442…', description: 'The fingerprint of the text' },
    { name: 'xml', type: 'string', sample: '<root/>', description: 'The XML written from your data' },
  ],
  file: () => [
    { name: 'file', type: 'object', sample: { __file: true, id: 'file-…', name: 'export.csv', mimeType: 'text/csv', size: 1024 }, description: 'The file this step made (create, download, to CSV)' },
    { name: 'rows', type: 'array', sample: [{ name: 'Ada' }], description: 'Records read from a CSV' },
    { name: 'text', type: 'string', sample: 'file text', description: 'Text read from a file' },
  ],
  respond_to_webhook: () => [
    { name: 'responded', type: 'boolean', sample: true, description: 'True when this step sent the reply' },
    { name: 'statusCode', type: 'number', sample: 200, description: 'Status code sent to the caller' },
  ],
  delay: () => [
    { name: 'delayedOutput', type: 'any', sample: 'passed-through value', description: 'Upstream input after the delay' },
  ],
  loop: () => [{ name: 'output', type: 'any', sample: 'loop result', description: 'Loop output' }],
  wait: () => [{ name: 'output', type: 'any', sample: 'waited value', description: 'Wait output' }],
  action: () => [{ name: 'result', type: 'any', sample: 'action result', description: 'Legacy action result' }],
}

/**
 * Look up the typed-ports source type for a (nodeType, handle) pair.
 *
 * Strictly additive read of the typed-ports registry (Commit 7). The
 * registry isn't exported as a separate function, so we duplicate the
 * tiny lookup table here. If typed-ports.ts changes its source types,
 * this table needs to be updated in lockstep — that's an acceptable
 * cost for keeping this module decoupled.
 */
const TYPED_PORTS_SOURCE_TYPES: Record<string, string[]> = {
  webhook_trigger: ['event'],
  manual_trigger: ['event'],
  trigger: ['event'],
  http_request: ['object', 'any'],
  gmail_send: ['email'],
  slack_message: ['message'],
  whatsapp_message: ['message'],
  integration_action: ['object', 'any'],
  custom_connector: ['object', 'any'],
  mcp_tool: ['string', 'object', 'any'],
  ai_agent: ['ai_response', 'object'],
  openai_completion: ['string', 'ai_response'],
  rag_query: ['ai_response', 'object'],
  condition: ['object', 'any'],
  router: ['object', 'any'],
  merge: ['array', 'object', 'any'],
  iterator: ['array', 'any'],
  aggregator: ['array', 'object', 'any'],
  human_approval: ['approval_result'],
  sub_workflow: ['object', 'any'],
  set_variable: ['object', 'any'],
  transform: ['object', 'any'],
  formula: ['any'],
  mapper: ['object', 'any'],
  code: ['any'],
  convert: ['object', 'any'],
  file: ['object', 'array', 'any'],
  respond_to_webhook: ['object', 'any'],
  delay: ['object', 'any'],
  loop: ['object', 'any'],
  wait: ['object', 'any'],
  action: ['object', 'any'],
}

function lookupSourcePortType(nodeType: string, handle: string | undefined): string | null {
  // Handle-specific ports first: the error output carries a plain failure
  // object, and the approval decision ports carry the approval result.
  if (handle === 'error' && supportsErrorPort(nodeType)) return 'object'
  if (nodeType === 'human_approval' && (handle === 'approved' || handle === 'rejected')) return 'approval_result'
  const types = TYPED_PORTS_SOURCE_TYPES[nodeType]
  if (!types || types.length === 0) return null
  return types[0]
}

/**
 * Derive the JSON schema preview for an edge's upstream output.
 *
 * @param edge The edge to derive a schema for. Must have a source that
 *             exists in the workflow definition.
 * @param definition The workflow definition (for resolving the source
 *                   node by id).
 * @returns An EdgeSchemaPreview, or null if the source node doesn't
 *          exist or the node type has no known output shape.
 *
 * Pure function — easy to unit-test without rendering any UI.
 */
export function deriveEdgeSchema(
  edge: { source: string; sourceHandle?: string },
  definition: WorkflowDefinition,
): EdgeSchemaPreview | null {
  const sourceNode = definition.nodes.find(n => n.id === edge.source)
  if (!sourceNode) return null
  const config = getNodeTypeConfig(sourceNode.type)
  if (!config) return null

  const shapeFn = NODE_OUTPUT_SHAPES[sourceNode.type]
  if (!shapeFn) return null

  // An error-port edge describes the failure payload, not the step's normal
  // output: { failed, error: { message, code } }.
  const errorPortFields: SchemaField[] = [
    { name: 'failed', type: 'boolean', sample: true, description: 'always true on the error port' },
    { name: 'error', type: 'object', sample: { message: 'Provider timeout', code: 'PROVIDER_TIMEOUT' }, description: 'failure message and code' },
  ]
  const fields = edge.sourceHandle === 'error' && supportsErrorPort(sourceNode.type)
    ? errorPortFields
    : shapeFn(edge.sourceHandle)
  if (!fields || fields.length === 0) return null

  // The typed-port source type hint (best-effort; see lookupSourcePortType).
  const sourcePortType = lookupSourcePortType(sourceNode.type, edge.sourceHandle)

  // Title for the popover header.
  let title: string
  if (sourceNode.type === 'condition') {
    title = `${config.label} → ${edge.sourceHandle ?? 'unknown'} branch`
  } else if (sourceNode.type === 'router') {
    title = `${config.label} → ${edge.sourceHandle ?? 'primary'} route`
  } else if (sourceNode.type === 'human_approval' && (edge.sourceHandle === 'approved' || edge.sourceHandle === 'rejected')) {
    title = `${config.label} → ${edge.sourceHandle} decision`
  } else if (edge.sourceHandle === 'error') {
    title = `${config.label} → error`
  } else {
    title = `${config.label} output`
  }
  const sourceNodeLabel = String(sourceNode.data?.label ?? config.label)

  return {
    sourceNodeId: sourceNode.id,
    sourceNodeType: sourceNode.type,
    sourceNodeLabel,
    sourceHandle: edge.sourceHandle,
    sourcePortType,
    fields,
    title,
  }
}

/**
 * Helper: count the templates in the catalog so tests can assert the
 * output-shapes table is non-trivial. Strictly informational; not used
 * by the popover.
 */
export function countKnownOutputShapes(): number {
  return Object.keys(NODE_OUTPUT_SHAPES).length
}

/** For tests: list the node types we have output shapes for. */
export function knownOutputShapeTypes(): string[] {
  return Object.keys(NODE_OUTPUT_SHAPES)
}
