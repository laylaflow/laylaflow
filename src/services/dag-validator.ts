import { closedOutputKeysForNode } from '@/lib/node-output-schema'
import { FOR_EACH_ALLOWED_TYPES, readForEachSetting } from './for-each'
import { parseSchemaText } from '@/lib/trigger-schema'
import type { WorkflowDefinition } from '@/lib/types'
import { getNodeRuntimeSupport, getNodeTypeConfig } from '@/lib/node-config'
import { foldAttachments, normalizeToolBinding, readAttachments, readToolBindings } from '@/lib/sub-nodes'
import { MAX_LOOP_MAX_ITERATIONS, MIN_LOOP_MAX_ITERATIONS, rejectedPortBlockReason } from '@/lib/loop-edges'
import { WORKFLOW_AI_PROVIDERS } from './ai-models'
import { readFormConfig, validateFormConfig } from '@/lib/form-trigger'
import { findMappingsToLaterSteps } from '@/lib/node-references'
import { NATIVE_TRIGGER_TYPES } from '@/lib/native-trigger-types'

interface DAGValidationResult {
  isValid: boolean
  errors: string[]
  warnings: string[]
}

// Three-color DFS: 0 = white (unvisited), 1 = gray (in stack), 2 = black (done)
// Updated (Phase 1): backward edges from 'rejected' or 'retry' handles are
// allowed — they form controlled revision loops. An edge is a "revision
// back-edge" when it targets a node the DFS has already visited (gray) AND
// its sourceHandle is 'rejected' or 'retry'. Such back-edges are skipped
// by the cycle detector, but the engine enforces a maxIterations cap
// (default 3) at runtime so the loop can't run forever.
const REVISION_LOOP_HANDLES = new Set(['rejected', 'retry'])

function validateNoCycles(
  nodes: WorkflowDefinition['nodes'],
  edges: WorkflowDefinition['edges'],
): string[] {
  const color: Map<string, number> = new Map()
  const errors: string[] = []
  const adjList: Map<string, string[]> = new Map()

  for (const node of nodes) {
    color.set(node.id, 0) // white
    adjList.set(node.id, [])
  }

  // Build adjacency list, skipping revision-loop back-edges (they are
  // intentional cycles from rejected/retry handles).
  const revisionBackEdges = new Set<string>()
  for (const edge of edges) {
    if (edge.sourceHandle && REVISION_LOOP_HANDLES.has(edge.sourceHandle)) {
      // This edge may form a revision loop. We still add it to the adjacency
      // list, but mark it so the DFS can skip it when it would create a gray
      // cycle — the loop is intentional, not a mistake.
      revisionBackEdges.add(`${edge.source}:${edge.target}:${edge.sourceHandle}`)
    }
    const targets = adjList.get(edge.source)
    if (targets) targets.push(edge.target)
  }

  function dfs(nodeId: string): void {
    color.set(nodeId, 1) // gray
    const neighbors = adjList.get(nodeId) || []
    for (const neighbor of neighbors) {
      const neighborColor = color.get(neighbor)
      if (neighborColor === 1) {
        // Check if this back-edge is a revision loop (rejected/retry handle)
        const edgeKey = `${nodeId}:${neighbor}:rejected`
        const edgeKeyRetry = `${nodeId}:${neighbor}:retry`
        if (revisionBackEdges.has(edgeKey) || revisionBackEdges.has(edgeKeyRetry)) {
          // Intentional revision loop — allowed. The engine caps iterations at runtime.
          continue
        }
        errors.push(`Cycle detected: node '${nodeId}' → '${neighbor}' creates a cycle`)
      } else if (neighborColor === 0) {
        dfs(neighbor)
      }
    }
    color.set(nodeId, 2) // black
  }

  for (const node of nodes) {
    if (color.get(node.id) === 0) {
      dfs(node.id)
    }
  }

  return errors
}

