/**
 * Workflow side-effect classification — the single source of truth for
 * "what does this node do to the outside world".
 *
 * Every consumer that needs to reason about external impact (the AI draft
 * review endpoint, the AI generator's approval-node insertion, the run
 * gates added in the next increment, and eventually the marketplace's
 * manifest review) calls this module instead of keeping its own node-type
 * list. The list is exactly the problem: it drifts. A classification that
 * lives in one deterministic, dependency-free module can be pinned by
 * conformance tests against the real executor registry and connector
 * manifests (see 231-side-effect-classification.test.ts).
 *
 * Classification is deliberately pure and synchronous: no database, no LLM,
 * no environment reads. Input is untrusted (AI output or a user-edited
 * draft), so the callers zod-parse first; this module only inspects a few
 * well-typed fields and treats everything else as absent.
 *
 * Effects:
 *   'none'              — stays inside LaylaFlow (logic, storage, triggers)
 *   'external_read'     — calls out to a provider and brings data in
 *   'external_write'    — mutates state outside LaylaFlow (or could: any
 *                          HTTP call with a user-controlled URL/headers can
 *                          carry data out, so reads still require approval)
 *   'external_transfer' — sends workflow data to a third party without
 *                          mutating provider state (model providers, MCP)
 *
 * The payment surface is grounded in the real connector registry: hosts and
 * keys below were extracted from src/services/connectors/*.ts (stripe,
 * stripe_billing, paystack, paypal, razorpay, square, wise). Adding a
 * payment connector must extend FINANCIAL_CONNECTOR_KEYS / PAYMENT_API_HOSTS
 * — the conformance test fails when a registered financial connector is
 * missing from the list, so the gap cannot happen silently.
 */

import { WRITE_PREFIXES, isWriteOperationKey } from '@/lib/write-operations'

export type SideEffectEffect = 'none' | 'external_read' | 'external_write' | 'external_transfer'

export type SideEffectRiskTier = 'none' | 'low' | 'medium' | 'high' | 'critical'

export type SideEffectCategory =
  | 'message'
  | 'email'
  | 'payment'
  | 'provider_write'
  | 'destructive'
  | 'external_http'
  | 'ai_processing'
  | 'webhook_publish'

export interface NodeSideEffect {
  effect: SideEffectEffect
  riskTier: SideEffectRiskTier
  categories: SideEffectCategory[]
  /** Whether the generator must insert a human_approval node before this node. */
  requiresApproval: boolean
  /** Money movement (charges, refunds, payouts, transfers) — publish needs MFA step-up. */
  financial: boolean
  /** Provider-state deletion or an HTTP DELETE. */
  destructive: boolean
  /** One-line human explanation for review UIs. */
  summary: string
}

export interface MinimalWorkflowNode {
  id: string
  type: string
  data: Record<string, unknown>
}

// WRITE_PREFIXES / isWriteOperationKey live in a leaf module so the executor can import them
// without pulling in the executor registry (that import formed a cycle).
export { WRITE_PREFIXES, isWriteOperationKey }

/** Read-shaped operation keys (bring data in; never mutate provider state). */
const READ_PREFIXES = ['get_', 'list_', 'search_', 'fetch_', 'download_', 'find_'] as const

/** Connector registry keys that can move money. Kept in sync by the conformance test. */
export const FINANCIAL_CONNECTOR_KEYS: ReadonlySet<string> = new Set([
  'stripe', 'stripe_billing', 'paystack', 'paypal', 'razorpay', 'square', 'wise',
])

/**
 * Hosts of the financial connectors above (extracted from the connector
 * modules — never guessed). An http_request node pointed at one of these
 * hosts with a non-GET method is classified as a financial write and
 * demands MFA step-up before publish.
 */
