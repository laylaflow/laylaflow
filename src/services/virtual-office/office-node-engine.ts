// ===== Virtual Office — node engine =====
//
// The Office Node Studio graph: typed workflow nodes (trigger_webhook /
// agent / http / action), directed connections between them, and the
// per-node RunStepTrace written while a run walks the graph. Every node
// binds to a pre-built desk by desk_code, so the graph and the 2D floor
// share the same state: desk statuses, hallway packets, tool-call trails
// and Office Activity all come from the same writes the standard pipeline
// makes (the desk stages in office-runs are reused, not duplicated).
//
// Runs: when an org has a graph, trigger fires walk it node by node;
// a `human_approval` action pauses the run (WAITING_APPROVAL) and routes
// the payload to DESK-05 (Executive). decideApproval resumes the walk via
// resumeOfficeGraphRun. Without a graph, callers fall back to the fixed
// pipeline in office-runs.

import { withSpan } from '@/lib/otlp-exporter'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { isIP } from 'node:net'
import { randomBytes } from 'node:crypto'
import { safeFetch } from '@/lib/safe-fetch'
import { UnsafeUrlError } from '@/lib/url-safety'
import { resolveWorkflowTemplates } from '@/services/workflow-template'
import { safeEval } from '@/services/safe-evaluator'
import { integrationActionExecutor } from '@/services/node-executors/integration-action'
import logger from '@/lib/logger'
import { readRawBodyWithLimit, RequestBodyTooLargeError } from '@/services/http-utils'
import { runDeskAgentOnModel } from './desk-agent-runner'
import { listDeskNoteTargets, markMessagesRead, readUnreadForStep, sendDeskNotes } from './office-desk-inbox'
import { extractDeskNotes } from './office-desk-inbox-rules'
import { openRunContext, openStepData, sealRunContext, sealRunJob, sealStepData, stepAgentId } from './office-run-data'
import { consultKnowledge, recallSharedMemory } from './desk-knowledge'
import { appStepNeedsApproval, stationsForDesk } from './desk-agent-model'
import { attachRunToIntakeEvent, claimIntakeEvent, intakeEventKey, releaseIntakeEvent, secretsMatch } from './office-intake-guard'
import { approvalHash, checkApprovedForDispatch, checkDecision, recipientOf, recordDecision, requestApproval, twoPersonStep, type ApprovalRecord } from './office-approval'
import { readApprovalSettings } from './office-approval-alerts'
import { limitIntakeClient, limitIntakeOffice } from './office-intake-limits'
import { nextCronOccurrence, validateCron } from '@/services/cron'
import { isCredentiallessEventTrigger, isEventTriggerIntegration } from '@/services/event-triggers/types'
import { officeRunDispatch, publishOfficeRun } from './office-run-queue'
import { canRerunWithoutRisk, NOT_INTERRUPTED_MESSAGE, RESUME_CONFIRM_MESSAGE } from './office-resume-safety'
import {
  OFFICE_SAMPLE_WEBHOOK_PAYLOAD,
  type ActionNodeConfig,
  type AppActionConfig,
  type AgentNodeConfig,
  type AIEmployee,
  type HttpNodeConfig,
  type OfficeDesk,
  type OfficeNodeConnection,
  type OfficeRun,
  type OfficeWorkflowNode,
  type RunStepTrace,
  type TriggerWebhookConfig,
  type TriggerScheduleConfig,
  type TriggerEventConfig,
  type WorkflowNodeType,
} from '@/lib/office-types'
import {
  AGENT_SELECT_FULL,
  mapAIEmployee,
} from './floor-store'
import {
  type DeskBlocker,
  type StartOfficeRunInput,
  OfficeRunError,
  assertDesksSeated,
  assertOfficeRunAllowed,
  claimFailedRun,
  claimWaitingApproval,
  createOfficeRun,
  loadFloorDesks,
  loadOfficeRunById,
  recordEvent,
  rejectOfficeRun,
  runApprovalPause,
  runDispatchStage,
  setDeskStatus,
  setRunStatus,
  startOfficeRun,
} from './office-runs'

// Re-exported for the API routes' error mapping.
export { OfficeRunError } from './office-runs'

const DESK_CODE_RE = /^DESK-[0-9]{2,4}$/
const NODE_TYPES: readonly WorkflowNodeType[] = ['trigger_webhook', 'trigger_schedule', 'trigger_event', 'agent', 'http', 'action']
const isTriggerType = (type: WorkflowNodeType) => type === 'trigger_webhook' || type === 'trigger_schedule' || type === 'trigger_event'
const ACTION_KINDS: readonly ActionNodeConfig['actionKind'][] = ['human_approval', 'send_message', 'update_record', 'transform_data', 'app_action']
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
const MAX_STEPS_PER_RUN = 25

/** The shared address every office used to get. It cannot say which organization a request is for. */
export const LEGACY_INTAKE_PATH = '/api/webhooks/office/intake'
const INTAKE_PATH_RE = /^\/api\/webhooks\/office\/intake\/[A-Za-z0-9_-]{16,120}$/

/** A private, unguessable intake address for one organization's webhook trigger. */
export function newIntakePath(): string {
  return `${LEGACY_INTAKE_PATH}/${randomBytes(18).toString('base64url')}`
}

const trimPath = (path: string) => path.replace(/\/+$/, '')

/**
 * The webhook triggers of every organization: who owns which address. A request for one private address asks for
 * only the rows on that address, so a public call does not read every tenant's triggers. The old shared address
 * is also held by rows that never stored a path, so it (and callers that need every owner) reads them all.
 */
export async function loadWebhookTriggers(onlyPath?: string): Promise<Row[]> {
  let query = supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .select('id,org_id,type,label,desk_code,pos_x,pos_y,config')
    .eq('type', 'trigger_webhook')
  if (onlyPath && onlyPath !== LEGACY_INTAKE_PATH) query = query.eq('config->>endpointPath', onlyPath)
  const { data, error } = await query
  if (error) throw error
  return (data as Row[] | null) || []
}

const triggerPath = (row: Row) => trimPath(String(((row.config && typeof row.config === 'object' ? row.config : {}) as Row).endpointPath || '')) || LEGACY_INTAKE_PATH

/** An address belongs to one organization. Refuse one another organization already uses. */
async function assertIntakePathFree(orgId: string, path: string, exceptNodeId?: string): Promise<void> {
  const rows = await loadWebhookTriggers()
  const taken = rows.some(row => String(row.org_id) !== orgId && String(row.id) !== exceptNodeId && triggerPath(row) === trimPath(path))
  if (taken) throw new OfficeRunError('conflict', 'That webhook address is already in use. Choose a different one, or leave it empty to get a private one.')
}

function isBlockedOfficeHttpHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host === 'metadata.google.internal' || host === 'metadata') return true
  const version = isIP(host)
  if (version === 6) return true
  if (version !== 4) return false
  const octets = host.split('.').map(Number)
  if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return true
  const [a, b, d] = octets
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168)) || (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0 && d === 113)
}

const HTTP_RESPONSE_PREVIEW_BYTES = 2000

/** Read at most `max` characters of a response without pulling a huge body into memory. */
async function readBoundedText(response: Response, max: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return (await response.text()).slice(0, max)
  const chunks: Uint8Array[] = []
  let total = 0
  while (total < max * 4) {
    const { done, value } = await reader.read()
    if (done || !value) break
    chunks.push(value)
    total += value.byteLength
  }
  await reader.cancel().catch(() => undefined)
  return Buffer.concat(chunks).toString('utf8').slice(0, max)
}

/**
 * The Office HTTP step's request, with timeout and retries. It goes through safeFetch: the host is
 * resolved once, every address must be public and the request goes to that exact address, so a name
 * that later points at an internal address (DNS rebinding) or a redirect cannot reach the private
 * network. Redirects are not followed; a 3xx is reported as the answer.
 */
export async function sendOfficeHttpRequest(
  config: Pick<HttpNodeConfig, 'url' | 'method' | 'headers' | 'timeoutMs' | 'maxRetries'>,
  body: string | undefined,
): Promise<{ ok: true; attempt: number; status: number; body: string } | { ok: false; error: string }> {
  let lastError = 'The HTTP request failed.'
  for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
    try {
      const response = await safeFetch(config.url, {
        method: config.method,
        headers: { 'content-type': 'application/json', ...config.headers },
        body: config.method === 'GET' || body === undefined ? undefined : body,
        signal: AbortSignal.timeout(config.timeoutMs),
      }, { allowHttp: true })
      const text = await readBoundedText(response, HTTP_RESPONSE_PREVIEW_BYTES)
      if (!response.ok) {
        lastError = `HTTP response ${response.status}: ${text || response.statusText}`.slice(0, 2000)
        // Retry transient server failures and rate limits; fail fast on
        // permanent client errors (and redirects) so a misconfigured request is not repeated.
        if (response.status < 500 && response.status !== 429) break
        continue
      }
      return { ok: true, attempt: attempt + 1, status: response.status, body: text }
    } catch (requestError) {
      lastError = requestError instanceof Error ? requestError.message : String(requestError)
      // A refused address will be refused again: do not retry it.
      if (requestError instanceof UnsafeUrlError) break
    }
  }
  return { ok: false, error: lastError }
}

// ─── Row mappers ─────────────────────────────────────────

type Row = Record<string, unknown>

export function mapNode(row: Row): OfficeWorkflowNode {
  return {
    id: String(row.id),
    type: (NODE_TYPES.includes(row.type as WorkflowNodeType) ? row.type : 'agent') as WorkflowNodeType,
    label: String(row.label || ''),
    deskId: row.desk_code ? String(row.desk_code) : undefined,
    position: { x: Number(row.pos_x ?? 0), y: Number(row.pos_y ?? 0) },
    config: (row.config && typeof row.config === 'object' ? row.config : {}) as OfficeWorkflowNode['config'],
  }
}

export function mapConnection(row: Row): OfficeNodeConnection {
  return {
    id: String(row.id),
    sourceNodeId: String(row.source_node_id),
    targetNodeId: String(row.target_node_id),
    sourceDeskId: row.source_desk_code ? String(row.source_desk_code) : undefined,
    targetDeskId: row.target_desk_code ? String(row.target_desk_code) : undefined,
    label: row.label ? String(row.label) : undefined,
    condition: row.condition ? String(row.condition) : undefined,
    handoffNote: row.handoff_note ? String(row.handoff_note) : undefined,
  }
}

export function mapStep(row: Row): RunStepTrace {
  return {
    stepId: String(row.id),
    runId: String(row.run_id),
    nodeId: String(row.node_id ?? ''),
    nodeType: (NODE_TYPES.includes(row.node_type as WorkflowNodeType) ? row.node_type : 'agent') as WorkflowNodeType,
    deskId: row.desk_code ? String(row.desk_code) : undefined,
    status: (['PENDING', 'RUNNING', 'PAUSED_APPROVAL', 'COMPLETED', 'FAILED'] as const).includes(row.status as 'PENDING')
      ? (row.status as RunStepTrace['status'])
      : 'PENDING',
    input: openStepData('input', row.input) ?? {},
    output: openStepData('output', row.output) ?? {},
    error: String(row.error || '') || undefined,
    startedAt: String(row.started_at ?? ''),
    completedAt: row.completed_at ? String(row.completed_at) : undefined,
  }
}

// ─── Default graph seed (idempotent — one graph per office) ──

interface GraphNodeSeed {
  type: WorkflowNodeType
  label: string
  deskCode?: string
  posX: number
  posY: number
  config: OfficeWorkflowNode['config']
}

/**
 * The seeded graph matches the spec's sample pipeline:
 * Trigger Webhook → Agent (DESK-01) → Agent (DESK-02) → HTTP →
 * Agent (DESK-03) → Human Approval (DESK-05) → Dispatch (DESK-04).
 */