export function validateWorkflowDAG(definition: WorkflowDefinition, options: { allowIncompleteConfig?: boolean } = {}): DAGValidationResult {
  const errors: string[] = []
  const warnings: string[] = []
  const addConfigIssue = (message: string) => {
    if (options.allowIncompleteConfig) warnings.push(message)
    else errors.push(message)
  }

  // Sub-nodes (for example a Chat Model plugged into an AI step) are checked here, then folded into their step so
  // every rule below sees ordinary steps. A mistaken plug-in is an error even while a draft is incomplete.
  const attachments = readAttachments(definition)
  errors.push(...attachments.issues)
  for (const { sub } of attachments.valid) {
    const provider = sub.data.provider
    if (provider !== undefined && provider !== null && provider !== '' && !(WORKFLOW_AI_PROVIDERS as readonly string[]).includes(String(provider))) addConfigIssue(`Chat Model '${String(sub.data.label || sub.id)}' uses an unsupported provider '${String(provider)}'.`)
  }
  for (const { sub } of attachments.valid) {
    if (sub.type === 'tool' && !normalizeToolBinding(sub.data)) addConfigIssue(`Tool '${String(sub.data.label || sub.id)}' needs a credential. Choose one of the project's connected apps.`)
  }
  const { nodes, edges } = foldAttachments(definition)
  // Tools run in a loop that works with OpenAI and Anthropic models only.
  for (const node of nodes) {
    if (node.type === 'ai_agent' && readToolBindings(node.data.toolBindings).length > 0 && !['openai', 'anthropic'].includes(String(node.data.provider || 'openai'))) {
      addConfigIssue(`AI step '${String(node.data.label || node.id)}' has Tools plugged in, which work with OpenAI and Anthropic models. Choose one of those in its Chat Model.`)
    }
    // Helper agents borrow this step's Tools, exactly as at runtime (the executor refuses
    // to start a delegation loop without one), so catch the missing Tool at save time.
    if (node.type === 'ai_agent' && node.data.allowDelegation === true && readToolBindings(node.data.toolBindings).length === 0) {
      addConfigIssue(`AI step '${String(node.data.label || node.id)}' has helper agents on, which borrow this step's Tools. Plug in at least one Tool, or turn helper agents off.`)
    }
    // A rejection loop re-opens its target up to "Most revisions" times. The runtime
    // clamps the cap, but a saved value outside 1-20 is a mistake — refuse it here so
    // API-created workflows follow the same rule the canvas enforces.
    if (node.type === 'human_approval' && node.data.maxIterations !== undefined && node.data.maxIterations !== null && node.data.maxIterations !== '') {
      const raw = Number(node.data.maxIterations)
      if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < MIN_LOOP_MAX_ITERATIONS || raw > MAX_LOOP_MAX_ITERATIONS) {
        errors.push(`Human Approval node '${node.id}' needs "Most revisions" between ${MIN_LOOP_MAX_ITERATIONS} and ${MAX_LOOP_MAX_ITERATIONS} so a rejection loop cannot run away.`)
      }
    }
  }

  if (nodes.length === 0) {
    errors.push('Workflow must have at least one node')
    return { isValid: false, errors, warnings }
  }

  // Do not let legacy loop nodes be activated as if they were executable.
  // The current engine supports array normalization (iterator), not per-item
  // subgraph execution; silently pretending otherwise would corrupt workflows.
  for (const node of nodes) {
    const data = node.data || {}
    // Reject unknown node types at validation/publication time instead of
    // allowing a workflow to activate and fail later in the executor. Hidden
    // legacy types remain registered so their explicit compatibility rules
    // below can decide whether they are still executable.
    const nodeConfig = getNodeTypeConfig(node.type)
    const runtimeSupport = getNodeRuntimeSupport(node.type)
    if (!nodeConfig || !runtimeSupport) {
      errors.push(`Unsupported node type '${node.type}' on node '${node.id}'. Replace it with a registered node type.`)
    } else if (runtimeSupport === 'unsupported') {
      errors.push(`Node type '${node.type}' on node '${node.id}' is registered for legacy compatibility but is not executable. Replace it with a supported node type.`)
    }
    const hasText = (key: string) => typeof data[key] === 'string' && String(data[key]).trim().length > 0
    if (node.type === 'loop') errors.push(`Legacy loop node '${node.id}' is not supported by this runtime. Replace it with an explicit iterator/data transform or a sub-workflow.`)
    if (node.type === 'action' && !hasText('url') && !hasText('to') && !hasText('channel')) {
      addConfigIssue(`Legacy action node '${node.id}' has no supported operation. Replace it with HTTP Request, Send Email, or Slack Message.`)
    }
    if (node.type === 'http_request' && !hasText('url')) addConfigIssue(`HTTP Request node '${node.id}' requires a URL.`)
    if (node.type === 'http_request' && data.headers && typeof data.headers === 'object') {
      const sensitiveHeaders = Object.keys(data.headers as Record<string, unknown>).filter(key => ['authorization', 'x-api-key', 'api-key', 'cookie', 'set-cookie', 'proxy-authorization'].includes(key.toLowerCase()))
      // Plaintext credentials are a security violation, not an incomplete-draft
      // configuration warning. Keep this fatal even when AI draft generation
      // is allowed to return otherwise-incomplete nodes.
      if (sensitiveHeaders.length) errors.push(`HTTP Request node '${node.id}' contains sensitive headers. Move authentication into a published custom connector credential.`)
    }
    if (node.type === 'gmail_send' && !hasText('to')) addConfigIssue(`Email node '${node.id}' requires a recipient.`)
    if (node.type === 'slack_message' && (!hasText('channel') || !hasText('text'))) addConfigIssue(`Slack node '${node.id}' requires a channel and message.`)
    if (node.type === 'whatsapp_message' && (!hasText('to') || !hasText('from') || !hasText('body'))) addConfigIssue(`WhatsApp node '${node.id}' requires a recipient (to), sender (from) and message body.`)
    if (node.type === 'integration_action') {
      if (!hasText('integration')) addConfigIssue(`App Action node '${node.id}' requires an app.`)
      if (!hasText('operation')) addConfigIssue(`App Action node '${node.id}' requires an operation.`)
      if (!hasText('credentialId')) addConfigIssue(`App Action node '${node.id}' requires a connection.`)
    }
    if (node.type === 'mcp_tool' && (!hasText('serverId') || !hasText('operation'))) addConfigIssue(`MCP Tool node '${node.id}' requires an MCP server and a tool.`)
    if (node.type === 'spreadsheet') {
      const operation = typeof data.operation === 'string' && data.operation ? data.operation : 'read_rows'
      if (!['read_rows', 'append_row'].includes(operation)) addConfigIssue(`Spreadsheet node '${node.id}' must read rows or append rows.`)
      if (!hasText('credentialId')) addConfigIssue(`Spreadsheet node '${node.id}' requires a Google Sheets connection.`)
      if (!hasText('spreadsheet')) addConfigIssue(`Spreadsheet node '${node.id}' requires the spreadsheet id or link.`)
      if (!hasText('range')) addConfigIssue(`Spreadsheet node '${node.id}' requires a range such as Sheet1!A1:F500.`)
      const values = data.values
      if (operation === 'append_row' && !((typeof values === 'string' && values.trim()) || (Array.isArray(values) && values.length))) addConfigIssue(`Spreadsheet node '${node.id}' requires the row values to append.`)
    }
    if (node.type === 'zendesk_ticket') {
      const operation = typeof data.operation === 'string' && data.operation ? data.operation : 'read_ticket'
      if (!['read_ticket', 'reply', 'internal_note', 'update_ticket'].includes(operation)) addConfigIssue(`Zendesk node '${node.id}' must read, reply, add an internal note or update a ticket.`)
      if (!hasText('credentialId')) addConfigIssue(`Zendesk node '${node.id}' requires a Zendesk connection.`)
      if (!hasText('subdomain')) addConfigIssue(`Zendesk node '${node.id}' requires your Zendesk subdomain.`)
      if (!hasText('ticketId') && typeof data.ticketId !== 'number') addConfigIssue(`Zendesk node '${node.id}' requires the ticket number.`)
      if ((operation === 'reply' || operation === 'internal_note') && !hasText('body')) addConfigIssue(`Zendesk node '${node.id}' requires the reply text.`)
    }
    if (node.type === 'freshdesk_ticket') {
      const operation = typeof data.operation === 'string' && data.operation ? data.operation : 'read_ticket'
      if (!['read_ticket', 'reply', 'internal_note', 'update_ticket'].includes(operation)) addConfigIssue(`Freshdesk node '${node.id}' must read, reply, add a private note or update a ticket.`)
      if (!hasText('credentialId')) addConfigIssue(`Freshdesk node '${node.id}' requires a Freshdesk connection.`)
      if (!hasText('domain')) addConfigIssue(`Freshdesk node '${node.id}' requires your Freshdesk domain.`)
      if (!hasText('ticketId') && typeof data.ticketId !== 'number') addConfigIssue(`Freshdesk node '${node.id}' requires the ticket number.`)
      if ((operation === 'reply' || operation === 'internal_note') && !hasText('body')) addConfigIssue(`Freshdesk node '${node.id}' requires the reply text.`)
    }
    if (node.type === 'helpscout_conversation') {
      const operation = typeof data.operation === 'string' && data.operation ? data.operation : 'read_conversation'
      if (!['read_conversation', 'reply', 'internal_note', 'update_conversation'].includes(operation)) addConfigIssue(`Help Scout node '${node.id}' must read, reply, add a private note or update a conversation.`)
      if (!hasText('credentialId')) addConfigIssue(`Help Scout node '${node.id}' requires a Help Scout connection.`)
      if (!hasText('conversationId') && typeof data.conversationId !== 'number') addConfigIssue(`Help Scout node '${node.id}' requires the conversation number.`)
      if ((operation === 'reply' || operation === 'internal_note') && !hasText('body')) addConfigIssue(`Help Scout node '${node.id}' requires the reply text.`)
    }
    if (node.type === 'calendar_event') {
      if (!hasText('credentialId')) addConfigIssue(`Calendar node '${node.id}' requires a Google Calendar connection.`)
      if (!hasText('title')) addConfigIssue(`Calendar node '${node.id}' requires the event title.`)
      if (!hasText('start') || !hasText('end')) addConfigIssue(`Calendar node '${node.id}' requires a start and an end time.`)
    }
    if (node.type === 'github') {
      const operation = typeof data.operation === 'string' && data.operation ? data.operation : 'read_pr_files'
      if (!['read_pr_files', 'comment_pr'].includes(operation)) addConfigIssue(`GitHub node '${node.id}' must read pull request files or comment on a pull request.`)
      if (!hasText('credentialId')) addConfigIssue(`GitHub node '${node.id}' requires a GitHub connection.`)
      if (!hasText('repository')) addConfigIssue(`GitHub node '${node.id}' requires the repository (owner/repo) or a pull request link.`)
      if (operation === 'comment_pr' && !hasText('body')) addConfigIssue(`GitHub node '${node.id}' requires the comment text.`)
    }
    if (node.type === 'custom_connector' && (!hasText('connectorId') || !hasText('operation'))) addConfigIssue(`Custom Connector node '${node.id}' requires a connector and operation.`)
    if (node.type === 'condition' && !hasText('condition')) addConfigIssue(`Condition node '${node.id}' requires an expression.`)
    if (node.type === 'router') {
      const routes = String(data.routes || 'primary,secondary').split(',').map(route => route.trim()).filter(Boolean)
      if (routes.length === 0) addConfigIssue(`Router '${String(data.label || node.id)}' needs at least one path. Open it and fill "Paths this step can take" (for example: paid,pending,refund).`)
      if (!routes.includes(String(data.defaultRoute || 'primary'))) addConfigIssue(`Router '${String(data.label || node.id)}': "Path to take when nothing matches" is '${String(data.defaultRoute || 'primary')}', which is not one of its paths (${routes.join(', ')}). Set it to one of those.`)
    }
    if (node.type === 'webhook_trigger' && data.checkPayload === true) {
      const schema = parseSchemaText(data.payloadSchema)
      if (schema.errors.length > 0) addConfigIssue(`Webhook trigger '${node.id}': ${schema.errors[0]}`)
      else if (schema.fields.length === 0) addConfigIssue(`Webhook trigger '${node.id}' is set to check calls but lists no fields.`)
    }
    if (node.type === 'convert' && data.operation === 'hmac' && !/\{\{[^}]+\}\}/.test(String(data.key ?? ''))) addConfigIssue(`Data Tools node '${node.id}' must get its secret key from an earlier step (for example {{previous.key}}), so the key is not saved inside the workflow.`)
    if (node.type === 'convert' && !['hash', 'hmac', 'xml_to_json', 'json_to_xml', 'date_format', 'date_add', 'date_diff', 'date_start_of'].includes(String(data.operation))) addConfigIssue(`Data Tools node '${node.id}' needs an operation.`)
    if (node.type === 'file' && !['create_text', 'from_base64', 'download', 'read_text', 'parse_csv', 'parse_json', 'to_csv', 'to_base64'].includes(String(data.operation))) addConfigIssue(`File node '${node.id}' needs an operation.`)
    if (node.type === 'file' && data.operation === 'download' && !hasText('url')) addConfigIssue(`File node '${node.id}' needs the address to download.`)
    if (node.type === 'respond_to_webhook') {
      const status = data.statusCode === undefined || data.statusCode === '' ? 200 : Number(data.statusCode)
      if (!Number.isInteger(status) || status < 200 || status > 599 || (status >= 300 && status < 400)) addConfigIssue(`Respond to Webhook node '${node.id}' needs a status code of 200-299, 400-499 or 500-599.`)
    }
    if (node.type === 'set_variable' && !hasText('variableName')) addConfigIssue(`Set Variable node '${node.id}' requires a variable name.`)
    if (node.type === 'formula' && !hasText('expression')) addConfigIssue(`Formula node '${node.id}' requires an expression.`)
    if (node.type === 'code' && !hasText('code')) addConfigIssue(`Safe Expression node '${node.id}' requires an expression.`)
    if (node.type === 'ai_agent' && !hasText('userMessage') && !hasText('prompt') && !hasText('knowledgeBaseId')) addConfigIssue(`AI Completion node '${node.id}' requires a user message.`)
    if (node.type === 'openai_completion' && !hasText('prompt')) addConfigIssue(`OpenAI Completion node '${node.id}' requires a prompt.`)
    if (node.type === 'rag_query' && !hasText('query')) addConfigIssue(`Knowledge Base Query node '${node.id}' requires a query.`)
    if (node.type === 'sub_workflow' && !hasText('workflowId')) addConfigIssue(`Sub-workflow node '${node.id}' requires a workflow to run.`)
    if (node.type === 'webhook_trigger' && !hasText('path')) addConfigIssue(`Webhook Trigger node '${node.id}' requires a path.`)
    if (node.type === 'form_trigger' && !hasText('path')) addConfigIssue(`Form Submission Trigger node '${node.id}' requires a public form path.`)
    if (node.type === 'webhook_trigger' || node.type === 'form_trigger') {
      const form = readFormConfig(data)
      if (form?.enabled) for (const problem of validateFormConfig(form)) addConfigIssue(`${node.type === 'form_trigger' ? 'Form Submission Trigger' : 'Webhook Trigger'} node '${node.id}' form: ${problem}.`)
    }
    if (node.type === 'aggregator' && !hasText('source')) addConfigIssue(`Aggregator node '${node.id}' requires a source expression.`)
    if (node.type === 'iterator' && !hasText('items')) addConfigIssue(`Iterator '${String(data.label || node.id)}' needs a list to go through. Open it and fill "List to go through" (for example: {{ fetch.body.orders }}).`)
    const forEach = readForEachSetting(data, node.type)
    if (forEach) {
      if (!FOR_EACH_ALLOWED_TYPES.has(node.type)) errors.push(`Node '${node.id}' (${node.type}) cannot run once per item. Remove "Run once per item" from it.`)
      else if (!/^\{\{[^{}]+\}\}$/.test(forEach.source)) addConfigIssue(`Node '${node.id}' runs once per item, so its list must be a reference such as {{ read.records }}.`)
      for (const key of ['forEachSkipWhen', 'forEachStopWhen'] as const) {
        const cond = data[key]
        if (typeof cond === 'string' && cond.trim().length > 500) addConfigIssue(`Node '${node.id}' has a ${key === 'forEachSkipWhen' ? 'skip' : 'stop'} condition that is too long (500 characters at most).`)
      }
      if (data.forEachMax !== undefined && data.forEachMax !== '' && !(Number.isFinite(Number(data.forEachMax)) && Number(data.forEachMax) >= 1)) addConfigIssue(`Node '${node.id}' needs "Most items" to be a number of at least 1.`)
    }
    if (node.type === 'delay' && (!Number.isFinite(Number(data.seconds)) || Number(data.seconds) < 0)) addConfigIssue(`Delay node '${node.id}' requires a non-negative duration in seconds.`)
  }

  // Check for duplicate node IDs
  const nodeIds = nodes.map(n => n.id)
  const seenIds = new Set<string>()
  for (const id of nodeIds) {
    if (seenIds.has(id)) {
      errors.push(`Duplicate node ID: '${id}'`)
    }
    seenIds.add(id)
  }

  const nodeIdSet = new Set(nodeIds)
  const edgeIds = new Set<string>()
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) errors.push(`Duplicate edge ID: '${edge.id}'`)
    edgeIds.add(edge.id)
  }

  // Validate all edge source/target IDs reference existing nodes
  for (const edge of edges) {
    if (!nodeIdSet.has(edge.source)) {
      errors.push(`Edge '${edge.id}' references non-existent source node '${edge.source}'`)
    }
    if (!nodeIdSet.has(edge.target)) {
      errors.push(`Edge '${edge.id}' references non-existent target node '${edge.target}'`)
    }
  }

  // Condition branches are explicit. Without a true/false handle the executor
  // cannot safely determine which downstream branch is active.
  for (const edge of edges) {
    const sourceNode = nodes.find((node) => node.id === edge.source)
    if (sourceNode?.type === 'condition' && edge.sourceHandle !== 'true' && edge.sourceHandle !== 'false') {
      errors.push(`Condition edge '${edge.id}' must declare sourceHandle=true or false`)
    }
    if (sourceNode?.type === 'router') {
      const routes = String(sourceNode.data.routes || 'primary,secondary').split(',').map(route => route.trim()).filter(Boolean)
      if (!edge.sourceHandle || !routes.includes(edge.sourceHandle)) {
        errors.push(`Router edge '${edge.id}' must use a configured route handle (${routes.join(', ')})`)
      }
    }
    // The rejected output is a reviewer decision, and only a Human Approval step makes one. The canvas
    // refuses such an edge at connect time; the same rule applies to everything the API saves.
    if (edge.sourceHandle === 'rejected' && sourceNode) {
      const portIssue = rejectedPortBlockReason(sourceNode.type)
      if (portIssue) errors.push(`Edge '${edge.id}' uses the rejected output, but ${portIssue.charAt(0).toLowerCase()}${portIssue.slice(1)} Connect it from a Human Approval step.`)
    }
  }

  // Trigger nodes (type === 'trigger') must have no incoming edges
  const isTriggerType = (type: string) => type === 'trigger' || type === 'webhook_trigger' || type === 'manual_trigger' || type === 'schedule_trigger' || type === 'event_trigger' || type === 'conversation_trigger' || NATIVE_TRIGGER_TYPES.has(type)
  const triggerNodes = nodes.filter(n => isTriggerType(n.type))
  const targetsOfEdges = new Set(edges.map(e => e.target))

  for (const trigger of triggerNodes) {
    if (targetsOfEdges.has(trigger.id)) {
      errors.push(`Trigger node '${trigger.id}' must not have incoming edges`)
    }
  }

  if (triggerNodes.length === 0) {
    warnings.push('Workflow has no trigger node; it can only be started manually')
  }

  // Every non-trigger node must have at least one incoming edge
  const nonTriggerNodes = nodes.filter(n => !isTriggerType(n.type))
  for (const node of nonTriggerNodes) {
    if (!targetsOfEdges.has(node.id)) {
      errors.push(`Node '${node.id}' (${node.type}) has no incoming edges and is unreachable`)
    }
  }

  // Check for cycles using three-color DFS
  const cycleErrors = validateNoCycles(nodes, edges)
  errors.push(...cycleErrors)

  // A template that reads a key a verified step does not produce is an error at save time.
  // Steps without a closed output schema (dynamic or unverified outputs) are never checked.
  const nodeById = new Map(nodes.map(n => [n.id, n]))
  for (const node of nodes) {
    for (const text of collectTemplateStrings(node.data)) {
      for (const ref of templateOutputReferences(text)) {
        const target = nodeById.get(ref.nodeId)
        if (!target) continue
        const keys = closedOutputKeysForNode(target)
        if (!keys || keys.has(ref.key)) continue
        errors.push(`Step '${node.id}' uses '{{${ref.expression}}}', but '${ref.nodeId}' has no output named '${ref.key}'.`)
      }
    }
  }

  // Check for nodes with no outgoing edges (dead ends) — warning only. Ending a workflow on an action (send a
  // message, reply to the webhook, ask for approval) or on a failure branch is normal, so only steps that exist to
  // shape data or choose a path are flagged: their result goes nowhere.
  const sourcesOfEdges = new Set(edges.map(e => e.source))
  const failureBranchTargets = new Set(edges.filter(e => e.sourceHandle === 'error' || e.sourceHandle === 'rejected').map(e => e.target))
  const resultOnlyTypes = new Set(['condition', 'router', 'merge', 'iterator', 'aggregator', 'formula', 'set_variable', 'transform', 'mapper', 'convert', 'code', 'javascript', 'python'])
  for (const node of nonTriggerNodes) {
    if (!sourcesOfEdges.has(node.id) && resultOnlyTypes.has(node.type) && !failureBranchTargets.has(node.id)) {
      warnings.push(`Node '${node.id}' has no outgoing edges — it is a dead end`)
    }
  }

  // A step that reads data from a step that does not run before it would get an empty value. A warning, not an
  // error, so workflows saved before this check keep running exactly as they did.
  const labelOf = (id: string) => String(nodes.find(n => n.id === id)?.data?.label || id)
  for (const problem of findMappingsToLaterSteps(nodes, edges)) {
    warnings.push(`Step '${labelOf(problem.nodeId)}' uses data from '${labelOf(problem.sourceId)}', which does not run before it, so the value will be empty. Connect them in order or choose a different source.`)
  }

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
  }
}