export const PAYMENT_API_HOSTS: ReadonlySet<string> = new Set([
  'api.stripe.com',
  'api.paystack.co',
  'api-m.paypal.com',
  'api-m.sandbox.paypal.com',
  'api.razorpay.com',
  'connect.squareup.com',
  'connect.squareupsandbox.com',
  'api.wise.com',
])

/** Operation keys on financial connectors that actually move money. */
const MONEY_MOVEMENT_TERMS = ['charge', 'refund', 'payout', 'payment_intent', 'transfer', 'invoice_pay', 'capture'] as const

function isMoneyMovementOperation(operationKey: string): boolean {
  if (['charge_', 'refund_', 'pay_', 'transfer_'].some(prefix => operationKey.startsWith(prefix))) return true
  const normalized = operationKey.toLowerCase()
  return MONEY_MOVEMENT_TERMS.some(term => normalized.includes(term))
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

const NONE: SideEffectRiskTier = 'none'
const LOW: SideEffectRiskTier = 'low'
const MEDIUM: SideEffectRiskTier = 'medium'
const HIGH: SideEffectRiskTier = 'high'
const CRITICAL: SideEffectRiskTier = 'critical'

interface StaticProfile {
  effect: SideEffectEffect
  riskTier: SideEffectRiskTier
  categories: SideEffectCategory[]
  requiresApproval: boolean
  financial?: boolean
  destructive?: boolean
  summary: string
}

/**
 * Static classification for every registered node type. Types missing here
 * fail the conformance test, so a newly registered executor cannot ship
 * without a decision about its external impact.
 */
const NODE_PROFILES: Record<string, StaticProfile> = {
  // Triggers — ingress, no outbound effect.
  manual_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow by hand' },
  schedule_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow on a schedule' },
  conversation_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow from a customer message and records it in that customer\'s chat history' },
  event_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow on an internal integration event' },
  jarvis_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow from an authenticated LayPilot voice or chat command' },
  form_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow when a public form is submitted' },
  email_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow when an email arrives at its inbound address' },
  error_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow when another workflow in the organization fails' },
  whatsapp_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow when a WhatsApp message arrives' },
  payment_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow from a verified payment provider event' },
  rss_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Starts the workflow when a new item appears in a feed' },
  subworkflow_trigger: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Entry point for a workflow called by another workflow' },
  webhook_trigger: {
    effect: 'none', riskTier: LOW, categories: ['webhook_publish'], requiresApproval: false,
    summary: 'Publishes a public webhook endpoint that can start this workflow',
  },

  // Composition / logic — stays inside LaylaFlow.
  condition: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Branches the workflow' },
  set_variable: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Sets a workflow variable' },
  code: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Runs a restricted expression on workflow data' },
  javascript: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Runs sandboxed JavaScript on workflow data' },
  python: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Runs sandboxed Python on workflow data' },
  delay: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Pauses the workflow' },
  transform: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Transforms workflow data' },
  merge: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Merges parallel branches' },
  router: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Routes to named branches' },
  iterator: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Iterates over a list' },
  aggregator: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Aggregates a list' },
  formula: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Evaluates a formula' },
  data_compare: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Compares two in-memory datasets' },
  noop: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Passes its input through without doing anything' },
  // Read-only inspection: records what it sees for the run log. It never mutates state or calls out.
  debug: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Records its input for inspection only' },
  mapper: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Maps fields between nodes' },
  convert: { effect: 'none', riskTier: LOW, categories: [], requiresApproval: false, summary: 'Converts text, XML and dates in memory; no external call' },
  file: { effect: 'external_read', riskTier: LOW, categories: ['external_http'], requiresApproval: false, summary: 'Creates, converts and reads files; Download fetches a public address' },
  respond_to_webhook: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Sends the reply to the caller of the webhook' },
  data_store: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Reads or writes LaylaFlow data store records' },
  human_approval: { effect: 'none', riskTier: NONE, categories: [], requiresApproval: false, summary: 'Pauses for a human approval' },
  sub_workflow: {
    effect: 'none', riskTier: LOW, categories: [], requiresApproval: false,
    summary: 'Runs another workflow in this project — its side effects apply here too',
  },

  // AI — sends workflow data to an external model provider (egress without
  // provider-state mutation). Review-visible; not approval-gated (matching
  // the generator's established insertion behavior).
  openai_completion: { effect: 'external_transfer', riskTier: MEDIUM, categories: ['ai_processing'], requiresApproval: false, summary: 'Sends workflow data to the configured model provider' },
  format_social: { effect: 'external_transfer', riskTier: MEDIUM, categories: ['ai_processing'], requiresApproval: false, summary: 'Sends a master social draft to OpenAI for structured platform-specific formatting' },
  ai_agent: { effect: 'external_transfer', riskTier: MEDIUM, categories: ['ai_processing'], requiresApproval: false, summary: 'Runs an AI agent over workflow data and its allowed tools' },
  rag_query: { effect: 'external_transfer', riskTier: MEDIUM, categories: ['ai_processing'], requiresApproval: false, summary: 'Queries a knowledge base through the model provider' },
  mcp_tool: { effect: 'external_transfer', riskTier: MEDIUM, categories: ['external_http'], requiresApproval: false, summary: 'Calls an MCP tool server with workflow data' },

  // First-party integration nodes — provider writes by purpose.
  gmail_send: { effect: 'external_write', riskTier: HIGH, categories: ['email'], requiresApproval: true, summary: 'Sends an email through the project Gmail connection' },
  slack_message: { effect: 'external_write', riskTier: HIGH, categories: ['message'], requiresApproval: true, summary: 'Posts a Slack message' },
  whatsapp_message: { effect: 'external_write', riskTier: HIGH, categories: ['message'], requiresApproval: true, summary: 'Sends a paid WhatsApp/SMS message through the project Twilio connection' },
  spreadsheet: { effect: 'external_write', riskTier: HIGH, categories: ['provider_write'], requiresApproval: true, summary: 'Writes rows to a Google Sheets spreadsheet' },
  github: { effect: 'external_write', riskTier: HIGH, categories: ['provider_write'], requiresApproval: true, summary: 'Writes to a GitHub repository through the project connection' },
  calendar_event: { effect: 'external_write', riskTier: HIGH, categories: ['provider_write'], requiresApproval: true, summary: 'Creates events on a Google Calendar' },
  zendesk_ticket: { effect: 'external_write', riskTier: HIGH, categories: ['provider_write'], requiresApproval: true, summary: 'Creates or updates Zendesk tickets' },
  freshdesk_ticket: { effect: 'external_write', riskTier: HIGH, categories: ['provider_write'], requiresApproval: true, summary: 'Creates or updates Freshdesk tickets' },
  helpscout_conversation: { effect: 'external_write', riskTier: HIGH, categories: ['provider_write'], requiresApproval: true, summary: 'Creates or updates Help Scout conversations' },

  // Connector-driven nodes get refined per operation; the profile below is
  // the conservative default when no operation detail is available.
  custom_connector: { effect: 'external_write', riskTier: HIGH, categories: ['external_http'], requiresApproval: true, summary: 'Calls a published custom connector' },
  integration_action: { effect: 'external_write', riskTier: HIGH, categories: ['external_http'], requiresApproval: true, summary: 'Runs an app action from the connector registry' },

  // http_request is method- and URL-aware — never classified statically.
}