const OFFICE_GRAPH_SEEDS: readonly GraphNodeSeed[] = Object.freeze([
  {
    type: 'trigger_webhook',
    label: 'Trigger Webhook — Office Intake',
    posX: 20, posY: 20,
    config: { endpointPath: '/api/webhooks/office/intake', method: 'POST', samplePayload: OFFICE_SAMPLE_WEBHOOK_PAYLOAD } as TriggerWebhookConfig,
  },
  {
    type: 'agent',
    label: 'Agent — Front Desk Triage',
    deskCode: 'DESK-01',
    posX: 20, posY: 130,
    config: { deskId: 'DESK-01', agentId: null, useSharedMemory: true, maxTurns: 3 } as AgentNodeConfig,
  },
  {
    type: 'agent',
    label: 'Agent — Lead & Ops Researcher',
    deskCode: 'DESK-02',
    posX: 20, posY: 240,
    config: { deskId: 'DESK-02', agentId: null, useSharedMemory: true, maxTurns: 4 } as AgentNodeConfig,
  },
  {
    type: 'action',
    label: 'Action — Enrich lead context',
    deskCode: 'DESK-02',
    posX: 20, posY: 350,
    config: {
      actionKind: 'transform_data',
      targetDeskId: 'DESK-02',
      payloadMapping: {
        leadName: '{{trigger.lead.name}}',
        leadEmail: '{{trigger.lead.email}}',
        leadCompany: '{{trigger.lead.company}}',
        leadSource: '{{trigger.lead.source}}',
        leadMessage: '{{trigger.lead.message}}',
        subject: '{{subject}}',
      },
    } as ActionNodeConfig,
  },
  {
    type: 'agent',
    label: 'Agent — Content & Draft Specialist',
    deskCode: 'DESK-03',
    posX: 20, posY: 460,
    config: { deskId: 'DESK-03', agentId: null, useSharedMemory: true, maxTurns: 4 } as AgentNodeConfig,
  },
  {
    type: 'action',
    label: 'Action — Human Approval (Executive)',
    deskCode: 'DESK-05',
    posX: 20, posY: 570,
    config: { actionKind: 'human_approval', targetDeskId: 'DESK-05', payloadMapping: { subject: 'subject', draftSummary: 'draft_summary' } } as ActionNodeConfig,
  },
  {
    type: 'action',
    label: 'Action — Dispatch approved reply via Gmail',
    deskCode: 'DESK-04',
    posX: 20, posY: 680,
    config: {
      actionKind: 'send_message',
      targetDeskId: 'DESK-04',
      payloadMapping: { draftSummary: 'draftSummary', subject: 'subject' },
      app: {
        integration: 'gmail',
        operation: 'send_email',
        credentialId: '',
        input: {
          to: '{{trigger.lead.email}}',
          subject: '{{subject}}',
          body: '{{draftSummary}}',
        },
      },
    } as ActionNodeConfig,
  },
])

export async function ensureOfficeGraph(orgId: string): Promise<void> {
  const { count, error } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId)
  if (error) throw error
  if ((count ?? 0) > 0) return

  const inserted: Array<{ id: string; index: number }> = []
  for (let index = 0; index < OFFICE_GRAPH_SEEDS.length; index++) {
    const seed = OFFICE_GRAPH_SEEDS[index]
    const { data, error: insertError } = await supabaseAdmin
      .from(TABLES.office_workflow_nodes)
      .insert({
        org_id: orgId,
        type: seed.type,
        label: seed.label,
        desk_code: seed.deskCode ?? '',
        pos_x: seed.posX,
        pos_y: seed.posY,
        config: seed.type === 'trigger_webhook' ? { ...seed.config, endpointPath: newIntakePath() } : seed.config,
      })
      .select('id')
      .single()
    if (insertError || !data) throw insertError || new Error('Could not seed the office graph')
    inserted.push({ id: String(data.id), index })
  }

  const connectionRows = [] as Array<Record<string, unknown>>
  for (let index = 0; index < inserted.length - 1; index++) {
    const source = inserted[index]
    const target = inserted[index + 1]
    connectionRows.push({
      org_id: orgId,
      source_node_id: source.id,
      target_node_id: target.id,
      source_desk_code: OFFICE_GRAPH_SEEDS[source.index].deskCode ?? '',
      target_desk_code: OFFICE_GRAPH_SEEDS[target.index].deskCode ?? '',
      label: '',
      condition: '',
    })
  }
  if (connectionRows.length) {
    const { error: connectError } = await supabaseAdmin
      .from(TABLES.office_node_connections)
      .insert(connectionRows)
    if (connectError) throw connectError
  }
}

// ─── Graph read ──────────────────────────────────────────

export interface OfficeGraph {
  nodes: OfficeWorkflowNode[]
  connections: OfficeNodeConnection[]
}

/** Read the org's graph. Missing tables (0186 not applied) degrade to an empty graph. */
export async function readOfficeGraph(orgId: string): Promise<OfficeGraph> {
  try {
    const [nodesResult, connectionsResult] = await Promise.all([
      supabaseAdmin.from(TABLES.office_workflow_nodes).select('id,org_id,type,label,desk_code,pos_x,pos_y,config').eq('org_id', orgId).order('created_at'),
      supabaseAdmin.from(TABLES.office_node_connections).select('id,org_id,source_node_id,target_node_id,source_desk_code,target_desk_code,label,condition,handoff_note,created_at').eq('org_id', orgId).order('created_at'),
    ])
    if (nodesResult.error) throw nodesResult.error
    if (connectionsResult.error) throw connectionsResult.error
    return {
      nodes: ((nodesResult.data as Row[] | null) || []).map(mapNode),
      connections: ((connectionsResult.data as Row[] | null) || []).map(mapConnection),
    }
  } catch (graphError) {
    logger.warn({ orgId, err: graphError instanceof Error ? graphError.message : String(graphError) }, 'Office graph read degraded (apply migration 0186)')
    return { nodes: [], connections: [] }
  }
}

// ─── Graph mutations (Office Node Studio) ────────────────

function sanitizeStringRecord(raw: unknown, maxEntries: number): Record<string, string> {
  const result: Record<string, string> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result
  for (const [key, value] of Object.entries(raw as Row).slice(0, maxEntries)) {
    result[String(key).slice(0, 80)] = String(value ?? '').slice(0, 1000)
  }
  return result
}

/** Validate + normalize a node config for its type (throws OfficeRunError('invalid')). */
function normalizeNodeConfig(type: WorkflowNodeType, raw: unknown): OfficeWorkflowNode['config'] {
  const source = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Row
  if (type === 'trigger_webhook') {
    // The shared default (or nothing) means "give me my own address"; anything else must be a private address under the intake.
    const requested = trimPath(String(source.endpointPath || ''))
    const endpointPath = !requested || requested === LEGACY_INTAKE_PATH ? newIntakePath() : requested
    if (!INTAKE_PATH_RE.test(endpointPath)) {
      throw new OfficeRunError('invalid', `The webhook address must look like ${LEGACY_INTAKE_PATH}/ followed by a private code of 16 or more letters and numbers. Leave it empty to get one.`)
    }
    return {
      endpointPath,
      method: 'POST',
      secretHeader: source.secretHeader ? String(source.secretHeader).slice(0, 160) : undefined,
      samplePayload: sanitizeStringRecord(source.samplePayload, 20),
    } satisfies TriggerWebhookConfig
  }
  if (type === 'trigger_schedule') {
    const cron = String(source.cron || '').trim().replace(/\s+/g, ' ')
    if (!validateCron(cron)) {
      throw new OfficeRunError('invalid', 'The schedule needs a valid 5-field cron expression, e.g. "0 9 * * 1-5" (minute hour day month weekday).')
    }
    const timezone = String(source.timezone || 'UTC').trim()
    try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }) } catch {
      throw new OfficeRunError('invalid', `"${timezone.slice(0, 60)}" is not a known time zone. Use a name like Africa/Lagos or UTC.`)
    }
    return { cron, timezone } satisfies TriggerScheduleConfig
  }
  if (type === 'trigger_event') {
    const integration = String(source.integration || '').trim()
    if (!isEventTriggerIntegration(integration)) {
      throw new OfficeRunError('invalid', 'Choose the app whose new events should start this trigger.')
    }
    // A half-set-up trigger can be saved (the Studio marks it); it polls nothing until the connection and settings are complete.
    const credentialId = String(source.credentialId || '').trim().slice(0, 80)
    const config = (source.config && typeof source.config === 'object' && !Array.isArray(source.config) ? source.config : {}) as Record<string, unknown>
    if (JSON.stringify(config).length > 4000) throw new OfficeRunError('invalid', 'The trigger settings are too large.')
    const interval = Number(source.pollIntervalSeconds ?? 300)
    return {
      integration,
      credentialId: isCredentiallessEventTrigger(integration) ? '' : credentialId,
      config,
      pollIntervalSeconds: Number.isFinite(interval) ? Math.min(86_400, Math.max(60, Math.trunc(interval))) : 300,
    } satisfies TriggerEventConfig
  }
  if (type === 'agent') {
    const deskId = String(source.deskId || '').trim()
    if (!DESK_CODE_RE.test(deskId)) {
      throw new OfficeRunError('invalid', 'An agent node must target a pre-built desk by code (e.g. "DESK-01").')
    }
    const maxTurnsRaw = Number(source.maxTurns ?? 3)
    return {
      deskId,
      agentId: typeof source.agentId === 'string' ? source.agentId : null,
      useSharedMemory: source.useSharedMemory !== false,
      maxTurns: Number.isFinite(maxTurnsRaw) ? Math.min(Math.max(Math.round(maxTurnsRaw), 1), 25) : 3,
    } satisfies AgentNodeConfig
  }
  if (type === 'http') {
    const method = HTTP_METHODS.includes(String(source.method || 'POST') as 'GET') ? (String(source.method || 'POST') as HttpNodeConfig['method']) : 'POST'
    const url = String(source.url || '').trim().slice(0, 1000)
    if (url) {
      let parsed: URL
      try { parsed = new URL(url) } catch { throw new OfficeRunError('invalid', 'The HTTP node URL must be a valid http:// or https:// URL.') }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new OfficeRunError('invalid', 'The HTTP node URL must use http:// or https://.')
      if (parsed.username || parsed.password) throw new OfficeRunError('invalid', 'The HTTP node URL must not contain embedded credentials.')
      if (isBlockedOfficeHttpHost(parsed.hostname)) throw new OfficeRunError('invalid', 'Office HTTP nodes cannot target localhost, private, link-local, reserved, or internal host addresses. Use a public integration hostname.')
    }
    const timeoutRaw = Number(source.timeoutMs ?? 10_000)
    const retriesRaw = Number(source.maxRetries ?? 2)
    return {
      method,
      url,
      headers: sanitizeStringRecord(source.headers, 20),
      bodyTemplate: source.bodyTemplate ? String(source.bodyTemplate).slice(0, 8000) : undefined,
      timeoutMs: Number.isFinite(timeoutRaw) ? Math.min(Math.max(Math.round(timeoutRaw), 1_000), 60_000) : 10_000,
      maxRetries: Number.isFinite(retriesRaw) ? Math.min(Math.max(Math.round(retriesRaw), 0), 5) : 2,
    } satisfies HttpNodeConfig
  }
  const actionKind = String(source.actionKind || '')
  if (!(ACTION_KINDS as readonly string[]).includes(actionKind)) {
    throw new OfficeRunError('invalid', 'The action kind must be one of: human_approval, send_message, update_record, transform_data, app_action.')
  }
  const targetDeskId = String(source.targetDeskId || '').trim()
  if (targetDeskId && !DESK_CODE_RE.test(targetDeskId)) {
    throw new OfficeRunError('invalid', 'The action target desk must be a desk code (e.g. "DESK-05").')
  }
  return {
    actionKind: actionKind as ActionNodeConfig['actionKind'],
    targetDeskId: targetDeskId || undefined,
    connectorId: source.connectorId ? String(source.connectorId).slice(0, 80) : undefined,
    payloadMapping: sanitizeStringRecord(source.payloadMapping, 20),
    app: sanitizeAppConfig(source.app, actionKind === 'app_action'),
  } satisfies ActionNodeConfig
}

const APP_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i

