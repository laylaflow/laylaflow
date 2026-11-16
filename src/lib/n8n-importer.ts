/**
 * n8n workflow importer — converts n8n workflow JSON to FlowPilot's
 * WorkflowDefinition format.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * n8n exports workflows as JSON with:
 *  - `nodes`: array of { id, name, type, position, parameters }
 *  - `connections`: object keyed by node NAME (not id), with nested
 *    arrays of { node, type, index } targets
 *  - `name`: workflow name
 *
 * The converter maps n8n node types to FlowPilot node types, converts
 * positions from [x, y] arrays to { x, y } objects, builds edges from
 * the connections object, and maps parameters to FlowPilot's data
 * fields.
 *
 * Unknown n8n node types are mapped to a generic `http_request` node
 * with a note in the label so nothing is lost — the user can fix the
 * mapping manually.
 */

import type { WorkflowDefinition, WorkflowNode, WorkflowEdge, NodeType } from '@/lib/types'

// Hard caps for untrusted n8n imports. MAX_IMPORT_NODES aligns with the
// workflow node cap in WorkflowDefinitionSchema (src/lib/validations.ts);
// the node-data byte cap mirrors that schema's 2 MiB definition limit. The
// import route also enforces these before calling the importer — they are
// repeated here so every caller is protected, not just the route.
export const MAX_IMPORT_NODES = 500
export const MAX_IMPORT_NODE_DATA_BYTES = 2 * 1024 * 1024

/** n8n workflow JSON shape (simplified). */
export interface N8nWorkflow {
  name?: string
  nodes?: Array<{
    id: string
    name: string
    type: string
    position?: [number, number]
    parameters?: Record<string, unknown>
    webhookId?: string
  }>
  connections?: Record<string, {
    main?: Array<Array<{ node: string; type: string; index: number }>>
    [key: string]: unknown
  }>
}

/** n8n node type → FlowPilot node type mapping. */
const N8N_TYPE_MAP: Record<string, NodeType> = {
  // Triggers
  'n8n-nodes-base.webhook': 'webhook_trigger',
  'n8n-nodes-base.manualTrigger': 'manual_trigger',
  'n8n-nodes-base.cron': 'manual_trigger',
  'n8n-nodes-base.scheduleTrigger': 'manual_trigger',
  // Actions
  'n8n-nodes-base.httpRequest': 'http_request',
  'n8n-nodes-base.slack': 'slack_message',
  'n8n-nodes-base.gmail': 'gmail_send',
  'n8n-nodes-base.googleSheets': 'http_request',
  'n8n-nodes-base.hubspot': 'http_request',
  'n8n-nodes-base.airtable': 'http_request',
  'n8n-nodes-base.notion': 'http_request',
  'n8n-nodes-base.stripe': 'http_request',
  'n8n-nodes-base.twilio': 'http_request',
  // AI
  'n8n-nodes-base.openAi': 'openai_completion',
  // Logic
  'n8n-nodes-base.if': 'condition',
  'n8n-nodes-base.switch': 'router',
  'n8n-nodes-base.merge': 'merge',
  'n8n-nodes-base.splitInBatches': 'iterator',
  'n8n-nodes-base.aggregate': 'aggregator',
  'n8n-nodes-base.wait': 'delay',
  // Transform
  'n8n-nodes-base.set': 'set_variable',
  'n8n-nodes-base.code': 'code',
  'n8n-nodes-base.function': 'code',
  'n8n-nodes-base.noOp': 'delay',
}

/** n8n parameter name → FlowPilot data field mapping per node type. */
function mapParameters(n8nType: string, params: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = {}

  switch (n8nType) {
    case 'n8n-nodes-base.webhook':
      data.label = 'Webhook Trigger'
      data.method = params.httpMethod ?? 'POST'
      data.path = params.path ?? ''
      break
    case 'n8n-nodes-base.manualTrigger':
      data.label = 'Manual Trigger'
      break
    case 'n8n-nodes-base.httpRequest':
      data.label = 'HTTP Request'
      data.method = params.method ?? 'GET'
      data.url = params.url ?? ''
      data.headers = params.headers ?? {}
      data.body = params.body ?? ''
      break
    case 'n8n-nodes-base.slack':
      data.label = 'Slack Message'
      data.channel = params.channelId ?? params.channel ?? ''
      data.text = params.text ?? ''
      data.credentialId = ''
      break
    case 'n8n-nodes-base.gmail':
      data.label = 'Send Email'
      data.to = params.to ?? params.sendTo ?? ''
      data.subject = params.subject ?? ''
      data.body = params.message ?? ''
      data.credentialId = ''
      break
    case 'n8n-nodes-base.openAi':
      data.label = 'OpenAI Completion'
      data.model = params.model ?? 'gpt-4o-mini'
      data.prompt = params.prompt ?? params.message ?? ''
      data.maxTokens = params.maxTokens ?? 2048
      data.temperature = params.temperature ?? 0.2
      break
    case 'n8n-nodes-base.if':
      data.label = 'If / Else'
      data.condition = String((params.conditions as Record<string, unknown> | undefined)?.string
        ? ((params.conditions as Record<string, Record<string, unknown>>).string as Record<string, unknown>)?.value1 ?? 'true'
        : 'true')
      break
    case 'n8n-nodes-base.switch':
      data.label = 'Router'
      data.expression = "'primary'"
      data.defaultRoute = 'primary'
      data.routes = params.mode === 'expression' ? 'primary,secondary' : 'primary,secondary'
      break
    case 'n8n-nodes-base.set':
      data.label = 'Set Variable'
      data.variableName = 'value'
      data.value = JSON.stringify(params.values ?? {})
      break
    case 'n8n-nodes-base.code':
      data.label = 'Code'
      data.language = 'javascript'
      data.code = params.jsCode ?? params.functionCode ?? ''
      break
    case 'n8n-nodes-base.wait':
      data.label = 'Delay'
      data.seconds = 5
      break
    case 'n8n-nodes-base.splitInBatches':
      data.label = 'Iterator'
      data.items = '[]'
      break
    case 'n8n-nodes-base.aggregate':
      data.label = 'Aggregator'
      data.source = ''
      data.groupBy = ''
      break
    case 'n8n-nodes-base.merge':
      data.label = 'Merge'
      data.mode = 'append'
      break
    default:
      // Unknown — map to http_request with a note.
      data.label = `Imported (${n8nType})`
      data.method = 'GET'
      data.url = ''
      data.headers = {}
      data.body = JSON.stringify(params, null, 2)
      break
  }

  return data
}