/**
 * Classify an http_request node from its method and URL. Every method is
 * approval-gated (even a GET can exfiltrate workflow data through query
 * strings — established behavior of the generator).
 */
export function classifyHttpSideEffect(method: unknown, url: unknown): NodeSideEffect {
  const rawMethod = typeof method === 'string' ? method.trim().toUpperCase() : ''
  // Missing or junk method: classify as a write — the conservative reading.
  const effectiveMethod = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(rawMethod) ? rawMethod : 'POST'
  const host = safeHost(typeof url === 'string' ? url : '')
  const financial = effectiveMethod !== 'GET' && effectiveMethod !== 'HEAD' && PAYMENT_API_HOSTS.has(host)
  const destructive = effectiveMethod === 'DELETE'
  const categories: SideEffectCategory[] = ['external_http']
  if (financial) categories.push('payment')
  if (destructive) categories.push('destructive')

  let effect: SideEffectEffect = 'external_write'
  let riskTier: SideEffectRiskTier = HIGH
  let summary = `Makes an outbound ${effectiveMethod} request to a caller-supplied URL`
  if (effectiveMethod === 'GET' || effectiveMethod === 'HEAD') {
    effect = 'external_read'
    riskTier = MEDIUM
    summary = `Fetches data with ${effectiveMethod} from a caller-supplied URL`
  } else if (destructive) {
    riskTier = CRITICAL
    summary = 'Deletes data at a caller-supplied URL'
  }
  if (financial) {
    riskTier = CRITICAL
    effect = 'external_write'
    summary = `Calls the payment provider ${host} — money-movement risk`
  }
  return {
    effect,
    riskTier,
    categories,
    requiresApproval: true,
    financial,
    destructive,
    summary,
  }
}