/** The app a step really runs. Required for app_action; optional elsewhere so a half-built step can still be saved. */
function sanitizeAppConfig(raw: unknown, required: boolean): AppActionConfig | undefined {
  const source = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Row
  const integration = String(source.integration || '').trim()
  const operation = String(source.operation || '').trim()
  const credentialId = String(source.credentialId || '').trim()
  if (!integration && !operation && !credentialId) {
    if (required) throw new OfficeRunError('invalid', 'An app step needs an app, an action and a saved connection.')
    return undefined
  }
  if (!APP_KEY_RE.test(integration) || !APP_KEY_RE.test(operation)) {
    throw new OfficeRunError('invalid', 'Choose the app and the action this step should run.')
  }
  if (credentialId.length > 80) throw new OfficeRunError('invalid', 'The connection id is not valid.')
  return { integration, operation, credentialId, input: sanitizeStringRecord(source.input, 40) }
}

async function assertDeskCodesExist(orgId: string, codes: string[]): Promise<void> {
  const unique = [...new Set(codes.filter(Boolean))]
  if (!unique.length) return
  const desks = await loadFloorDesks(orgId)
  const known = new Set(desks.map(desk => desk.deskCode))
  const missing = unique.filter(code => !known.has(code))
  if (missing.length) {
    throw new OfficeRunError('invalid', `Unknown desk code(s): ${missing.join(', ')}. Bind the node to a desk that exists on the floor.`)
  }
}

export interface CreateNodeInput {
  type: WorkflowNodeType
  label?: string
  deskCode?: string
  position?: { x: number; y: number }
  config?: unknown
}

export async function createNode(orgId: string, input: CreateNodeInput): Promise<OfficeWorkflowNode> {
  const type = NODE_TYPES.includes(input.type) ? input.type : null
  if (!type) throw new OfficeRunError('invalid', 'Node type must be trigger_webhook, trigger_schedule, trigger_event, agent, http or action.')
  const config = normalizeNodeConfig(type, input.config ?? {})
  if (type === 'trigger_webhook') await assertIntakePathFree(orgId, (config as TriggerWebhookConfig).endpointPath)
  const deskCode = input.deskCode && DESK_CODE_RE.test(input.deskCode) ? input.deskCode : ('deskId' in config && typeof config.deskId === 'string' ? config.deskId : '')
  await assertDeskCodesExist(orgId, deskCode ? [deskCode] : [])
  const label = (input.label || defaultNodeLabel(type, config)).slice(0, 160)
  const position = {
    x: Number.isFinite(input.position?.x) ? Math.max(0, Math.round(input.position!.x)) : 20,
    y: Number.isFinite(input.position?.y) ? Math.max(0, Math.round(input.position!.y)) : 20,
  }
  const { data, error } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .insert({ org_id: orgId, type, label, desk_code: deskCode, pos_x: position.x, pos_y: position.y, config })
    .select('id,org_id,type,label,desk_code,pos_x,pos_y,config')
    .single()
  if (error || !data) throw new OfficeRunError('conflict', 'Could not create the node.')
  return mapNode(data as Row)
}

function defaultNodeLabel(type: WorkflowNodeType, config: OfficeWorkflowNode['config']): string {
  if (type === 'trigger_webhook') return 'Trigger Webhook'
  if (type === 'trigger_schedule') return 'Trigger Schedule'
  if (type === 'trigger_event') return `Trigger — new ${(config as TriggerEventConfig).integration || 'app'} event`
  if (type === 'http') return 'HTTP Request'
  if (type === 'agent') return `Agent — ${(config as AgentNodeConfig).deskId || 'Desk'}`
  return `Action — ${(config as ActionNodeConfig).actionKind || 'send_message'}`
}

export interface UpdateNodeInput {
  label?: string
  deskCode?: string | null
  position?: { x: number; y: number }
  config?: unknown
}

export async function updateNode(orgId: string, nodeId: string, patch: UpdateNodeInput): Promise<OfficeWorkflowNode> {
  const { data: existing } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .select('id,org_id,type,label,desk_code,pos_x,pos_y,config')
    .eq('id', nodeId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (!existing) throw new OfficeRunError('not_found', 'That node does not exist in this office.')
  const type = String(existing.type) as WorkflowNodeType

  const update: Record<string, unknown> = {}
  if (typeof patch.label === 'string' && patch.label.trim()) update.label = patch.label.trim().slice(0, 160)
  if (patch.position && Number.isFinite(patch.position.x) && Number.isFinite(patch.position.y)) {
    update.pos_x = Math.max(0, Math.round(patch.position.x))
    update.pos_y = Math.max(0, Math.round(patch.position.y))
  }
  if (patch.config !== undefined) {
    const config = normalizeNodeConfig(type, patch.config)
    if (type === 'trigger_webhook') await assertIntakePathFree(orgId, (config as TriggerWebhookConfig).endpointPath, nodeId)
    update.config = config
    if ('deskId' in config && typeof config.deskId === 'string') update.desk_code = config.deskId
    if (type === 'action' && (config as ActionNodeConfig).targetDeskId) update.desk_code = (config as ActionNodeConfig).targetDeskId!
    if ((isTriggerType(type) || type === 'http') && patch.deskCode === null) update.desk_code = ''
  }
  if (patch.deskCode !== undefined && patch.deskCode !== null && DESK_CODE_RE.test(patch.deskCode)) {
    update.desk_code = patch.deskCode
  }
  if (update.desk_code) await assertDeskCodesExist(orgId, [String(update.desk_code)])
  if (!Object.keys(update).length) throw new OfficeRunError('invalid', 'Nothing to update on that node.')

  const { data, error } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .update(update)
    .eq('id', nodeId)
    .eq('org_id', orgId)
    .select('id,org_id,type,label,desk_code,pos_x,pos_y,config')
    .single()
  if (error || !data) throw new OfficeRunError('conflict', 'Could not update the node.')
  return mapNode(data as Row)
}

export async function deleteNode(orgId: string, nodeId: string): Promise<void> {
  const { data: existing } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .select('id')
    .eq('id', nodeId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (!existing) throw new OfficeRunError('not_found', 'That node does not exist in this office.')
  const { error } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .delete()
    .eq('id', nodeId)
    .eq('org_id', orgId)
  if (error) throw new OfficeRunError('conflict', 'Could not delete the node.')
}

export interface CreateConnectionInput {
  sourceNodeId: string
  targetNodeId: string
  label?: string
  condition?: string
  handoffNote?: string
}

export async function createConnection(orgId: string, input: CreateConnectionInput): Promise<OfficeNodeConnection> {
  if (!input.sourceNodeId || !input.targetNodeId) throw new OfficeRunError('invalid', 'A connection needs a source and a target node.')
  if (input.sourceNodeId === input.targetNodeId) throw new OfficeRunError('invalid', 'A node cannot connect to itself.')
  const { data: nodes } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .select('id,desk_code')
    .eq('org_id', orgId)
  const known = new Map(((nodes as Row[] | null) || []).map(row => [String(row.id), String(row.desk_code || '')]))
  if (!known.has(input.sourceNodeId) || !known.has(input.targetNodeId)) {
    throw new OfficeRunError('invalid', 'Both connection endpoints must be nodes in this office.')
  }
  // No duplicate edges between the same pair.
  const { data: existingEdges } = await supabaseAdmin
    .from(TABLES.office_node_connections)
    .select('id,source_node_id,target_node_id')
    .eq('org_id', orgId)
  const duplicate = ((existingEdges as Row[] | null) || []).some(row =>
    String(row.source_node_id) === input.sourceNodeId && String(row.target_node_id) === input.targetNodeId)
  if (duplicate) throw new OfficeRunError('conflict', 'Those two nodes are already connected.')

  const { data, error } = await supabaseAdmin
    .from(TABLES.office_node_connections)
    .insert({
      org_id: orgId,
      source_node_id: input.sourceNodeId,
      target_node_id: input.targetNodeId,
      source_desk_code: known.get(input.sourceNodeId) ?? '',
      target_desk_code: known.get(input.targetNodeId) ?? '',
      label: (input.label || '').slice(0, 160),
      condition: (input.condition || '').slice(0, 300),
      handoff_note: (input.handoffNote || '').trim().slice(0, 500),
    })
    .select('id,org_id,source_node_id,target_node_id,source_desk_code,target_desk_code,label,condition,handoff_note,created_at')
    .single()
  if (error || !data) throw new OfficeRunError('conflict', 'Could not create the connection.')
  return mapConnection(data as Row)
}

export async function deleteConnection(orgId: string, connectionId: string): Promise<void> {
  const { data: existing } = await supabaseAdmin
    .from(TABLES.office_node_connections)
    .select('id')
    .eq('id', connectionId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (!existing) throw new OfficeRunError('not_found', 'That connection does not exist in this office.')
  const { error } = await supabaseAdmin
    .from(TABLES.office_node_connections)
    .delete()
    .eq('id', connectionId)
    .eq('org_id', orgId)
  if (error) throw new OfficeRunError('conflict', 'Could not delete the connection.')
}

// ─── Run step traces ─────────────────────────────────────

async function insertStep(orgId: string, input: {
  runId: string
  nodeId: string
  nodeType: WorkflowNodeType
  deskCode?: string
  status: RunStepTrace['status']
  stepInput: unknown
}): Promise<string> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.office_run_steps)
    .insert({
      org_id: orgId,
      run_id: input.runId,
      node_id: input.nodeId,
      node_type: input.nodeType,
      desk_code: input.deskCode ?? '',
      status: input.status,
      input: sealStepData('input', (input.stepInput && typeof input.stepInput === 'object' ? input.stepInput : { value: input.stepInput ?? null }) as Row),
    })
    .select('id')
    .single()
  if (error || !data) throw new OfficeRunError('conflict', 'Could not record the run step.')
  return String(data.id)
}

async function completeStep(orgId: string, stepId: string, patch: Partial<{ status: RunStepTrace['status']; output: unknown; error: string }>): Promise<void> {
  const update: Record<string, unknown> = { completed_at: new Date().toISOString() }
  if (patch.status) update.status = patch.status
  if (patch.output !== undefined) {
    const output = (patch.output && typeof patch.output === 'object' ? patch.output : { value: patch.output }) as Row
    update.output = sealStepData('output', output)
    const agentId = stepAgentId(output)
    if (agentId) update.agent_id = agentId
  }
  if (patch.error !== undefined) update.error = String(patch.error).slice(0, 2000)
  const { error } = await supabaseAdmin
    .from(TABLES.office_run_steps)
    .update(update)
    .eq('id', stepId)
    .eq('org_id', orgId)
  if (error) logger.error({ orgId, stepId, error }, 'Failed to update the run step')
}

export async function listRunSteps(orgId: string, runId: string, limit = 100): Promise<RunStepTrace[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.office_run_steps)
    .select('id,org_id,run_id,node_id,node_type,desk_code,status,input,output,error,started_at,completed_at')
    .eq('org_id', orgId)
    .eq('run_id', runId)
    .order('started_at')
    .limit(Math.min(Math.max(limit, 1), 200))
  if (error) throw error
  return ((data as Row[] | null) || []).map(mapStep)
}

export async function listDeskSteps(orgId: string, deskCode: string, limit = 20): Promise<RunStepTrace[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.office_run_steps)
    .select('id,org_id,run_id,node_id,node_type,desk_code,status,input,output,error,started_at,completed_at')
    .eq('org_id', orgId)
    .eq('desk_code', deskCode)
    .order('started_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 100))
  if (error) throw error
  return ((data as Row[] | null) || []).map(mapStep)
}

/** True when a run has graph steps (i.e. it was executed by the node engine). */
export async function runHasSteps(orgId: string, runId: string): Promise<boolean> {
  const { count, error } = await supabaseAdmin
    .from(TABLES.office_run_steps)
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId)
    .eq('run_id', runId)
  if (error) return false
  return (count ?? 0) > 0
}

// ─── Graph execution ─────────────────────────────────────

interface WalkContext {
  subject: string
  draftSummary: string
  visited: Set<string>
  stepCount: number
  /** Whether the executive edited the draft before approving (resume path). */
  edited: boolean
  /** What the trigger carried, readable in steps as {{trigger.field}}. */
  trigger: Row
  /** Each finished step's output by node id, readable as {{steps.NODE_ID.field}}. */
  steps: Record<string, unknown>
  /** The executive approval this run is waiting on or was given: what was approved, by whom, and until when. */
  approval?: ApprovalRecord
  /** App steps the executive approved to run as proposed (an approval-required tool). */
  approvedNodes?: Set<string>
  /** Hand-off notes by receiving node: the desk that left it and what it said. */
  handoffs?: Record<string, { fromNodeId: string; fromLabel: string; note: string }>
}