/** Import result. */
export interface N8nImportResult {
  definition: WorkflowDefinition
  warnings: string[]
  nodeCount: number
  edgeCount: number
  unmappedTypes: string[]
}

/**
 * Convert an n8n workflow JSON to a FlowPilot WorkflowDefinition.
 * Pure function — no side effects, no DB calls. Easy to test.
 */
export function importN8nWorkflow(n8n: N8nWorkflow): N8nImportResult {
  const warnings: string[] = []
  const unmappedTypes: string[] = []

  // Map nodes.
  const n8nNodes = n8n.nodes ?? []

  // Reject imports beyond the platform caps before doing any conversion work.
  if (n8nNodes.length > MAX_IMPORT_NODES) {
    throw new Error(`n8n workflow exceeds the ${MAX_IMPORT_NODES}-node import limit (${n8nNodes.length} nodes)`)
  }
  if (Buffer.byteLength(JSON.stringify(n8nNodes), 'utf8') > MAX_IMPORT_NODE_DATA_BYTES) {
    throw new Error('n8n workflow node data exceeds the 2 MB import limit')
  }

  const nodes: WorkflowNode[] = []
  // n8n uses node NAME as the connection key; we build a name→id map.
  const nameToFlowId = new Map<string, string>()

  for (const n8nNode of n8nNodes) {
    const flowType = N8N_TYPE_MAP[n8nNode.type] ?? 'http_request'
    if (!N8N_TYPE_MAP[n8nNode.type]) {
      unmappedTypes.push(n8nNode.type)
      warnings.push(`Node "${n8nNode.name}" (${n8nNode.type}) was mapped to a generic HTTP Request node — configure it manually.`)
    }

    const flowId = `node-${crypto.randomUUID()}`
    nameToFlowId.set(n8nNode.name, flowId)

    const position = n8nNode.position
      ? { x: n8nNode.position[0], y: n8nNode.position[1] }
      : { x: 0, y: 0 }

    const data = mapParameters(n8nNode.type, n8nNode.parameters ?? {})

    // If the n8n node name is more descriptive, use it as the label.
    if (n8nNode.name && data.label) {
      data.label = n8nNode.name
    }

    nodes.push({
      id: flowId,
      type: flowType,
      position,
      data,
    })
  }

  // Map connections to edges.
  const edges: WorkflowEdge[] = []
  const connections = n8n.connections ?? {}
  for (const [sourceName, connData] of Object.entries(connections)) {
    const sourceId = nameToFlowId.get(sourceName)
    if (!sourceId) {
      warnings.push(`Could not find source node "${sourceName}" in connections — skipping.`)
      continue
    }

    // n8n connections.main is an array of arrays (one per output index).
    const main = (connData as { main?: unknown }).main
    if (!Array.isArray(main)) continue

    for (let outputIdx = 0; outputIdx < main.length; outputIdx++) {
      const outputConnections = main[outputIdx]
      if (!Array.isArray(outputConnections)) continue

      for (const conn of outputConnections) {
        const targetId = nameToFlowId.get(conn.node)
        if (!targetId) {
          warnings.push(`Could not find target node "${conn.node}" — skipping edge.`)
          continue
        }

        // Map IF branches: output 0 = true, output 1 = false.
        let sourceHandle: string | undefined
        const sourceNode = nodes.find(n => n.id === sourceId)
        if (sourceNode?.type === 'condition') {
          sourceHandle = outputIdx === 0 ? 'true' : 'false'
        } else if (sourceNode?.type === 'router') {
          sourceHandle = `route_${outputIdx}`
        }

        edges.push({
          id: `e-${crypto.randomUUID()}`,
          source: sourceId,
          target: targetId,
          ...(sourceHandle ? { sourceHandle } : {}),
        })
      }
    }
  }

  // Warn if no trigger was found.
  const hasTrigger = nodes.some(n =>
    n.type === 'webhook_trigger' || n.type === 'manual_trigger' || n.type === 'trigger',
  )
  if (!hasTrigger && nodes.length > 0) {
    // Insert a manual trigger at the start.
    const triggerId = `node-${crypto.randomUUID()}`
    nodes.unshift({
      id: triggerId,
      type: 'manual_trigger',
      position: { x: 0, y: 100 },
      data: { label: 'Manual Start (added by importer)' },
    })
    // Connect the trigger to the first original node.
    if (nodes.length > 1) {
      edges.unshift({
        id: `e-${crypto.randomUUID()}`,
        source: triggerId,
        target: nodes[1].id,
      })
    }
    warnings.push('No trigger node was found — a Manual Trigger was added automatically. Connect it to your workflow.')
  }

  return {
    definition: { nodes, edges, variables: [] },
    warnings,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    unmappedTypes,
  }
}