/**
 * Classify one registry/custom connector operation. `description` is the
 * manifest or custom-connector operation description — Track 2 pinned the
 * 'Writes data — put a Human Approval step before this.' hint convention on
 * mutator ops, so the classifier honors it as a signal and the conformance
 * test asserts the two agree.
 */
export function classifyConnectorOperation(
  integrationKey: string,
  operationKey: string,
  description?: unknown,
): NodeSideEffect {
  const op = String(operationKey || '').toLowerCase()
  const desc = typeof description === 'string' ? description.toLowerCase() : ''
  const financialConnector = FINANCIAL_CONNECTOR_KEYS.has(integrationKey)

  const readShaped = READ_PREFIXES.some(prefix => op.startsWith(prefix)) || desc.startsWith('get ') || desc.startsWith('list ') || desc.startsWith('search ')
  const writeShaped = isWriteOperationKey(op) || desc.includes('writes data')
  const destructive = op.includes('delete') || op.includes('remove') || desc.includes('deletes data')
  const money = financialConnector && writeShaped && isMoneyMovementOperation(op)

  if (destructive) {
    return {
      effect: 'external_write', riskTier: CRITICAL,
      categories: financialConnector ? ['external_http', 'payment', 'destructive'] : ['external_http', 'destructive'],
      requiresApproval: true, financial: financialConnector && money, destructive: true,
      summary: `Deletes provider data through ${integrationKey} (${operationKey})`,
    }
  }
  if (writeShaped) {
    const financial = financialConnector && money
    return {
      effect: 'external_write', riskTier: financial ? CRITICAL : HIGH,
      categories: financial ? ['external_http', 'payment'] : ['external_http'],
      requiresApproval: true, financial, destructive: false,
      summary: financial
        ? `Moves money through ${integrationKey} (${operationKey})`
        : `Writes provider data through ${integrationKey} (${operationKey})`,
    }
  }
  if (readShaped) {
    return {
      effect: 'external_read', riskTier: LOW, categories: ['external_http'],
      requiresApproval: false, financial: false, destructive: false,
      summary: `Reads data from ${integrationKey} (${operationKey})`,
    }
  }
  // Unknown shape: a connector op we cannot prove is read-only is treated as
  // a write — the conservative reading.
  return {
    effect: 'external_write', riskTier: HIGH, categories: ['external_http'],
    requiresApproval: true, financial: false, destructive: false,
    summary: `Runs ${integrationKey} operation ${operationKey} (unverified shape — treated as a write)`,
  }
}

const HTTP_REQUEST_TYPE = 'http_request'
const CUSTOM_CONNECTOR_TYPE = 'custom_connector'
const INTEGRATION_ACTION_TYPE = 'integration_action'