const MAX_CONTEXT_BYTES = 200_000

/** Save the run's working data so a pause or a restart does not lose it. */
async function persistRunContext(orgId: string, runId: string, ctx: WalkContext): Promise<void> {
  let context: Row = { trigger: ctx.trigger, steps: ctx.steps, ...(ctx.handoffs ? { handoffs: ctx.handoffs } : {}), ...(ctx.approval ? { approval: ctx.approval } : {}) }
  if (JSON.stringify(context).length > MAX_CONTEXT_BYTES) context = { trigger: ctx.trigger, steps: {}, truncated: true, ...(ctx.approval ? { approval: ctx.approval } : {}) }
  const { error } = await supabaseAdmin.from(TABLES.virtual_office_runs).update({ context: sealRunContext(context) }).eq('id', runId).eq('org_id', orgId)
  if (error) logger.error({ orgId, runId, error }, 'Failed to save office run context')
}

function readHandoffs(saved: Row): WalkContext['handoffs'] {
  return saved.handoffs && typeof saved.handoffs === 'object' ? saved.handoffs as WalkContext['handoffs'] : undefined
}

function templateContext(ctx: WalkContext): Row {
  // The shared template resolver maps {{trigger.*}} through triggerData.
  // Keep trigger as an alias for graph conditions evaluated by safeEval.
  return { subject: ctx.subject, draftSummary: ctx.draftSummary, trigger: ctx.trigger, triggerData: ctx.trigger, steps: ctx.steps }
}

/** Run one real app operation with the step's saved connection. Never reports success it did not get. */
async function runAppStep(
  orgId: string,
  runId: string,
  app: AppActionConfig,
  ctx: WalkContext,
): Promise<{ ok: true; output: Row } | { ok: false; message: string }> {
  if (!app.credentialId) return { ok: false, message: 'This step has no saved connection. Choose one in Office Node Studio. Nothing was sent.' }
  // The connection decides the project; it must belong to this organization.
  const { data: credential } = await supabaseAdmin
    .from(TABLES.credentials)
    .select('id, project_id, projects!inner(org_id)')
    .eq('id', app.credentialId)
    .eq('projects.org_id', orgId)
    .maybeSingle()
  if (!credential) return { ok: false, message: 'The saved connection for this step was not found in your organization. Choose it again. Nothing was sent.' }
  const input = resolveWorkflowTemplates(app.input, templateContext(ctx))
  const result = await integrationActionExecutor.execute({
    node: { id: `office-${runId}`, type: 'integration_action', data: { integration: app.integration, operation: app.operation, credentialId: app.credentialId, input } },
    context: templateContext(ctx),
    orgId,
    projectId: String((credential as Row).project_id),
    executionId: runId,
    signal: AbortSignal.timeout(60_000),
  } as Parameters<typeof integrationActionExecutor.execute>[0])
  if (result.error) return { ok: false, message: `${app.integration} ${app.operation} failed: ${result.error.message}`.slice(0, 2000) }
  return { ok: true, output: (result.output && typeof result.output === 'object' ? result.output : {}) as Row }
}

type WalkOutcome = 'paused' | 'done' | 'failed'

/** Mark a step FAILED, flip its desk to ERROR and fail the run. */
/** The failure policy of the step being run for each run (a run walks one step at a time). */
const activeFailurePolicies = new Map<string, { stepId: string; node: OfficeWorkflowNode; ctx: WalkContext }>()

export function readFailurePolicy(config: unknown): 'stop' | 'continue' | 'human' {
  const value = config && typeof config === 'object' ? (config as Row).onError : undefined
  return value === 'continue' || value === 'human' ? value : 'stop'
}

async function failStepAndRun(
  orgId: string,
  runId: string,
  stepId: string,
  desk: OfficeDesk | null,
  message: string,
  output?: Row,
): Promise<WalkOutcome> {
  const active = activeFailurePolicies.get(runId)
  const policy = active && active.stepId === stepId ? readFailurePolicy(active.node.config) : 'stop'
  if (active && policy === 'continue') {
    // Carry on without this step: later steps see {failed, error} where its output would be.
    active.ctx.steps[active.node.id] = { ...(output ?? {}), failed: true, error: message }
    await completeStep(orgId, stepId, { status: 'FAILED', error: message, output: active.ctx.steps[active.node.id] as Row })
    if (desk) await setDeskStatus(orgId, desk.id, 'IDLE')
    await recordEvent(orgId, { runId, deskId: desk?.id ?? null, deskCode: desk?.deskCode ?? '', event: 'stage_failed', message: `${message} The run carries on without this step.`, payload: { stepId, onError: 'continue' }, toolCalls: [{ tool: 'step.failed', summary: message.slice(0, 300), status: 'error' }] })
    await persistRunContext(orgId, runId, active.ctx)
    return 'done'
  }
  if (active && policy === 'human') {
    // Ask a person: approve = try this step again, reject = stop the run.
    const proposal = `${desk?.deskCode ?? 'A desk'} failed: ${message}\nApprove to try this step again, or reject to stop the run.`
    active.ctx.approval = requestApproval({ runId, subject: active.ctx.subject, draftSummary: proposal, recipient: recipientOf(active.ctx.trigger), nodeId: active.node.id, now: new Date() })
    await persistRunContext(orgId, runId, active.ctx)
    await completeStep(orgId, stepId, { status: 'PAUSED_APPROVAL', error: message, output: { gate: 'failure_review', error: message, proposal, originalDraft: active.ctx.draftSummary, ...(output ?? {}) } })
    if (desk) await setDeskStatus(orgId, desk.id, 'WAITING_APPROVAL')
    await setRunStatus(orgId, runId, { status: 'waiting_approval', draft_summary: proposal.slice(0, 8000) })
    await recordEvent(orgId, { runId, deskId: desk?.id ?? null, deskCode: desk?.deskCode ?? '', event: 'approval_requested', message: `${desk?.deskCode ?? 'A desk'} failed and is waiting for a person to decide.`, payload: { draftSummary: proposal, gate: 'failure_review', stepId } })
    return 'paused'
  }
  await completeStep(orgId, stepId, { status: 'FAILED', error: message, ...(output ? { output } : {}) })
  if (desk) await setDeskStatus(orgId, desk.id, 'ERROR')
  await setRunStatus(orgId, runId, { status: 'failed', error: message.slice(0, 2000), finished_at: new Date().toISOString() })
  await recordEvent(orgId, {
    runId,
    deskId: desk?.id ?? null,
    deskCode: desk?.deskCode ?? '',
    event: 'run_failed',
    message,
    payload: { stepId, deskCode: desk?.deskCode ?? '' },
  })
  return 'failed'
}