// Template roots that do not name a step. `nodes.<id>.<key>` names one explicitly.
const RESERVED_TEMPLATE_ROOTS = new Set(['trigger', 'vars', 'workflow', 'store', 'secrets', 'nodes'])

interface TemplateOutputReference { nodeId: string; key: string; expression: string }

// A key must end at the end of the expression, a dot, a bracket, a space or a pipe, so `my-key` is never read as `my`.
const KEY_END = '(?=$|[.\\[\\s|])'

function templateOutputReferences(text: string): TemplateOutputReference[] {
  const refs: TemplateOutputReference[] = []
  for (const match of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
    const expression = match[1]
    const nested = expression.match(new RegExp(`^nodes\\.([A-Za-z0-9_-]+)\\.([A-Za-z0-9_-]+)${KEY_END}`))
    if (nested) {
      refs.push({ nodeId: nested[1], key: nested[2], expression })
      continue
    }
    const direct = expression.match(new RegExp(`^([A-Za-z0-9_-]+)\\.([A-Za-z0-9_-]+)${KEY_END}`))
    if (!direct || RESERVED_TEMPLATE_ROOTS.has(direct[1])) continue
    refs.push({ nodeId: direct[1], key: direct[2], expression })
  }
  return refs
}

function collectTemplateStrings(value: unknown, depth = 0): string[] {
  if (depth > 20) return []
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(item => collectTemplateStrings(item, depth + 1))
  if (value && typeof value === 'object') return Object.values(value as Record<string, unknown>).flatMap(item => collectTemplateStrings(item, depth + 1))
  return []
}