/**
 * Classify a single workflow node. Pure; `data` is the (already
 * schema-validated) node data record. Unknown node types classify as
 * external writes — the conservative reading for anything a caller lets
 * through.
 */
export function classifyNodeSideEffect(node: MinimalWorkflowNode): NodeSideEffect {
  if (node.type === HTTP_REQUEST_TYPE) {
    return classifyHttpSideEffect(node.data?.method, node.data?.url)
  }
  if (node.type === INTEGRATION_ACTION_TYPE) {
    const base = NODE_PROFILES[INTEGRATION_ACTION_TYPE]
    const integration = String(node.data?.integration || '')
    const operation = String(node.data?.operation || '')
    if (!integration || !operation) {
      return {
        effect: base.effect, riskTier: base.riskTier, categories: [...base.categories],
        requiresApproval: base.requiresApproval, financial: false, destructive: false,
        summary: 'Runs an app action from the connector registry (integration or operation not selected)',
      }
    }
    return classifyConnectorOperation(integration, operation)
  }
  if (node.type === CUSTOM_CONNECTOR_TYPE) {
    const base = NODE_PROFILES[CUSTOM_CONNECTOR_TYPE]
    const operation = String(node.data?.operation || '')
    if (!operation) {
      return {
        effect: base.effect, riskTier: base.riskTier, categories: [...base.categories],
        requiresApproval: base.requiresApproval, financial: false, destructive: false,
        summary: 'Calls a published custom connector (operation not selected)',
      }
    }
    // Custom connectors are org-owned; their operations carry an optional
    // method + description. Without the connector row this stays a
    // conservative write — the review layer refines it with the row.
    const method = String(node.data?.method || 'POST')
    const refined = classifyHttpSideEffect(method, 'https://custom-connector.invalid')
    return { ...refined, summary: `Calls a published custom connector operation (${operation})` }
  }
  const profile = NODE_PROFILES[node.type]
  if (!profile) {
    return {
      effect: 'external_write', riskTier: HIGH, categories: ['external_http'],
      requiresApproval: true, financial: false, destructive: false,
      summary: `Unrecognized node type ${node.type} — treated as a write until classified`,
    }
  }
  return {
    effect: profile.effect,
    riskTier: profile.riskTier,
    categories: [...profile.categories],
    requiresApproval: profile.requiresApproval,
    financial: profile.financial ?? false,
    destructive: profile.destructive ?? false,
    summary: profile.summary,
  }
}

export interface MinimalEdge {
  id: string
  source: string
  target: string
  sourceHandle?: string
}

/**
 * Whether the node's external effect is guarded by an explicit approved
 * output from a human approval node. Rejected, unlabelled legacy, and mixed
 * incoming paths never count as authorization. Partial guarding does not count.
 */
export function isApprovalGuarded(
  nodes: MinimalWorkflowNode[],
  edges: MinimalEdge[],
  nodeId: string,
): boolean {
  const incoming = edges.filter(edge => edge.target === nodeId)
  if (incoming.length === 0) return false
  const nodeTypes = new Map(nodes.map(node => [node.id, node.type]))
  return incoming.every(edge => nodeTypes.get(edge.source) === 'human_approval' && edge.sourceHandle === 'approved')
}

/**
 * Node types that have a deliberate classification: a static profile or one of the data-driven types
 * (http_request, integration_action, custom_connector). Pure on purpose: this file is imported by the canvas
 * in the browser, so it must not import the server connector or executor registries. The audits that compare
 * this list with those registries live in workflow-side-effects-audit.ts.
 */
export function classifiedNodeTypes(): string[] {
  return [...Object.keys(NODE_PROFILES), HTTP_REQUEST_TYPE, INTEGRATION_ACTION_TYPE, CUSTOM_CONNECTOR_TYPE]
}