async function executeNode(
  orgId: string,
  runId: string,
  userId: string | null,
  node: OfficeWorkflowNode,
  byCode: Map<string, OfficeDesk>,
  agentsById: Map<string, AIEmployee>,
  ctx: WalkContext,
): Promise<WalkOutcome> {
  ctx.stepCount += 1
  if (ctx.stepCount > MAX_STEPS_PER_RUN) {
    const stepId = await insertStep(orgId, { runId, nodeId: node.id, nodeType: node.type, deskCode: node.deskId, status: 'RUNNING', stepInput: { subject: ctx.subject } })
    return failStepAndRun(orgId, runId, stepId, null, `The graph exceeded ${MAX_STEPS_PER_RUN} steps — check for a cycle in the connections.`)
  }

  const stepId = await insertStep(orgId, { runId, nodeId: node.id, nodeType: node.type, deskCode: node.deskId, status: 'RUNNING', stepInput: { subject: ctx.subject, label: node.label } })
  if (node.type === 'agent' || node.type === 'http' || node.type === 'action') activeFailurePolicies.set(runId, { stepId, node, ctx })

  // Trigger Webhook: intake received — the packet enters at Reception.
  if (node.type === 'trigger_schedule') {
    const config = node.config as TriggerScheduleConfig
    await completeStep(orgId, stepId, { status: 'COMPLETED', output: { received: true, cron: config.cron, timezone: config.timezone, triggerKind: 'schedule' } })
    await persistRunContext(orgId, runId, ctx)
    return 'done'
  }
  if (node.type === 'trigger_event') {
    const config = node.config as TriggerEventConfig
    await completeStep(orgId, stepId, { status: 'COMPLETED', output: { received: true, integration: config.integration, triggerKind: 'event' } })
    await persistRunContext(orgId, runId, ctx)
    return 'done'
  }
  if (node.type === 'trigger_webhook') {
    const config = node.config as TriggerWebhookConfig
    await completeStep(orgId, stepId, { status: 'COMPLETED', output: { received: true, endpointPath: config.endpointPath, triggerKind: 'webhook' } })
    await persistRunContext(orgId, runId, ctx)
    return 'done'
  }

  // Agent: run the desk stage of the bound desk.
  if (node.type === 'agent') {
    const config = node.config as AgentNodeConfig
    const desk = byCode.get(config.deskId)
    if (!desk) return failStepAndRun(orgId, runId, stepId, null, `${config.deskId} is missing from the floor. Re-apply migration 0184.`)
    if (!desk.assignedAgentId) {
      return failStepAndRun(orgId, runId, stepId, desk, `${desk.deskCode} (${desk.roleTitle}) is an OPEN_SEAT — assign an AI Employee to this desk, then run again.`)
    }
    const seated = agentsById.get(desk.assignedAgentId)
    if (!seated) return failStepAndRun(orgId, runId, stepId, desk, `${desk.deskCode}: the seated AI Employee could not be loaded. Re-assign the desk and run again.`)
    await setDeskStatus(orgId, desk.id, 'WORKING')
    await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_started', message: `${desk.deskCode} (${seated.name}) working on “${ctx.subject}”.`, toolCalls: [] })
    // A hand-off narrows the input: this desk gets the note and only what the handing-off desk produced.
    const handoff = ctx.handoffs?.[node.id]
    const handedOver = handoff ? ctx.steps[handoff.fromNodeId] : undefined
    const previous = (handoff && handedOver ? [handedOver] : Object.values(ctx.steps))
      .filter((out): out is Row => Boolean(out) && typeof out === 'object' && (
        typeof (out as Row).response === 'string' || (out as Row).actionKind === 'transform_data'
      ))
      .map(out => ({
        label: `${String(out.agentName ?? (out.actionKind === 'transform_data' ? 'Lead context enrichment' : 'an earlier desk'))} (${String(out.desk ?? 'desk')})`,
        output: out,
      }))
    const lookup = await consultKnowledge({ orgId, runId, stepKey: `${node.id}:${ctx.stepCount}`, desk: { id: desk.id, deskCode: desk.deskCode }, query: `${ctx.subject}\n${typeof ctx.trigger.message === 'string' ? ctx.trigger.message : ''}`.trim(), stations: stationsForDesk(seated.allowedTools, desk.roleSlot) })
    if (config.useSharedMemory) {
      const memory = await recallSharedMemory(orgId, ctx.subject)
      lookup.notes.push(...memory.notes)
      lookup.toolCalls.push(...memory.toolCalls)
    }
    // Notes an owner or admin left in this desk's inbox. They are marked read only after the step succeeds.
    const inbox = await readUnreadForStep(orgId, desk.deskCode)
    // The desks this one may leave a note for: the targets of its own connections.
    const noteTargets = await listDeskNoteTargets(orgId, desk.deskCode)
    const result = await runDeskAgentOnModel({
      orgId, runId, stepKey: `${node.id}:${ctx.stepCount}`, agentModel: seated.model, agentId: seated.id, useTools: true,
      roleTitle: desk.roleTitle, agentName: seated.name, agentPrompt: seated.systemPrompt ?? '',
      subject: ctx.subject, trigger: ctx.trigger, previous, knowledge: lookup.notes, handoffNote: handoff ? { from: handoff.fromLabel, note: handoff.note } : undefined,
      deskMessages: inbox.length > 0 ? inbox.map(message => ({ from: message.fromDeskCode ? `desk ${message.fromDeskCode}` : 'a team member', body: message.body })) : undefined,
      noteTargets: noteTargets.length > 0 ? noteTargets : undefined,
    })
    if (!result.ok) {
      await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_failed', message: result.message, toolCalls: [{ tool: 'model.generate', summary: result.message.slice(0, 300), status: 'error' }] })
      return failStepAndRun(orgId, runId, stepId, desk, `${desk.deskCode} (${seated.name}) could not run: ${result.message}`, { desk: config.deskId, agentId: seated.id, agentName: seated.name })
    }
    // Notes the desk wrote for connected desks are taken out of its answer and delivered; they never travel on as the answer.
    const extracted = extractDeskNotes(result.response)
    const noteOutcomes = await sendDeskNotes(orgId, desk.deskCode, extracted.notes)
    const answerText = extracted.answer || (noteOutcomes.some(outcome => outcome.sent) ? `Left a note for ${noteOutcomes.filter(outcome => outcome.sent).map(outcome => outcome.toDeskCode).join(', ')}.` : result.response)
    const output: Row = { desk: config.deskId, agentId: desk.assignedAgentId, agentName: seated.name, response: answerText, model: result.model, provider: result.provider, tokens: result.tokens, ...(result.fallbackUsed ? { fallbackUsed: true } : {}), ...(result.toolsUsed ? { toolsUsed: result.toolsUsed, proposalsCreated: result.proposalsCreated ?? 0 } : {}), useSharedMemory: config.useSharedMemory, maxTurns: config.maxTurns }
    ctx.steps[node.id] = output
    ctx.draftSummary = answerText
    await markMessagesRead(orgId, inbox.map(message => message.id), runId)
    await setDeskStatus(orgId, desk.id, 'IDLE')
    await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_completed', message: `${desk.deskCode} (${seated.name}) finished and passed its answer on.`, payload: { deskCode: desk.deskCode, model: result.model, tokens: result.tokens, draftSummary: answerText.slice(0, 2000) }, toolCalls: [
      ...lookup.toolCalls,
      { tool: 'model.generate', summary: `Ran ${result.model} (${result.provider}) · ${result.tokens} tokens.`, status: 'ok' },
      ...noteOutcomes.map(outcome => ({ tool: 'desk.note', summary: outcome.sent ? `Left a note for ${outcome.toDeskCode}.` : `A note for ${outcome.toDeskCode} was not sent: ${outcome.reason}.`, status: outcome.sent ? 'ok' as const : 'error' as const })),
    ] })
    if (config.deskId === 'DESK-01') await setRunStatus(orgId, runId, { current_stage: 'research' })
    else if (config.deskId === 'DESK-02') await setRunStatus(orgId, runId, { current_stage: 'draft' })
    else if (config.deskId === 'DESK-03') await setRunStatus(orgId, runId, { current_stage: 'approval', draft_summary: answerText.slice(0, 8000) })
    await completeStep(orgId, stepId, { status: 'COMPLETED', output })
    await persistRunContext(orgId, runId, ctx)
    return 'done'
  }

  // HTTP: real request with timeout + retries; logged in the step trace.
  if (node.type === 'http') {
    const config = node.config as HttpNodeConfig
    if (!config.url) {
      const desk = node.deskId ? byCode.get(node.deskId) ?? null : null
      return failStepAndRun(orgId, runId, stepId, desk, 'HTTP node is not configured: add a public HTTP(S) URL in Office Node Studio or replace this node with a built-in action. No request was sent.')
    }
    const maskedHeaders: Record<string, string> = {}
    for (const [key, value] of Object.entries(config.headers)) maskedHeaders[key] = /^authorization$|^x-api-key$/i.test(key) ? '***' : value
    const body = config.bodyTemplate ? config.bodyTemplate.replaceAll('{{subject}}', ctx.subject).slice(0, 8000) : undefined
    const sent = await sendOfficeHttpRequest(config, body)
    if (sent.ok) {
      await completeStep(orgId, stepId, { status: 'COMPLETED', output: { attempt: sent.attempt, status: sent.status, ok: true, body: sent.body, requestHeaders: maskedHeaders } })
      return 'done'
    }
    const lastError = sent.error
    const desk = node.deskId ? byCode.get(node.deskId) ?? null : null
    return failStepAndRun(orgId, runId, stepId, desk, `HTTP ${config.method} ${config.url} failed after ${config.maxRetries + 1} attempt(s): ${lastError}`)
  }

  // Action: deterministic operations.
  const config = node.config as ActionNodeConfig
  if (config.actionKind === 'human_approval') {
    const desk04 = byCode.get('DESK-04')
    if (!desk04) return failStepAndRun(orgId, runId, stepId, null, 'DESK-04 (Execution & Dispatch) is missing from the floor — the approval pause needs it.')
    // Lock the approval to exactly what the executive will see: this run, subject, message and recipient.
    ctx.approval = requestApproval({ runId, nodeId: node.id, subject: ctx.subject, draftSummary: ctx.draftSummary, recipient: recipientOf(ctx.trigger), now: new Date() })
    await persistRunContext(orgId, runId, ctx)
    await completeStep(orgId, stepId, { status: 'PAUSED_APPROVAL', output: { routedTo: config.targetDeskId || 'DESK-05', payloadMapping: config.payloadMapping, draftSummary: ctx.draftSummary, contentHash: ctx.approval.contentHash, expiresAt: ctx.approval.expiresAt } })
    await runApprovalPause(orgId, runId, desk04, ctx.draftSummary || `Draft for “${ctx.subject}”.`)
    return 'paused'
  }

  const targetCode = config.targetDeskId || 'DESK-04'
  const desk = byCode.get(targetCode)
  if (!desk) return failStepAndRun(orgId, runId, stepId, null, `${targetCode} is missing from the floor. Re-apply migration 0184.`)
  if (config.actionKind === 'send_message' || config.actionKind === 'update_record' || config.actionKind === 'app_action') {
    // These steps do real work in a connected app. A step with no app is never reported as done.
    if (!config.app) {
      return failStepAndRun(orgId, runId, stepId, desk, `This "${config.actionKind === 'send_message' ? 'Send message' : config.actionKind === 'update_record' ? 'Update record' : 'App'}" step has no app yet. Open it in Office Node Studio and choose the app, the action and a saved connection. Nothing was sent or changed.`)
    }
    const tool = `${config.app.integration}.${config.app.operation}`
    // The seated agent's "approval required" list is enforced: those tools never run without a human decision.
    // The executive approves the exact input shown; a changed input is refused and nothing runs.
    const actor = desk.assignedAgentId ? agentsById.get(desk.assignedAgentId) : undefined
    if (actor && appStepNeedsApproval(actor.approvalRequiredTools, { actionKind: config.actionKind, integration: config.app.integration, operation: config.app.operation })) {
      const proposal = `${actor.name} wants to run ${tool} for “${ctx.subject}”. Input: ${JSON.stringify(resolveWorkflowTemplates(config.app.input, templateContext(ctx))).slice(0, 1500)}`
      const subject = { runId, subject: ctx.subject, draftSummary: proposal, recipient: recipientOf(ctx.trigger) }
      if (!ctx.approvedNodes?.has(node.id)) {
        ctx.approval = requestApproval({ ...subject, nodeId: node.id, now: new Date() })
        await persistRunContext(orgId, runId, ctx)
        await completeStep(orgId, stepId, { status: 'PAUSED_APPROVAL', output: { gate: 'tool_approval', tool, agent: actor.name, proposal, originalDraft: ctx.draftSummary, contentHash: ctx.approval.contentHash, expiresAt: ctx.approval.expiresAt } })
        await setDeskStatus(orgId, desk.id, 'WAITING_APPROVAL')
        await setRunStatus(orgId, runId, { status: 'waiting_approval', draft_summary: proposal.slice(0, 8000) })
        await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'approval_requested', message: `${desk.deskCode} paused: ${tool} is on ${actor.name}'s approval-required list. Nothing was sent or changed.`, payload: { draftSummary: proposal, tool, gate: 'tool_approval' } })
        return 'paused'
      }
      if (ctx.approval?.approvedHash !== approvalHash(subject)) {
        const message = `The input of ${tool} no longer matches what the executive approved, so it was not run. Start the run again.`
        await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_failed', message, toolCalls: [{ tool, summary: message, status: 'error' }], payload: { blocked: 'changed' } })
        return failStepAndRun(orgId, runId, stepId, desk, message)
      }
    }
    // A step that sends a message may only send exactly what the executive approved.
    if (config.actionKind === 'send_message' && !ctx.approvedNodes?.has(node.id)) {
      const gate = checkApprovedForDispatch(ctx.approval, { runId, subject: ctx.subject, draftSummary: ctx.draftSummary, recipient: recipientOf(ctx.trigger) })
      if (!gate.ok) {
        await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_failed', message: gate.message, toolCalls: [{ tool, summary: gate.message.slice(0, 300), status: 'error' }], payload: { blocked: gate.reason } })
        return failStepAndRun(orgId, runId, stepId, desk, gate.message)
      }
    }
    await setDeskStatus(orgId, desk.id, 'WORKING')
    await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_started', message: `${desk.deskCode} running ${tool} for “${ctx.subject}”.`, toolCalls: [] })
    const outcome = await runAppStep(orgId, runId, config.app, ctx)
    if (!outcome.ok) {
      await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_failed', message: outcome.message, toolCalls: [{ tool, summary: outcome.message.slice(0, 300), status: 'error' }] })
      return failStepAndRun(orgId, runId, stepId, desk, outcome.message)
    }
    // Gmail must confirm the message it sent. "No error" is not proof: without a message id nothing is reported as sent.
    if (config.app.integration === 'gmail' && config.app.operation === 'send_email') {
      const messageId = typeof outcome.output.messageId === 'string' ? outcome.output.messageId.trim() : ''
      if (!messageId || outcome.output.sent === false) {
        const message = 'Gmail did not confirm that the message was sent (no message id came back). It may or may not have gone out: check the Sent folder before running this again.'
        await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_failed', message, toolCalls: [{ tool, summary: message.slice(0, 300), status: 'error' }], payload: { unverified: true } })
        return failStepAndRun(orgId, runId, stepId, desk, message)
      }
    }
    await setDeskStatus(orgId, desk.id, 'IDLE')
    await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_completed', message: `${desk.deskCode} finished ${tool}.`, toolCalls: [{ tool, summary: `Ran ${config.app.operation} in ${config.app.integration}.`, status: 'ok' }], payload: { actionKind: config.actionKind } })
    ctx.steps[node.id] = outcome.output
    await completeStep(orgId, stepId, { status: 'COMPLETED', output: { actionKind: config.actionKind, desk: desk.deskCode, integration: config.app.integration, operation: config.app.operation, result: outcome.output } })
    await persistRunContext(orgId, runId, ctx)
    return 'done'
  }
  // transform_data: apply the payload mapping over the accumulated context.
  const context = templateContext(ctx)
  const transformed: Record<string, string> = {}
  for (const [key, source] of Object.entries(config.payloadMapping)) {
    const value = resolveWorkflowTemplates(source, context)
    transformed[key] = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  }
  await setDeskStatus(orgId, desk.id, 'WORKING')
  await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_started', message: `${desk.deskCode} transforming the packet for “${ctx.subject}”.`, toolCalls: [
    { tool: 'data.transform', summary: `Mapped ${Object.keys(config.payloadMapping).length} field(s) onto the downstream payload.`, status: 'ok' },
  ] })
  await setDeskStatus(orgId, desk.id, 'IDLE')
  await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_completed', message: 'Packet transformed and passed downstream.', payload: { actionKind: 'transform_data', fields: Object.keys(transformed) } })
  ctx.steps[node.id] = { actionKind: 'transform_data', desk: desk.deskCode, transformed }
  await completeStep(orgId, stepId, { status: 'COMPLETED', output: { actionKind: 'transform_data', desk: desk.deskCode, transformed } })
  await persistRunContext(orgId, runId, ctx)
  return 'done'
}

async function walkGraph(
  orgId: string,
  runId: string,
  userId: string | null,
  nodeId: string,
  nodes: OfficeWorkflowNode[],
  connections: OfficeNodeConnection[],
  byCode: Map<string, OfficeDesk>,
  agentsById: Map<string, AIEmployee>,
  ctx: WalkContext,
): Promise<WalkOutcome> {
  const node = nodes.find(candidate => candidate.id === nodeId)
  if (!node || ctx.visited.has(nodeId)) return 'done'
  ctx.visited.add(nodeId)

  let outcome: WalkOutcome
  try {
    outcome = await withSpan(
      `office ${node.type}`,
      { 'laylaflow.node.type': node.type, 'laylaflow.node.id': node.id, 'laylaflow.execution.id': runId, 'laylaflow.org.id': orgId },
      () => executeNode(orgId, runId, userId, node, byCode, agentsById, ctx),
      (result) => ({ ok: result !== 'failed', errorCode: result === 'failed' ? 'STEP_FAILED' : undefined }),
    )
  } finally {
    activeFailurePolicies.delete(runId)
  }
  if (outcome !== 'done') return outcome

  const picked = await pickOutgoingEdges(orgId, runId, node, connections, byCode, ctx)
  if (picked === 'failed') return 'failed'
  return walkEdges(orgId, runId, userId, picked, nodes, connections, byCode, agentsById, ctx)
}

/**
 * Walk every branch that leaves a node. A branch that pauses for approval does not stop its
 * siblings (they still run); a failure stops the walk. The result is 'paused' when any branch is
 * waiting for a decision.
 */
async function walkEdges(
  orgId: string,
  runId: string,
  userId: string | null,
  edges: OfficeNodeConnection[],
  nodes: OfficeWorkflowNode[],
  connections: OfficeNodeConnection[],
  byCode: Map<string, OfficeDesk>,
  agentsById: Map<string, AIEmployee>,
  ctx: WalkContext,
): Promise<WalkOutcome> {
  let paused = false
  for (const edge of edges) {
    if (edge.handoffNote) {
      const from = nodes.find(candidate => candidate.id === edge.sourceNodeId)
      ctx.handoffs = { ...ctx.handoffs, [edge.targetNodeId]: { fromNodeId: edge.sourceNodeId, fromLabel: from?.label ?? 'the previous desk', note: edge.handoffNote } }
    }
    const next = await walkGraph(orgId, runId, userId, edge.targetNodeId, nodes, connections, byCode, agentsById, ctx)
    if (next === 'failed') return 'failed'
    if (next === 'paused') paused = true
  }
  return paused ? 'paused' : 'done'
}

const ELSE_CONDITION = /^(else|otherwise)$/i

/**
 * Which connections leave a node. An empty condition always follows. A condition is an expression over
 * `subject`, `draftSummary`, `trigger` and `steps` (for example `$.trigger.lead.company == "Acme"`); the
 * connection is followed only when it is true. A connection marked `else` is followed only when no
 * conditional connection from the same node was. An expression that cannot be evaluated fails the run
 * rather than guessing a branch.
 */
async function pickOutgoingEdges(
  orgId: string,
  runId: string,
  node: OfficeWorkflowNode,
  connections: OfficeNodeConnection[],
  byCode: Map<string, OfficeDesk>,
  ctx: WalkContext,
): Promise<OfficeNodeConnection[] | 'failed'> {
  const outgoing = connections
    .filter(edge => edge.sourceNodeId === node.id)
    .sort((a, b) => a.id.localeCompare(b.id))
  const result = chooseEdges(outgoing, templateContext(ctx))
  if ('error' in result) {
    const stepId = await insertStep(orgId, { runId, nodeId: node.id, nodeType: node.type, deskCode: node.deskId, status: 'RUNNING', stepInput: { condition: result.condition } })
    const desk = node.deskId ? byCode.get(node.deskId) ?? null : null
    await failStepAndRun(orgId, runId, stepId, desk, result.error)
    return 'failed'
  }
  return result.edges
}

/** Pure branch choice for one node's outgoing connections. Exported for tests. */
export function chooseEdges(
  outgoing: OfficeNodeConnection[],
  context: Row,
): { edges: OfficeNodeConnection[] } | { error: string; condition: string } {
  const chosen: OfficeNodeConnection[] = []
  const fallbacks: OfficeNodeConnection[] = []
  let anyConditionMatched = false
  for (const edge of outgoing) {
    const condition = (edge.condition || '').trim()
    if (!condition) { chosen.push(edge); continue }
    if (ELSE_CONDITION.test(condition)) { fallbacks.push(edge); continue }
    try {
      if (safeEval(condition, context)) { chosen.push(edge); anyConditionMatched = true }
    } catch (error) {
      return {
        condition,
        error: `The condition "${condition.slice(0, 120)}"${edge.label ? ` on “${edge.label}”` : ''} could not be evaluated: ${error instanceof Error ? error.message : 'invalid expression'}. Fix it in Office Node Studio.`.slice(0, 2000),
      }
    }
  }
  if (!anyConditionMatched) chosen.push(...fallbacks)
  return { edges: chosen }
}

/** Active AI employees of a floor, keyed by agent id (a desk points at its agent via assignedAgentId). */
async function loadSeatedAgents(orgId: string): Promise<Map<string, AIEmployee>> {
  const { data } = await supabaseAdmin
    .from(TABLES.virtual_office_agents)
    .select(AGENT_SELECT_FULL)
    .eq('org_id', orgId)
    .eq('status', 'ACTIVE')
  return new Map(((data as Row[] | null) || []).map(row => [String(row.id || ''), mapAIEmployee(row as Row)]))
}

/**
 * What the trigger hands to the steps. A test run with no data of its own uses
 * the webhook trigger's sample payload, so "Run test" behaves like a real lead.
 */
function runTriggerData(input: StartOfficeRunInput, trigger: OfficeWorkflowNode): Record<string, unknown> {
  if (input.payload) return input.payload
  if (input.triggerKind === undefined || input.triggerKind === 'manual_test') {
    const sample = (trigger.config as Partial<TriggerWebhookConfig>).samplePayload
    if (sample && typeof sample === 'object') return sample as Record<string, unknown>
  }
  return {}
}

/** Biggest trigger payload a queued run carries in its saved job. */
const MAX_QUEUED_TRIGGER_BYTES = 150_000

/**
 * Start a run on the org's Office Node Studio graph. With a worker queue the run is saved as
 * 'queued' and returned straight away (a worker walks it, and it survives restarts); without one
 * (local development) the walk happens inside this call.
 */
export async function executeOfficeGraphRun(orgId: string, userId: string | null, input: StartOfficeRunInput & { triggerNodeId?: string }): Promise<OfficeRun> {
  const subject = input.subject.trim().slice(0, 500) || 'Intake request'
  await assertOfficeRunAllowed(orgId, input.workflowId)
  await ensureOfficeGraph(orgId)
  const { nodes, connections } = await readOfficeGraph(orgId)
  const trigger = (input.triggerNodeId ? nodes.find(node => node.id === input.triggerNodeId && isTriggerType(node.type)) : undefined)
    ?? nodes.find(node => node.type === 'trigger_webhook')
    ?? nodes.find(node => isTriggerType(node.type))
  // No usable graph → fall back to the fixed pipeline.
  if (!trigger) return startOfficeRun(orgId, userId, input)

  const desks = await loadFloorDesks(orgId)
  const byCode = new Map(desks.map(desk => [desk.deskCode, desk]))
  const agentsById = await loadSeatedAgents(orgId)

  // Pre-flight: every desk the graph needs must exist and be seated.
  const requiredCodes = [...new Set(nodes.flatMap(node => {
    if (node.type === 'agent') return [String((node.config as AgentNodeConfig).deskId || '')]
    if (node.type === 'action' && (node.config as ActionNodeConfig).actionKind === 'human_approval') return ['DESK-04']
    return []
  }).filter(code => code.length > 0))]
  const blockers: DeskBlocker[] = assertDesksSeated(byCode, requiredCodes.filter(code => code !== 'DESK-05'))
  if (requiredCodes.includes('DESK-05') && !byCode.get('DESK-05')) {
    blockers.push({ deskCode: 'DESK-05', roleTitle: 'Executive / Owner Desk', message: 'DESK-05 (Executive / Owner Desk) is missing from the floor. Re-apply migration 0184.' })
  }
  if (blockers.length) {
    throw new OfficeRunError('guardrail', 'Some desks the graph targets are open seats. Seat an AI Employee at each one, then run again.', blockers)
  }

  const triggerData = runTriggerData(input, trigger)
  const dispatch = officeRunDispatch()
  if (dispatch === 'queued' && JSON.stringify(triggerData).length > MAX_QUEUED_TRIGGER_BYTES) {
    throw new OfficeRunError('invalid', 'The request data is too large to run (150 KB max).')
  }
  const run = await createOfficeRun(orgId, userId, input, subject, dispatch === 'queued'
    ? { kind: 'start', triggerNodeId: trigger.id, userId, trigger: triggerData }
    : undefined)
  await recordEvent(orgId, {
    runId: run.id,
    event: 'run_started',
    message: `${run.triggerKind === 'manual_test' ? 'Test run' : 'Run'} started via the Office Node Studio graph: “${subject}”. Packet entered the Central Operations Hallway.`,
    payload: { subject, triggerKind: run.triggerKind, workflowName: run.workflowName, graph: true, queued: dispatch === 'queued' },
    actor: userId ?? (input.triggerKind === 'schedule' ? 'schedule' : 'webhook'),
  })

  if (dispatch === 'queued') {
    await publishOfficeRun(orgId, run.id)
    return run
  }
  return walkFromTrigger(orgId, userId, run, trigger, nodes, connections, byCode, agentsById, triggerData)
}

/** Walk the graph from its trigger and close the run out. */
async function walkFromTrigger(
  orgId: string,
  userId: string | null,
  run: OfficeRun,
  trigger: OfficeWorkflowNode,
  nodes: OfficeWorkflowNode[],
  connections: OfficeNodeConnection[],
  byCode: Map<string, OfficeDesk>,
  agentsById: Map<string, AIEmployee>,
  triggerData: Row,
): Promise<OfficeRun> {
  const outcome = await walkGraph(orgId, run.id, userId ?? 'webhook', trigger.id, nodes, connections, byCode, agentsById, { subject: run.subject, draftSummary: '', visited: new Set(), stepCount: 0, edited: false, trigger: triggerData, steps: {} })
  if (outcome === 'done') {
    const fresh = await loadOfficeRunById(orgId, run.id)
    // If the walk ended without a dispatch/completion action, close the run out.
    if (fresh && fresh.status === 'running') {
      await setRunStatus(orgId, run.id, { status: 'completed', current_stage: 'done', finished_at: new Date().toISOString() })
      await recordEvent(orgId, { runId: run.id, event: 'run_completed', message: 'Graph walk complete: every node executed. Trace logged in Office Activity.', payload: { graph: true } })
      return { ...fresh, status: 'completed', currentStage: 'done', finishedAt: new Date().toISOString() }
    }
    if (fresh) return fresh
  }
  return (await loadOfficeRunById(orgId, run.id)) ?? { ...run, status: 'failed' }
}

/** Worker side of a queued start: walk the graph from the trigger the run was saved with. */
export async function runQueuedGraphStart(orgId: string, runId: string, job: Row): Promise<void> {
  const run = await loadOfficeRunById(orgId, runId)
  if (!run) return
  const { nodes, connections } = await readOfficeGraph(orgId)
  const trigger = nodes.find(node => node.id === String(job.triggerNodeId || '') && isTriggerType(node.type))
  if (!trigger) {
    await failOfficeRun(orgId, runId, 'The trigger this run was started from was removed from the graph before it began. Nothing ran.')
    return
  }
  const desks = await loadFloorDesks(orgId)
  const byCode = new Map(desks.map(desk => [desk.deskCode, desk]))
  const agentsById = await loadSeatedAgents(orgId)
  const triggerData = (job.trigger && typeof job.trigger === 'object' && !Array.isArray(job.trigger) ? job.trigger : {}) as Row
  await walkFromTrigger(orgId, typeof job.userId === 'string' ? job.userId : null, run, trigger, nodes, connections, byCode, agentsById, triggerData)
}

/** End a run as failed with a plain reason, and say so in Office Activity. */
export async function failOfficeRun(orgId: string, runId: string, message: string): Promise<void> {
  await setRunStatus(orgId, runId, { status: 'failed', current_stage: 'done', error: message.slice(0, 2000), finished_at: new Date().toISOString() })
  await recordEvent(orgId, { runId, event: 'run_failed', message: message.slice(0, 500), payload: { graph: true } })
}

/**
 * Resume a paused graph run after the executive decided at DESK-05.
 * `decision` mirrors ApprovalDecision; reject finishes the run rejected,
 * approve/edit approve completes the paused step and continues the walk
 * (in a worker when the queue is available, otherwise inside this call).
 */
export async function resumeOfficeGraphRun(
  orgId: string,
  userId: string,
  runId: string,
  decision: 'approve' | 'edit_approve' | 'reject',
  editedSummary?: string,
): Promise<OfficeRun & { awaitingSecondApproval?: true }> {
  const run = await loadOfficeRunById(orgId, runId)
  if (!run) throw new OfficeRunError('not_found', 'That office run no longer exists.')
  if (run.status !== 'waiting_approval') {
    throw new OfficeRunError('conflict', `This run is ${run.status}, not waiting for approval.`)
  }
  const desks = await loadFloorDesks(orgId)
  const byCode = new Map(desks.map(desk => [desk.deskCode, desk]))
  const desk04 = byCode.get('DESK-04')
  const desk05 = byCode.get('DESK-05')
  if (!desk04 || !desk05) throw new OfficeRunError('conflict', 'The dispatch or executive desk is missing from the floor.')

  const steps = await listRunSteps(orgId, runId, 200)
  const paused = [...steps].reverse().find(step => step.status === 'PAUSED_APPROVAL')
  if (!paused || !paused.nodeId) {
    // A paused run without steps is a standard-pipeline run.
    throw new OfficeRunError('conflict', 'This run has no graph step trace to resume.')
  }

  // What the executive is deciding on, as it was fingerprinted when the run paused.
  const { data: savedRun } = await supabaseAdmin.from(TABLES.virtual_office_runs).select('context').eq('id', runId).eq('org_id', orgId).maybeSingle()
  const savedContext = openRunContext((savedRun as Row | null)?.context)
  const savedTrigger = (savedContext.trigger && typeof savedContext.trigger === 'object' ? savedContext.trigger : {}) as Row
  const savedApproval = (savedContext.approval && typeof savedContext.approval === 'object' ? savedContext.approval : undefined) as ApprovalRecord | undefined
  const decidedAt = new Date()
  if (decision !== 'reject') {
    const check = checkDecision(savedApproval, { runId, subject: run.subject, draftSummary: run.draftSummary, recipient: recipientOf(savedTrigger), decision, now: decidedAt })
    if (!check.ok) throw new OfficeRunError('conflict', check.message)

    // Two-person approval. If the rule cannot be read, nothing is approved: a safety rule fails closed.
    const rules = await readApprovalSettings(orgId).catch(() => null)
    if (!rules) throw new OfficeRunError('conflict', 'The approval rules could not be checked, so nothing was approved. Try again.')
    const approvedText = decision === 'edit_approve' && editedSummary && editedSummary.trim() ? editedSummary.trim().slice(0, 8000) : run.draftSummary
    const step = twoPersonStep(savedApproval as ApprovalRecord, { required: rules.requireTwoApprovers, userId, hash: approvalHash({ runId, subject: run.subject, draftSummary: approvedText, recipient: recipientOf(savedTrigger) }), now: decidedAt })
    if (step.kind === 'refused') throw new OfficeRunError('conflict', step.message)
    if (step.kind === 'first') {
      // Keep the first approval and keep waiting. An edit locks the approval to the edited text for the second person.
      const { data: kept, error: keepError } = await supabaseAdmin.from(TABLES.virtual_office_runs)
        .update({ context: sealRunContext({ ...savedContext, approval: step.record }), draft_summary: approvedText })
        .eq('id', runId).eq('org_id', orgId).eq('status', 'waiting_approval').select('id')
      if (keepError || !(Array.isArray(kept) ? kept.length > 0 : Boolean(kept))) throw new OfficeRunError('conflict', 'Your approval could not be recorded, so nothing was approved. Try again.')
      await recordEvent(orgId, { runId, deskId: desk05.id, deskCode: desk05.deskCode, event: 'approval_first', message: decision === 'edit_approve' ? 'First approval recorded with an edited draft. A different owner or admin must approve it before anything is sent.' : 'First approval recorded. A different owner or admin must approve it before anything is sent.', payload: { decision, approvedHash: step.record.contentHash }, actor: userId })
      return { ...run, draftSummary: approvedText, awaitingSecondApproval: true }
    }
  }

  const gate = paused.output && typeof paused.output === 'object' ? (paused.output as Row).gate : undefined
  const toolGate = gate === 'tool_approval'
  // A step that failed and was sent to a person is tried again when they approve.
  const rerun = toolGate || gate === 'failure_review'
  const originalDraft = rerun ? String((paused.output as Row).originalDraft ?? '') : ''
  const edited = decision === 'edit_approve'
  const draftSummary = edited && editedSummary && editedSummary.trim()
    ? editedSummary.trim().slice(0, 8000)
    : run.draftSummary
  const dispatch = decision === 'reject' ? 'inline' : officeRunDispatch()
  // What a worker needs to carry on past the approval, saved on the run itself.
  const job: Row = { kind: 'resume', userId, pausedNodeId: paused.nodeId, toolGate, rerun, originalDraft, edited, draftSummary }

  // Only one decision can ever win: a second click, or an Approve racing a Reject, stops here.
  const claimed = await claimWaitingApproval(orgId, runId, dispatch === 'queued'
    ? { status: 'queued', job: sealRunJob(job), claimed_by: null, heartbeat_at: new Date().toISOString() }
    : {})
  if (!claimed) throw new OfficeRunError('conflict', 'This run has already been decided.')

  if (decision === 'reject') {
    await completeStep(orgId, paused.stepId, { status: 'COMPLETED', output: { actionKind: 'human_approval', decision: 'reject', dispatched: false } })
    await rejectOfficeRun(orgId, runId, desk04, desk05, userId)
    return { ...run, status: 'rejected', currentStage: 'done', finishedAt: new Date().toISOString() }
  }

  // Record exactly what was approved, by whom and when. Anything sent later must match this fingerprint.
  const decided = recordDecision(savedApproval as ApprovalRecord, { runId, subject: run.subject, draftSummary, recipient: recipientOf(savedTrigger), decision, userId, now: decidedAt })
  await completeStep(orgId, paused.stepId, { status: 'COMPLETED', output: { actionKind: 'human_approval', decision, edited, draftSummary, approvedHash: decided.approvedHash, approvedBy: userId, approvedAt: decided.approvedAt, ...(decided.firstApproval ? { firstApprovedBy: decided.firstApproval.by, firstApprovedAt: decided.firstApproval.at } : {}) } })
  await recordEvent(orgId, { runId, deskId: desk05.id, deskCode: desk05.deskCode, event: 'approval_decided', message: edited ? 'Executive edited the draft and approved it.' : 'Executive approved the draft.', payload: { decision, edited, approvedHash: decided.approvedHash }, actor: userId })
  await persistRunContext(orgId, runId, { subject: run.subject, draftSummary, visited: new Set(), stepCount: steps.length, handoffs: readHandoffs(savedContext), edited, trigger: savedTrigger, steps: (savedContext.steps && typeof savedContext.steps === 'object' ? savedContext.steps : {}) as Record<string, unknown>, approval: decided })
  if (dispatch === 'queued') {
    await setRunStatus(orgId, runId, { draft_summary: draftSummary })
    await publishOfficeRun(orgId, runId)
    return { ...run, status: 'queued', draftSummary }
  }
  await setRunStatus(orgId, runId, { status: 'running', draft_summary: draftSummary })
  return continueAfterApproval(orgId, userId, runId, job)
}

/** Worker side of a queued resume: carry on past the approval the executive just gave. */
export async function runQueuedApprovalResume(orgId: string, runId: string, job: Row): Promise<void> {
  await continueAfterApproval(orgId, typeof job.userId === 'string' ? job.userId : 'webhook', runId, job)
}

/** Continue the walk past the approval the run was paused on, then close the run out. */
async function continueAfterApproval(orgId: string, userId: string, runId: string, job: Row): Promise<OfficeRun> {
  const run = await loadOfficeRunById(orgId, runId)
  if (!run) throw new OfficeRunError('not_found', 'That office run no longer exists.')
  const pausedNodeId = String(job.pausedNodeId || '')
  const toolGate = job.toolGate === true
  const rerun = toolGate || job.rerun === true
  const originalDraft = String(job.originalDraft || '')
  const edited = job.edited === true
  const draftSummary = typeof job.draftSummary === 'string' ? job.draftSummary : run.draftSummary
  const desks = await loadFloorDesks(orgId)
  const byCode = new Map(desks.map(desk => [desk.deskCode, desk]))
  const steps = await listRunSteps(orgId, runId, 200)
  const { data: savedRun } = await supabaseAdmin.from(TABLES.virtual_office_runs).select('context').eq('id', runId).eq('org_id', orgId).maybeSingle()
  const savedContext = openRunContext((savedRun as Row | null)?.context)
  const savedTrigger = (savedContext.trigger && typeof savedContext.trigger === 'object' ? savedContext.trigger : {}) as Row
  const approval = (savedContext.approval && typeof savedContext.approval === 'object' ? savedContext.approval : undefined) as ApprovalRecord | undefined

  const { nodes, connections } = await readOfficeGraph(orgId)
  const agentsById = await loadSeatedAgents(orgId)
  // Continue the walk PAST the paused node: mark it visited so a cycle back
  // into it cannot re-trigger the approval pause, and walk each outgoing
  // edge (the dispatch action after the executive signed off).
  const ctx: WalkContext = { subject: run.subject, draftSummary: rerun ? originalDraft : draftSummary, visited: rerun ? new Set() : new Set([pausedNodeId]), approvedNodes: toolGate ? new Set([pausedNodeId]) : undefined, stepCount: steps.length, handoffs: readHandoffs(savedContext), edited, trigger: savedTrigger, steps: (savedContext.steps && typeof savedContext.steps === 'object' ? savedContext.steps : {}) as Record<string, unknown>, approval }
  await persistRunContext(orgId, runId, ctx)
  const pausedNode = nodes.find(candidate => candidate.id === pausedNodeId)
  // An approved app step still has to run itself; every other pause continues past the approval node.
  const outgoing = rerun && pausedNode
    ? [{ targetNodeId: pausedNode.id } as OfficeNodeConnection]
    : pausedNode ? await pickOutgoingEdges(orgId, runId, pausedNode, connections, byCode, ctx) : []
  let outcome: WalkOutcome = outgoing === 'failed'
    ? 'failed'
    : await walkEdges(orgId, runId, userId, outgoing, nodes, connections, byCode, agentsById, ctx)
  if (outcome === 'done') {
    // Another branch may still be waiting for its own approval: keep the run open for it.
    const remaining = await listRunSteps(orgId, runId, 200)
    if (remaining.some(step => step.status === 'PAUSED_APPROVAL')) {
      await setRunStatus(orgId, runId, { status: 'waiting_approval' })
      outcome = 'paused'
    }
  }
  if (outcome === 'done') {
    const fresh = await loadOfficeRunById(orgId, runId)
    if (fresh && fresh.status === 'running') {
      await setRunStatus(orgId, runId, { status: 'completed', current_stage: 'done', finished_at: new Date().toISOString() })
      await recordEvent(orgId, { runId, event: 'run_completed', message: 'Graph walk complete after approval. Trace logged in Office Activity.', payload: { graph: true } })
      return { ...fresh, status: 'completed', currentStage: 'done', finishedAt: new Date().toISOString() }
    }
    if (fresh) return fresh
  }
  return (await loadOfficeRunById(orgId, runId)) ?? { ...run, status: 'failed' }
}

/**
 * Run an interrupted run again from the step a restart stopped. Steps that already finished are not
 * repeated: their results come from the saved context. A step that only thinks runs again straight away;
 * a step that reaches an outside app needs `confirmed`, because it may already have gone out.
 */
export async function resumeInterruptedOfficeRun(
  orgId: string,
  userId: string | null,
  runId: string,
  options: { confirmed?: boolean; automatic?: boolean } = {},
): Promise<OfficeRun> {
  const run = await loadOfficeRunById(orgId, runId)
  if (!run) throw new OfficeRunError('not_found', 'That office run no longer exists.')
  if (run.status !== 'failed') throw new OfficeRunError('conflict', `This run is ${run.status}, so there is nothing to resume.`)
  const steps = await listRunSteps(orgId, runId, 200)
  const interrupted = [...steps].reverse().find(step => step.status === 'FAILED' && step.nodeId && /^Interrupted:/.test(step.error ?? ''))
  if (!interrupted) throw new OfficeRunError('conflict', NOT_INTERRUPTED_MESSAGE)
  const { nodes } = await readOfficeGraph(orgId)
  const node = nodes.find(candidate => candidate.id === interrupted.nodeId)
  if (!node) throw new OfficeRunError('conflict', 'The step this run stopped at was removed from the graph. Start it again.')
  if (!canRerunWithoutRisk(node) && options.confirmed !== true) throw new OfficeRunError('confirm_required', RESUME_CONFIRM_MESSAGE)

  const dispatch = officeRunDispatch()
  const job: Row = { kind: 'resume_failed', userId, nodeId: node.id, automatic: options.automatic === true }
  const claimed = await claimFailedRun(orgId, runId, dispatch === 'queued'
    ? { status: 'queued', job: sealRunJob(job), claimed_by: null, heartbeat_at: new Date().toISOString() }
    : {})
  if (!claimed) throw new OfficeRunError('conflict', 'This run was already resumed.')
  await recordEvent(orgId, { runId, event: 'run_resumed', message: options.automatic ? 'The run picked up where a restart stopped it.' : 'The run was resumed from the step a restart stopped.', payload: { graph: true, nodeId: node.id, automatic: options.automatic === true }, ...(userId ? { actor: userId } : {}) })
  if (dispatch === 'queued') {
    await publishOfficeRun(orgId, runId)
    return { ...run, status: 'queued', error: '', finishedAt: null }
  }
  return continueInterruptedRun(orgId, userId, runId, job)
}

/** Worker side of a queued resume of an interrupted run. */
export async function runQueuedInterruptedResume(orgId: string, runId: string, job: Row): Promise<void> {
  await continueInterruptedRun(orgId, typeof job.userId === 'string' ? job.userId : null, runId, job)
}

async function continueInterruptedRun(orgId: string, userId: string | null, runId: string, job: Row): Promise<OfficeRun> {
  const run = await loadOfficeRunById(orgId, runId)
  if (!run) throw new OfficeRunError('not_found', 'That office run no longer exists.')
  const nodeId = String(job.nodeId || '')
  const steps = await listRunSteps(orgId, runId, 200)
  const { data: savedRun } = await supabaseAdmin.from(TABLES.virtual_office_runs).select('context').eq('id', runId).eq('org_id', orgId).maybeSingle()
  const savedContext = openRunContext((savedRun as Row | null)?.context)
  const savedTrigger = (savedContext.trigger && typeof savedContext.trigger === 'object' ? savedContext.trigger : {}) as Row
  const approval = (savedContext.approval && typeof savedContext.approval === 'object' ? savedContext.approval : undefined) as ApprovalRecord | undefined
  const desks = await loadFloorDesks(orgId)
  const byCode = new Map(desks.map(desk => [desk.deskCode, desk]))
  const { nodes, connections } = await readOfficeGraph(orgId)
  const agentsById = await loadSeatedAgents(orgId)
  // Everything that already finished stays finished; only the interrupted step and what follows run.
  const finished = new Set(steps.filter(step => step.status === 'COMPLETED' && step.nodeId && step.nodeId !== nodeId).map(step => step.nodeId))
  const ctx: WalkContext = { subject: run.subject, draftSummary: run.draftSummary, visited: finished, stepCount: steps.length, handoffs: readHandoffs(savedContext), edited: false, trigger: savedTrigger, steps: (savedContext.steps && typeof savedContext.steps === 'object' ? savedContext.steps : {}) as Record<string, unknown>, approval }
  let outcome: WalkOutcome
  try {
    outcome = await walkGraph(orgId, runId, userId, nodeId, nodes, connections, byCode, agentsById, ctx)
  } catch (error) {
    logger.error({ orgId, runId, error }, 'Resumed office run crashed')
    await failOfficeRun(orgId, runId, `The run stopped because of an unexpected error: ${error instanceof Error ? error.message : 'unknown error'}. Steps that finished are in the trace.`)
    return (await loadOfficeRunById(orgId, runId)) ?? { ...run, status: 'failed' }
  }
  if (outcome === 'done') {
    const remaining = await listRunSteps(orgId, runId, 200)
    if (remaining.some(step => step.status === 'PAUSED_APPROVAL')) {
      await setRunStatus(orgId, runId, { status: 'waiting_approval' })
      outcome = 'paused'
    }
  }
  if (outcome === 'done') {
    const fresh = await loadOfficeRunById(orgId, runId)
    if (fresh && fresh.status === 'running') {
      await setRunStatus(orgId, runId, { status: 'completed', current_stage: 'done', finished_at: new Date().toISOString() })
      await recordEvent(orgId, { runId, event: 'run_completed', message: 'Resumed run complete. Trace logged in Office Activity.', payload: { graph: true, resumed: true } })
      return { ...fresh, status: 'completed', currentStage: 'done', finishedAt: new Date().toISOString() }
    }
    if (fresh) return fresh
  }
  return (await loadOfficeRunById(orgId, runId)) ?? { ...run, status: 'failed' }
}

// ─── Office intake webhook (Trigger Webhook node) ────────

function deriveSubjectFromPayload(payload: Row): string {
  const lead = (payload.lead && typeof payload.lead === 'object' ? payload.lead : {}) as Row
  const explicit = String(payload.subject || '').trim()
  if (explicit) return explicit.slice(0, 500)
  const company = String(lead.company || '').trim()
  const email = String(lead.email || '').trim()
  const message = String(lead.message || payload.message || '').trim()
  const head = company || email || 'New lead'
  return `${head}: ${message.slice(0, 120) || 'lead submitted'}`.slice(0, 500)
}

/**
 * POST handler for the office intake webhook (public, no session).
 * Resolves the org by the trigger node's endpointPath, honours the node's
 * secret header when configured, then starts a graph run (falling back to
 * the fixed pipeline when the org has no usable graph).
 */
/** The biggest intake payload accepted (256 KB). */
const INTAKE_MAX_BYTES = 256 * 1024

/** Read and check an intake body (shared by the public webhook and the signed-in sample sender). */
async function readIntakeBody(req: Request): Promise<{ payload: Row; rawBody: string } | Response> {
  // Refuse an oversized body before reading it.
  const declared = Number(req.headers.get('content-length') || 0)
  if (declared > INTAKE_MAX_BYTES) return Response.json({ success: false, error: 'The webhook payload is too large.' }, { status: 413 })
  let rawBody: string
  try {
    rawBody = await readRawBodyWithLimit(req, INTAKE_MAX_BYTES)
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return Response.json({ success: false, error: 'The webhook payload is too large.' }, { status: 413 })
    }
    return Response.json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
  }
  let payload: Row
  try {
    payload = JSON.parse(rawBody) as Row
  } catch {
    return Response.json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return Response.json({ success: false, error: 'The webhook payload must be a JSON object.' }, { status: 400 })
  }
  return { payload, rawBody }
}

/**
 * The public intake webhook. The address decides the organization, and only an exact match counts:
 * a request is never handed to "the first organization that looks like it". An address that more than
 * one organization holds (the old shared default) is refused rather than guessed.
 */
export async function handleOfficeIntake(req: Request): Promise<Response> {
  // The caller's address is limited before the body is read or any database work is done.
  const limited = await limitIntakeClient(req.headers, trimPath(new URL(req.url).pathname))
  if (limited) return limited
  const body = await readIntakeBody(req)
  if (body instanceof Response) return body
  const { payload, rawBody } = body

  let triggerRowsRaw: Row[]
  try {
    triggerRowsRaw = await loadWebhookTriggers(trimPath(new URL(req.url).pathname))
  } catch {
    return Response.json({ success: false, error: 'The office intake is unavailable (apply migration 0186).' }, { status: 500 })
  }
  const requestUrl = new URL(req.url)
  const requestPath = trimPath(requestUrl.pathname)
  const candidates = triggerRowsRaw.filter(row => triggerPath(row) === requestPath)
  if (!candidates.length) {
    return Response.json({ success: false, error: 'No office intake trigger is configured for this path.' }, { status: 404 })
  }
  if (new Set(candidates.map(row => String(row.org_id || ''))).size > 1) {
    logger.warn({ path: requestPath }, 'Office intake address is shared by several organizations; request refused')
    return Response.json({ success: false, error: 'This webhook address is shared and cannot tell which office it is for. Open Office Node Studio and use the private address shown on the trigger.' }, { status: 409 })
  }

  let lastError = ''
  for (const row of candidates) {
    const config = (row.config && typeof row.config === 'object' ? row.config : {}) as Row
    const secretHeader = config.secretHeader ? String(config.secretHeader) : ''
    // The old shared address is guessable, so on its own it proves nothing: it is only accepted with a secret header.
    if (requestPath === LEGACY_INTAKE_PATH && !secretHeader) {
      lastError = 'This shared address needs a secret header. Open Office Node Studio and use the private address shown on the trigger.'
      continue
    }
    if (secretHeader) {
      const separator = secretHeader.indexOf(':')
      const headerName = separator > 0 ? secretHeader.slice(0, separator).trim() : secretHeader.trim()
      const expected = separator > 0 ? secretHeader.slice(separator + 1).trim() : ''
      const received = req.headers.get(headerName) ?? ''
      if (!expected || !secretsMatch(received, expected)) {
        lastError = 'The webhook secret header did not match.'
        continue
      }
    }
    const orgId = String(row.org_id || '')
    if (!orgId) {
      lastError = 'The intake trigger has no organization.'
      continue
    }
    const officeLimited = await limitIntakeOffice(orgId)
    if (officeLimited) return officeLimited
    return await startIntakeRun(orgId, payload, requestUrl.pathname, intakeEventKey(req.headers, payload, rawBody))
  }
  return Response.json({ success: false, error: lastError || 'The intake was not accepted.' }, { status: 401 })
}

/** A signed-in member sends a payload to their own office's intake (the "Send sample" button). */
export async function handleOrgIntake(req: Request, orgId: string): Promise<Response> {
  const body = await readIntakeBody(req)
  if (body instanceof Response) return body
  return startIntakeRun(orgId, body.payload, '/api/v1/virtual-office/webhooks/intake', intakeEventKey(req.headers, body.payload, body.rawBody))
}

export async function startIntakeRun(orgId: string, payload: Row, path: string, eventKey: string): Promise<Response> {
  const subject = deriveSubjectFromPayload(payload)
  // The same event delivered twice starts one run. If the event cannot be recorded it is not processed.
  const claim = await claimIntakeEvent(orgId, eventKey)
  if (claim.status === 'duplicate') {
    return Response.json({ success: true, data: { accepted: true, duplicate: true, runId: claim.runId, path } }, { status: 200 })
  }
  if (claim.status === 'unavailable') {
    return Response.json({ success: false, error: 'The office intake could not record this event. Try again in a moment.' }, { status: 503 })
  }
  try {
    const run = await executeOfficeGraphRun(orgId, null, {
      subject,
      triggerKind: 'webhook',
      workflowName: 'Office intake webhook',
      payload,
    })
    await attachRunToIntakeEvent(orgId, eventKey, run.id)
    return Response.json({ success: true, data: { accepted: true, runId: run.id, status: run.status, path } }, { status: 200 })
  } catch (runError) {
    // No run started, so let the sender's retry through.
    await releaseIntakeEvent(orgId, eventKey)
    if (runError instanceof OfficeRunError) {
      const status = runError.code === 'paused' || runError.code === 'run_cap' || runError.code === 'guardrail' ? 409 : 500
      return Response.json({ success: false, error: runError.message, details: runError.details }, { status })
    }
    return Response.json({ success: false, error: 'The office intake could not start a run.' }, { status: 500 })
  }
}
