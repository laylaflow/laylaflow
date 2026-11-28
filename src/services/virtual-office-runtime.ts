import crypto from 'node:crypto'
import { supabaseAdmin } from '@/lib/db'
import { safeFetch } from '@/lib/safe-fetch'
import { UnsafeUrlError } from '@/lib/url-safety'
import { requeue, createWorker, getJobStatus } from '@/services/queue-manager'
import logger from '@/lib/logger'
import { nextCronOccurrence, validateCron } from '@/services/cron'
import { createAgentRun } from '@/services/agent-service'
import { getOfficeAgentRole, buildSystemPrompt, DEFAULT_SYSTEM_PROMPT_TEMPLATE } from '@/services/office-agent-roles'
import { buildAgentKnowledgeContext } from '@/services/office-agent-knowledge'
import { loadStoredProviderKeys } from '@/services/ai-fallback-credentials'
import { normalizeAiModelId } from '@/services/ai-models'
import { checkAiModelTask } from '@/services/ai-model-catalog'
import { gateAiModel, assertModelStillAllowed } from '@/services/ai-model-gate'
import { reserveAiRunBudget, finalizeAiRunBudget, markAiRunProviderOutcomeUnknown } from '@/services/ai-budget'
import { startAgentRunAudit, finishAgentRunAudit, assertAgentRunActive } from '@/services/agent-run-audit'
import { createTraceRecorder, stopReasonFor } from '@/services/agent-run-trace'
import { providerErrorCode } from '@/services/llm-provider-error'
import { resolveNodeCredential, clearExecutionCredentialCache } from '@/services/execution-engine'
import { integrationActionExecutor } from '@/services/node-executors/integration-action'
import {
  AgentToolBrokerError, SAFE_AGENT_READ_OPERATIONS, SAFE_AGENT_PROPOSAL_OPERATIONS,
  buildReadOnlyAgentTools, buildAgentActionProposalTools,
} from '@/services/agent-tool-broker'
import { AgentToolPolicyUnavailableError, loadAgentToolPolicy, limitToolCalls } from '@/services/agent-tool-policy'
import { checkToolPermission, officeToolPermissionMatches, listOfficeDirectReports, type ToolPermission, type OfficeAgentRole } from '@/services/office-agent-roles'
import { createDelegationTool, DEFAULT_DELEGATION_LIMITS, type DelegationSpecialist } from '@/services/agent-delegation'
import { settlementUsage } from '@/services/agent-run-extensions'
import { fetchOfficeFeedItems, OfficeFeedError } from '@/services/rss-feed'
import type { LLMConfig, ReActResult, ToolDef } from '@/services/ai-orchestrator'

export type OfficeTriggerType = 'manual' | 'webhook' | 'schedule' | 'event'
export type OfficeNodeType =
  | 'manual_trigger' | 'schedule_trigger' | 'webhook_trigger' | 'event_trigger' | 'rss_trigger'
  | 'ai_agent' | 'ai_assistant' | 'classifier'
  | 'http_request' | 'app_action'
  | 'condition' | 'decision' | 'switch' | 'loop'
  | 'transform' | 'filter' | 'store' | 'retrieve'
  | 'approval' | 'assignment' | 'notification' | 'email'
  | 'output' | 'report' | 'external_api_response'

export const TRIGGER_NODE_TYPES: readonly OfficeNodeType[] = ['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger', 'rss_trigger']

export type OfficeNode = {
  id: string
  type: OfficeNodeType
  label: string
  config: Record<string, unknown>
  position?: { x: number; y: number }
}
export type OfficeEdge = {
  id: string
  source: string
  target: string
  sourcePort?: string
  targetPort?: string
}
export type OfficeDefinition = { nodes: OfficeNode[]; edges: OfficeEdge[] }
export type OfficeWorkflowSnapshot = {
  id: string
  org_id: string
  name: string
  description: string
  definition: OfficeDefinition
  version: number
  status: 'draft' | 'active' | 'archived'
}
type OfficeLease = {
  id: string
  org_id: string
  workflow_id: string
  workflow_version: number
  workflow_snapshot: OfficeDefinition
  trigger_type: OfficeTriggerType
  trigger_data: Record<string, unknown>
  attempt: number
  lease_token: string
  lease_generation: number
  status: string
  created_by: string | null
  /** Present when a reviewer sent this run back with feedback (see migration 0186). */
  revision: Record<string, unknown> | null
}

const QUEUE = 'virtual-office-executions'
const WORKER_ID = `office-worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`
// Keep the database lease shorter than BullMQ's default 30s stalled-job lock.
// A redelivered job can then reclaim an expired DB lease instead of being
// acknowledged as a duplicate while the previous lease is still live.
const LEASE_SECONDS = 20
const MAX_TRIGGER_BYTES = 256 * 1024
const MAX_RESULT_BYTES = 128 * 1024
const MAX_HTTP_RESPONSE_BYTES = 96 * 1024
const MAX_NODE_TIMEOUT_MS = 30_000
const RECOVERY_INTERVAL_MS = 5_000
const RECOVERY_BATCH = 50

export class OfficeRuntimeError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false) {
    super(message)
    this.name = 'OfficeRuntimeError'
  }
}
export class OfficeIdempotencyConflictError extends OfficeRuntimeError {
  constructor() { super('IDEMPOTENCY_CONFLICT', 'This idempotency key was already used with a different request') }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function boundedJson(value: unknown, maxBytes: number, label: string): string {
  let serialized: string
  try { serialized = JSON.stringify(value) }
  catch { throw new OfficeRuntimeError('INVALID_JSON', `${label} must be valid JSON`) }
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) throw new OfficeRuntimeError('PAYLOAD_TOO_LARGE', `${label} exceeds the ${maxBytes} byte limit`)
  return serialized
}

function validateTriggerData(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new OfficeRuntimeError('INVALID_TRIGGER_DATA', 'Trigger data must be a JSON object')
  const encoded = boundedJson(value, MAX_TRIGGER_BYTES, 'Trigger data')
  const parsed = JSON.parse(encoded) as Record<string, unknown>
  const inspect = (item: unknown, depth: number): void => {
    if (depth > 12) throw new OfficeRuntimeError('INVALID_TRIGGER_DATA', 'Trigger data nesting is too deep')
    if (Array.isArray(item)) {
      if (item.length > 500) throw new OfficeRuntimeError('INVALID_TRIGGER_DATA', 'Trigger data arrays are limited to 500 items')
      for (const child of item) inspect(child, depth + 1)
      return
    }
    if (!isRecord(item)) return
    for (const [key, child] of Object.entries(item)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new OfficeRuntimeError('INVALID_TRIGGER_DATA', 'Trigger data contains a forbidden property')
      inspect(child, depth + 1)
    }
  }
  inspect(parsed, 0)
  return parsed
}

/**
 * Office-level safety gates applied before any run is created: the pause-all
 * switch and the per-workflow concurrency cap. A replay of an idempotency key
 * that already owns a run passes through so retries stay safe.
 */
async function assertOfficeAcceptsRun(orgId: string, workflowId: string, idempotencyKey: string | null): Promise<void> {
  if (idempotencyKey) {
    const { data: prior } = await supabaseAdmin.from('virtual_office_runs')
      .select('id').eq('org_id', orgId).eq('idempotency_key', idempotencyKey).maybeSingle()
    if (prior) return
  }
  const { data: office, error } = await supabaseAdmin.from('virtual_offices')
    .select('runs_paused_at,max_concurrent_runs_per_workflow').eq('org_id', orgId).maybeSingle()
  if (error) throw new OfficeRuntimeError('PERSISTENCE_UNAVAILABLE', 'Could not check office run controls', true)
  if (office?.runs_paused_at) {
    throw new OfficeRuntimeError('OFFICE_PAUSED', 'The office is paused. Resume it before starting new runs.', true)
  }
  const cap = Number(office?.max_concurrent_runs_per_workflow ?? 5)
  const { count, error: countError } = await supabaseAdmin.from('virtual_office_runs')
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId).eq('workflow_id', workflowId).in('status', ['queued', 'running'])
  if (countError) throw new OfficeRuntimeError('PERSISTENCE_UNAVAILABLE', 'Could not check office run limits', true)
  if ((count ?? 0) >= cap) {
    throw new OfficeRuntimeError('OFFICE_WORKFLOW_BUSY', `This workflow already has ${cap} runs in progress. Try again shortly.`, true)
  }
}

export async function enqueueOfficeWorkflowRun(input: {
  workflow: OfficeWorkflowSnapshot
  orgId: string
  userId: string | null
  triggerType: OfficeTriggerType
  triggerData: Record<string, unknown>
  idempotencyKey?: string | null
}): Promise<{ runId: string; status: string; existing: boolean }> {
  if (input.workflow.org_id !== input.orgId) throw new OfficeRuntimeError('WORKFLOW_NOT_FOUND', 'Office workflow not found')
  const triggerData = validateTriggerData(input.triggerData)
  const snapshot: OfficeDefinition = input.workflow.definition
  boundedJson(snapshot, MAX_TRIGGER_BYTES, 'Workflow snapshot')
  const key = input.idempotencyKey?.trim() || null
  if (key && (key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key))) {
    throw new OfficeRuntimeError('INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 1–128 safe characters')
  }
  const requestHash = crypto.createHash('sha256').update(boundedJson({
    workflowId: input.workflow.id,
    version: input.workflow.version,
    triggerType: input.triggerType,
    triggerData,
  }, MAX_TRIGGER_BYTES, 'Run request')).digest('hex')
  await assertOfficeAcceptsRun(input.orgId, input.workflow.id, key)
  const runId = `ofr-${crypto.randomUUID()}`
  const { data: inserted, error } = await supabaseAdmin.from('virtual_office_runs').insert({
    id: runId,
    org_id: input.orgId,
    workflow_id: input.workflow.id,
    workflow_version: input.workflow.version,
    workflow_snapshot: snapshot,
    trigger_type: input.triggerType,
    trigger_data: triggerData,
    status: 'queued',
    idempotency_key: key,
    request_hash: requestHash,
    created_by: input.userId,
  }).select('id,status').maybeSingle()

  let finalId = runId
  let existing = false
  if (error?.code === '23505' && key) {
    const { data: prior, error: lookupError } = await supabaseAdmin.from('virtual_office_runs')
      .select('id,status,request_hash').eq('org_id', input.orgId).eq('idempotency_key', key).maybeSingle()
    if (lookupError) throw new OfficeRuntimeError('PERSISTENCE_UNAVAILABLE', 'Could not resolve the existing office run', true)
    if (!prior) throw new OfficeRuntimeError('PERSISTENCE_UNAVAILABLE', 'Idempotency conflict could not be resolved', true)
    if (prior.request_hash !== requestHash) throw new OfficeIdempotencyConflictError()
    finalId = String(prior.id)
    existing = true
    if (['completed', 'failed', 'cancelled', 'outcome_unknown'].includes(String(prior.status))) {
      return { runId: finalId, status: String(prior.status), existing }
    }
  } else if (error || !inserted) {
    logger.error({ error, orgId: input.orgId, workflowId: input.workflow.id }, 'Could not persist Virtual Office run')
    throw new OfficeRuntimeError('PERSISTENCE_UNAVAILABLE', 'Could not create the office run', true)
  }

  try {
    const jobId = `office-${finalId}`
    const job = await getJobStatus(jobId)
    if (job && ['active', 'waiting', 'delayed', 'pending'].includes(job.status)) {
      return { runId: finalId, status: String(inserted?.status || 'queued'), existing }
    }
    await requeue(QUEUE, jobId, { runId: finalId, orgId: input.orgId })
  } catch (error) {
    // The queued row is the source of truth. The worker recovery sweep will
    // re-publish it with the same deterministic ID after a transient queue error.
    logger.error({ error, runId: finalId, orgId: input.orgId }, 'Office run queue publication failed; recovery will retry')
  }
  return { runId: finalId, status: 'queued', existing }
}

function resolvePath(root: unknown, path: string): unknown {
  const parts = path.split('.').filter(Boolean)
  let current = root
  for (const part of parts) {
    if (['__proto__', 'prototype', 'constructor'].includes(part) || !isRecord(current) && !Array.isArray(current)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

function interpolate(value: unknown, context: Record<string, unknown>, depth = 0): unknown {
  // A saved workflow definition can be authored independently of trigger-data
  // validation. Bound recursive template expansion so adversarial JSON nesting
  // fails the node with a typed error instead of exhausting the worker stack.
  if (depth > 24) {
    throw new OfficeRuntimeError('OFFICE_TEMPLATE_DEPTH_EXCEEDED', 'Office node configuration exceeds the maximum template nesting depth')
  }
  if (Array.isArray(value)) return value.map(item => interpolate(item, context, depth + 1))
  if (isRecord(value)) {
    const output: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) continue
      output[key] = interpolate(child, context, depth + 1)
    }
    return output
  }
  if (typeof value !== 'string') return value
  const match = value.match(/^\s*\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}\s*$/)
  if (match) return resolvePath(context, match[1])
  return value.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_whole, path: string) => {
    const resolved = resolvePath(context, path)
    return resolved === undefined || resolved === null ? '' : typeof resolved === 'object' ? JSON.stringify(resolved) : String(resolved)
  })
}

function conditionResult(config: Record<string, unknown>, context: Record<string, unknown>): boolean {
  const actual = interpolate(config.value, context)
  const expected = interpolate(config.compareTo, context)
  switch (String(config.operator || 'equals')) {
    case 'exists': return actual !== undefined && actual !== null
    case 'not_exists': return actual === undefined || actual === null
    case 'not_equals': return actual !== expected
    case 'contains': return Array.isArray(actual) ? actual.includes(expected) : typeof actual === 'string' && actual.includes(String(expected ?? ''))
    case 'greater_than': return Number(actual) > Number(expected)
    case 'less_than': return Number(actual) < Number(expected)
    case 'equals':
    default: return actual === expected
  }
}

function requireBoundedArray(value: unknown, label: string, maximum: number): unknown[] {
  if (!Array.isArray(value)) throw new OfficeRuntimeError('OFFICE_NODE_ARRAY_REQUIRED', `${label} must resolve to an array`)
  if (value.length > maximum) throw new OfficeRuntimeError('OFFICE_NODE_ARRAY_TOO_LARGE', `${label} is limited to ${maximum} items`)
  return value
}

function switchBranch(config: Record<string, unknown>, context: Record<string, unknown>): { value: unknown; branchPort: string } {
  const value = interpolate(config.value, context)
  const cases = requireBoundedArray(config.cases, 'Switch cases', 20)
  for (let index = 0; index < cases.length; index += 1) {
    const entry = cases[index]
    if (!isRecord(entry) || !Object.prototype.hasOwnProperty.call(entry, 'value')) {
      throw new OfficeRuntimeError('OFFICE_SWITCH_CONFIG_INVALID', 'Each Switch case must be an object with a value')
    }
    if (value === interpolate(entry.value, context)) return { value, branchPort: `case_${index + 1}` }
  }
  return { value, branchPort: 'default' }
}

function reportResult(config: Record<string, unknown>, context: Record<string, unknown>): Record<string, unknown> {
  const titleValue = interpolate(config.title ?? 'Office report', context)
  const bodyValue = interpolate(config.body ?? config.content ?? '{{trigger}}', context)
  const title = String(titleValue ?? 'Office report').trim().slice(0, 200) || 'Office report'
  const format = config.format === 'markdown' ? 'markdown' : 'plain'
  const body = typeof bodyValue === 'string' ? bodyValue : JSON.stringify(bodyValue, null, 2)
  if (Buffer.byteLength(body, 'utf8') > 64 * 1024) throw new OfficeRuntimeError('OFFICE_REPORT_TOO_LARGE', 'Office report content is limited to 64 KiB')
  return { title, format, body, generatedAt: new Date().toISOString() }
}

const OFFICE_READ_PERMISSION_KEYS: Record<string, string> = {
  airtable: 'airtable.read',
  stripe: 'stripe.read',
  google_sheets: 'google_sheets.read',
  gmail: 'gmail.read',
  notion: 'notion.read',
  github: 'github.read',
}
const OFFICE_PROPOSAL_PERMISSION_KEYS: Record<string, Record<string, string>> = {
  google_sheets: { append_row: 'google_sheets.append' },
  notion: { create_page: 'notion.create' },
  github: { create_issue: 'github.create' },
}

async function buildOfficeAgentTools(input: {
  config: Record<string, unknown>
  role: NonNullable<Awaited<ReturnType<typeof getOfficeAgentRole>>>
  orgId: string
  userId: string
  runId: string
  signal: AbortSignal
}): Promise<{ tools: ToolDef[]; readTools: ToolDef[]; permissions: Record<string, ToolPermission>; maxIterations: number | null }> {
  const projectId = typeof input.config.projectId === 'string' ? input.config.projectId.trim() : ''
  const rawIds = input.config.credentialIds
  const credentialIds = Array.isArray(rawIds) ? [...new Set(rawIds.filter((id): id is string => typeof id === 'string').map(id => id.trim()))] : []

  if (!projectId && credentialIds.length === 0) {
    return { tools: [], readTools: [], permissions: {}, maxIterations: null }
  }
  if (!projectId || credentialIds.length < 1 || credentialIds.length > 10
    || credentialIds.some(id => !/^[A-Za-z0-9_-]{1,200}$/.test(id))) {
    throw new OfficeRuntimeError('OFFICE_AGENT_TOOL_SCOPE_INVALID', 'Select one project and between 1 and 10 saved project credentials for this AI Employee')
  }

  let policy: Awaited<ReturnType<typeof loadAgentToolPolicy>>
  try {
    policy = await loadAgentToolPolicy(input.orgId)
  } catch (error) {
    if (error instanceof AgentToolPolicyUnavailableError) {
      throw new OfficeRuntimeError('OFFICE_AGENT_TOOL_POLICY_UNAVAILABLE', 'Organization agent tool policy is unavailable; no tools were enabled', true)
    }
    throw error
  }

  const allowedReadOperations: Record<string, string[]> = {}
  const allowedProposalOperations: Record<string, string[]> = {}
  const effectivePermissions: Record<string, ToolPermission> = {}
  for (const [integrationId, operations] of Object.entries(SAFE_AGENT_READ_OPERATIONS)) {
    const permissionKey = OFFICE_READ_PERMISSION_KEYS[integrationId]
    if (!permissionKey || checkToolPermission(input.role, permissionKey) !== 'autonomous') continue
    allowedReadOperations[integrationId] = [...operations]
    effectivePermissions[permissionKey] = 'autonomous'
  }
  if (policy.proposalsEnabled) {
    for (const [integrationId, operations] of Object.entries(SAFE_AGENT_PROPOSAL_OPERATIONS)) {
      const permissionMap = OFFICE_PROPOSAL_PERMISSION_KEYS[integrationId] || {}
      const allowed = operations.filter(operation => {
        const permissionKey = permissionMap[operation]
        return Boolean(permissionKey) && checkToolPermission(input.role, permissionKey) === 'require_approval'
      })
      if (allowed.length) {
        allowedProposalOperations[integrationId] = allowed
        for (const operation of allowed) effectivePermissions[permissionMap[operation]] = 'require_approval'
      }
    }
  }

  const common = {
    orgId: input.orgId, userId: input.userId, projectId, credentialIds, runId: input.runId,
    allowedIntegrations: policy.allowedIntegrations, allowedResources: policy.allowedResources,
  }
  try {
    const readTools = await buildReadOnlyAgentTools({ ...common, signal: input.signal })
    const roleFilteredReads = readTools.filter(tool =>
      Object.entries(allowedReadOperations).some(([integrationId, operations]) =>
        operations.some(operation => tool.name.startsWith(`read_${integrationId}_${operation}_`)),
      ),
    )
    const proposalTools = Object.keys(allowedProposalOperations).length > 0
      ? await buildAgentActionProposalTools({ ...common, allowedProposalOperations })
      : []
    const allTools = [...roleFilteredReads, ...proposalTools]
    if (allTools.length === 0) {
      throw new OfficeRuntimeError('OFFICE_AGENT_NO_PERMITTED_TOOLS', 'The selected project credentials do not provide operations permitted by this Office Agent role and organization policy')
    }
    const limited = limitToolCalls(allTools, policy.maxToolCalls)
    return { tools: limited.tools, readTools: roleFilteredReads, permissions: effectivePermissions, maxIterations: policy.maxIterations }
  } catch (error) {
    if (error instanceof OfficeRuntimeError) throw error
    if (error instanceof AgentToolBrokerError) {
      throw new OfficeRuntimeError(`OFFICE_AGENT_TOOLS_${error.code}`, error.message, error.code === 'DATABASE_UNAVAILABLE')
    }
    throw new OfficeRuntimeError('OFFICE_AGENT_TOOLS_UNAVAILABLE', 'Could not initialize the selected Office Agent tools', true)
  }
}

/**
 * Build the delegate_task tool for an office workflow AI node whose role has
 * active direct reports. Specialists mirror the interactive hire flow: they
 * receive only read tools their role's permission matrix grants (both the
 * capability-key and hashed-name vocabularies), may run their own preferred
 * model when configured, reserve their own budget, and are recorded in the
 * delegation provenance ledger. Delegation-unsafe tools (approval proposals)
 * are never lendable because only readTools are passed in.
 */
async function buildOfficeDelegationTool(input: {
  role: OfficeAgentRole
  orgId: string
  userId: string
  memberId: string
  runId: string
  workspaceName: string
  grantableTools: ToolDef[]
  parentConfig: LLMConfig
  deadlineAt: number
  signal: AbortSignal
}): Promise<ToolDef | null> {
  if (input.grantableTools.length === 0) return null
  let reports: OfficeAgentRole[]
  try {
    reports = await listOfficeDirectReports(input.role.id, input.orgId)
  } catch (error) {
    logger.warn({ error, orgId: input.orgId, roleId: input.role.id }, 'Office direct reports unavailable; delegation disabled for this node')
    return null
  }
  if (reports.length === 0) return null

  const departmentIds = [...new Set(reports.map(role => role.departmentId).filter((id): id is string => Boolean(id)))]
  const departmentById = new Map<string, string>()
  if (departmentIds.length > 0) {
    const { data } = await supabaseAdmin.from('virtual_office_departments').select('id,name')
      .eq('org_id', input.orgId).in('id', departmentIds).eq('status', 'active')
    for (const row of data || []) departmentById.set(String(row.id), String(row.name || 'Unassigned department'))
  }
  const roleById = new Map(reports.map(role => [role.id, role] as const))
  const specialists: DelegationSpecialist[] = reports.map(role => ({
    id: role.id,
    name: role.name,
    roleType: role.roleType,
    systemPrompt: buildSystemPrompt(role.systemPromptTemplate || DEFAULT_SYSTEM_PROMPT_TEMPLATE, {
      agentName: role.name,
      agentRole: role.roleType.replace(/_/g, ' '),
      workspaceName: input.workspaceName,
      injectedKbContext: '',
      toolPermissions: role.toolPermissions,
      departmentName: role.departmentId ? departmentById.get(role.departmentId) || 'Unassigned department' : 'Unassigned department',
      managerName: roleById.get(role.id)?.name || input.role.name,
    }),
    allowedToolNames: input.grantableTools
      .filter(tool => officeToolPermissionMatches(tool.name, role.toolPermissions))
      .slice(0, 20)
      .map(tool => tool.name),
    ...(role.usePreferredModel && role.preferredModel
      ? { model: role.preferredModel, ...(role.preferredProvider ? { provider: role.preferredProvider } : {}) }
      : {}),
  }))

  const assertDelegationAlive = async (record: { childRunId: string; parentRunId: string }) => {
    const [{ data: root }, { data: parent }, { data: child }] = await Promise.all([
      supabaseAdmin.from('agent_runs').select('id').eq('id', input.runId).eq('org_id', input.orgId).eq('status', 'running').maybeSingle(),
      supabaseAdmin.from('agent_delegation_runs').select('child_run_id').eq('org_id', input.orgId).eq('child_run_id', record.parentRunId).eq('status', 'running').maybeSingle(),
      supabaseAdmin.from('agent_delegation_runs').select('child_run_id').eq('org_id', input.orgId).eq('child_run_id', record.childRunId).eq('status', 'running').maybeSingle(),
    ])
    if (!root?.id || !parent?.child_run_id || !child?.child_run_id) {
      throw Object.assign(new Error('The delegated run is no longer active'), { code: 'RUN_INTERRUPTED' })
    }
  }

  return createDelegationTool({
    parentRunId: input.runId,
    depth: 0,
    config: input.parentConfig,
    grantableTools: input.grantableTools,
    specialists,
    // Office workflow delegation stays at depth 1: specialists do not get their
    // own reporting layers inside a workflow run (bounded, predictable).
    specialistsForRole: () => [],
    signal: input.signal,
    deadlineAt: input.deadlineAt,
    reserveBudget: async (childRunId, tokens) => {
      try {
        const result = await reserveAiRunBudget(input.orgId, childRunId, tokens, {
          operation: 'virtual_office_delegation', provider: input.parentConfig.provider, model: input.parentConfig.model,
        })
        return result.allowed
      } catch (error) {
        logger.error({ error, orgId: input.orgId, childRunId }, 'Office delegation budget reservation failed; child refused')
        return false
      }
    },
    settleBudget: async (childRunId, actualTokens, status, usage) => {
      try {
        await finalizeAiRunBudget(input.orgId, childRunId, actualTokens, status, usage ? settlementUsage(usage) : {})
      } catch (error) {
        logger.error({ error, orgId: input.orgId, childRunId }, 'Office delegation budget settlement failed')
      }
    },
    onChildStarted: async record => {
      const { error } = await supabaseAdmin.from('agent_delegation_runs').insert({
        child_run_id: record.childRunId, org_id: input.orgId, parent_run_id: record.parentRunId,
        depth: record.depth, tool_names: record.toolNames.slice(0, 20), status: 'running',
        ...(record.specialistRoleId ? { office_role_id: record.specialistRoleId } : {}),
      })
      if (error) {
        logger.error({ error, orgId: input.orgId, childRunId: record.childRunId }, 'Office delegation provenance could not be recorded')
        throw Object.assign(new Error('The delegated run state is unavailable'), { code: 'RUN_STATE_UNAVAILABLE' })
      }
      // Give the specialist its own desk next to the manager's desk so the
      // floor can draw the live delegation line. Best-effort, non-blocking.
      try {
        const { provisionAgentDesk } = await import('@/services/virtual-office-agent-desks')
        await provisionAgentDesk({
          orgId: input.orgId,
          agentRunId: record.childRunId,
          memberId: input.memberId,
          model: record.model || input.parentConfig.model,
          provider: input.parentConfig.provider,
          parentRunId: record.parentRunId,
        })
      } catch (deskError) {
        logger.warn({ deskError, childRunId: record.childRunId }, 'Specialist desk provisioning failed (non-blocking)')
      }
    },
    onChildFinished: async (record, outcome, trace) => {
      const { data, error } = await supabaseAdmin.from('agent_delegation_runs').update({
        status: outcome.status,
        error_code: outcome.code ? outcome.code.slice(0, 80) : null,
        total_tokens: outcome.totalTokens ?? null,
        tool_calls: outcome.toolCalls ?? null,
        ...(trace ? { trace } : {}),
        finished_at: new Date().toISOString(),
      }).eq('org_id', input.orgId).eq('child_run_id', record.childRunId).eq('status', 'running').select('child_run_id').maybeSingle()
      if (error) {
        logger.error({ error, orgId: input.orgId, childRunId: record.childRunId }, 'Office delegation outcome could not be recorded')
        throw Object.assign(new Error('The delegated run state is unavailable'), { code: 'RUN_STATE_UNAVAILABLE' })
      }
      // Best-effort desk lifecycle for the specialist desk.
      try {
        const { completeAgentDesk } = await import('@/services/virtual-office-agent-desks')
        await completeAgentDesk({
          orgId: input.orgId,
          agentRunId: record.childRunId,
          status: outcome.status === 'completed' ? 'completed' : 'failed',
          toolCalls: outcome.toolCalls ?? 0,
          totalTokens: outcome.totalTokens ?? 0,
        })
      } catch (deskError) {
        logger.warn({ deskError, childRunId: record.childRunId }, 'Specialist desk completion failed (non-blocking)')
      }
      return Boolean(data?.child_run_id)
    },
    beforeModelCall: async record => {
      await assertDelegationAlive({ childRunId: record.childRunId, parentRunId: record.parentRunId })
      await assertModelStillAllowed({
        orgId: input.orgId, provider: input.parentConfig.provider,
        model: record.model || input.parentConfig.model,
        estimatedInputTokens: 512, maxOutputTokens: DEFAULT_DELEGATION_LIMITS.childMaxTokens, task: 'agent',
      })
    },
  })
}

async function executeOfficeAgentNode(
  config: Record<string, unknown>,
  context: Record<string, unknown>,
  input: { orgId: string; runId: string; createdBy: string | null; signal: AbortSignal },
): Promise<Record<string, unknown>> {
  const roleId = typeof config.roleId === 'string' ? config.roleId.trim() : ''
  if (!roleId || roleId.length > 200) throw new OfficeRuntimeError('OFFICE_AGENT_ROLE_REQUIRED', 'Choose an Office Agent role for this node')
  const role = await getOfficeAgentRole(roleId, input.orgId)
  if (!role || role.status !== 'active') throw new OfficeRuntimeError('OFFICE_AGENT_ROLE_UNAVAILABLE', 'The selected Office Agent role is missing or disabled')

  const taskValue = config.task ?? config.prompt
  const task = typeof taskValue === 'string' ? String(interpolate(taskValue, context)).trim() : ''
  if (!task || task.length > 100_000) throw new OfficeRuntimeError('OFFICE_AGENT_TASK_INVALID', 'AI Employee task must contain 1–100,000 characters')

  const preferredProvider = typeof config.provider === 'string' ? config.provider.trim().toLowerCase() : ''
  if (preferredProvider && !['openai', 'anthropic'].includes(preferredProvider)) {
    throw new OfficeRuntimeError('OFFICE_AGENT_PROVIDER_UNSUPPORTED', 'Office Agents currently support OpenAI and Anthropic')
  }
  const keys = await loadStoredProviderKeys(input.orgId)
  const provider = preferredProvider || (keys.has('openai') ? 'openai' : keys.has('anthropic') ? 'anthropic' : '')
  const apiKey = provider ? keys.get(provider) : undefined
  if (!provider || !apiKey) throw new OfficeRuntimeError('OFFICE_AGENT_PROVIDER_CREDENTIAL_MISSING', 'Connect one unique OpenAI or Anthropic API key in LaylaFlow Credentials before running this AI Employee')

  const model = normalizeAiModelId(provider, typeof config.model === 'string' && config.model.trim()
    ? config.model.trim()
    : provider === 'anthropic' ? 'claude-sonnet-5-5' : 'gpt-4o-mini')
  const temperature = config.temperature === undefined ? 0.7 : Number(config.temperature)
  const maxTokens = config.maxTokens === undefined ? 2048 : Number(config.maxTokens)
  const maxIterations = config.maxIterations === undefined ? 6 : Number(config.maxIterations)
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw new OfficeRuntimeError('OFFICE_AGENT_CONFIG_INVALID', 'AI Employee temperature must be between 0 and 2')
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 16384) throw new OfficeRuntimeError('OFFICE_AGENT_CONFIG_INVALID', 'AI Employee maxTokens must be between 1 and 16,384')
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 20) throw new OfficeRuntimeError('OFFICE_AGENT_CONFIG_INVALID', 'AI Employee maxIterations must be between 1 and 20')

  const keysForKnowledge = keys.get('openai')
  const knowledge = await buildAgentKnowledgeContext({
    orgId: input.orgId, knowledgeBaseIds: role.knowledgeBaseIds, task, openaiKey: keysForKnowledge,
  })
  const { data: organization, error: organizationError } = await supabaseAdmin.from('organizations')
    .select('name').eq('id', input.orgId).maybeSingle()
  if (organizationError) throw new OfficeRuntimeError('OFFICE_AGENT_ORGANIZATION_UNAVAILABLE', 'Could not load the organization for this AI Employee', true)

  const [departmentResult, managerRole] = await Promise.all([
    supabaseAdmin.from('virtual_office_departments').select('name')
      .eq('org_id', input.orgId).eq('id', role.departmentId || '__unassigned__').eq('status', 'active').maybeSingle(),
    role.managerRoleId ? getOfficeAgentRole(role.managerRoleId, input.orgId) : Promise.resolve(null),
  ])
  if (role.departmentId && departmentResult.error) {
    throw new OfficeRuntimeError('OFFICE_AGENT_DEPARTMENT_UNAVAILABLE', 'Could not load this AI Employee department', true)
  }
  if (role.departmentId && !departmentResult.data) {
    throw new OfficeRuntimeError('OFFICE_AGENT_DEPARTMENT_UNAVAILABLE', 'This AI Employee department is no longer active')
  }
  if (role.managerRoleId && (!managerRole || managerRole.status !== 'active')) {
    throw new OfficeRuntimeError('OFFICE_AGENT_MANAGER_UNAVAILABLE', 'This AI Employee manager is no longer active')
  }

  // Actor attribution is deterministic and auditable: the run creator (whoever
  // queued this execution) is preferred, then the admin who hired the AI
  // Employee role. A webhook or schedule run must never silently borrow the
  // credential scope of whichever owner happens to be the oldest, so if no
  // eligible candidate exists the node fails closed instead of guessing.
  const actorCandidates = [...new Set([input.createdBy, role.createdBy].filter((id): id is string => typeof id === 'string' && id.length > 0))]
  let actor: { user_id: string; role: string } | null = null
  for (const candidate of actorCandidates) {
    const { data, error } = await supabaseAdmin.from('organization_members')
      .select('user_id,role').eq('org_id', input.orgId).eq('user_id', candidate)
      .eq('status', 'active').in('role', ['owner', 'admin']).limit(1).maybeSingle()
    if (error) throw new OfficeRuntimeError('OFFICE_AGENT_ACTOR_UNAVAILABLE', 'Could not verify an authorized Office Agent operator', true)
    if (data?.user_id) { actor = { user_id: String(data.user_id), role: String(data.role) }; break }
  }
  if (!actor?.user_id) {
    throw new OfficeRuntimeError(
      'OFFICE_AGENT_ACTOR_UNAVAILABLE',
      'This AI Employee needs an active owner or administrator who either triggered the run or hired the role. Ask an administrator to re-hire the role before triggering it again.',
    )
  }

  const agentRunId = crypto.randomUUID()
  const officeTools = await buildOfficeAgentTools({
    config, role, orgId: input.orgId, userId: actor.user_id, runId: agentRunId, signal: input.signal,
  })
  // Manager roles with active direct reports may delegate subtasks to them
  // from inside the workflow run (blueprint: hierarchical multi-agent design).
  let delegationTool: ToolDef | null = null
  try {
    const { data: memberRow } = await supabaseAdmin.from('organization_members').select('id')
      .eq('org_id', input.orgId).eq('user_id', actor.user_id).eq('status', 'active').maybeSingle()
    if (memberRow?.id) {
      delegationTool = await buildOfficeDelegationTool({
        role,
        orgId: input.orgId,
        userId: actor.user_id,
        memberId: String(memberRow.id),
        runId: agentRunId,
        workspaceName: String(organization?.name || 'your workspace'),
        grantableTools: officeTools.readTools,
        parentConfig: { provider: provider as LLMConfig['provider'], model, apiKey, temperature, maxTokens },
        deadlineAt: Date.now() + 5 * 60_000,
        signal: input.signal,
      })
    }
  } catch (delegationError) {
    // Delegation is an enhancement: a lookup failure must not fail the node.
    logger.warn({ delegationError, orgId: input.orgId, roleId: role.id }, 'Office delegation tool unavailable for this run')
  }
  const effectiveTools = delegationTool ? [...officeTools.tools, delegationTool] : officeTools.tools
  const systemPrompt = buildSystemPrompt(role.systemPromptTemplate || DEFAULT_SYSTEM_PROMPT_TEMPLATE, {
    agentName: role.name,
    agentRole: role.roleType.replace(/_/g, ' '),
    workspaceName: String(organization?.name || 'your workspace'),
    injectedKbContext: knowledge.context,
    toolPermissions: officeTools.permissions,
    departmentName: departmentResult.data?.name ? String(departmentResult.data.name) : 'Unassigned department',
    managerName: managerRole?.name || 'office owner',
  })
  const estimatedInputTokens = Math.max(1, Math.ceil((systemPrompt.length + task.length + 512) / 3))
  const taskGate = checkAiModelTask({ provider, model, task: 'agent', estimatedInputTokens, maxOutputTokens: maxTokens })
  if (!taskGate.ok) throw new OfficeRuntimeError(taskGate.code, taskGate.message)
  const modelGate = await gateAiModel({ orgId: input.orgId, provider, model, estimatedInputTokens, maxOutputTokens: maxTokens, task: 'agent' })
  if (!modelGate.ok) throw new OfficeRuntimeError(modelGate.code, modelGate.message, modelGate.status === 503)

  const effectiveMaxIterations = officeTools.maxIterations === null
    ? maxIterations
    : Math.min(maxIterations, officeTools.maxIterations)
  const requestedBudget = Math.min(327_680, Math.max(1, effectiveMaxIterations * (estimatedInputTokens + maxTokens)))
  const trace = createTraceRecorder()
  let reservationMade = false
  let usage: ReActResult['totalTokens'] | undefined
  let auditStarted = false
  try {
    await startAgentRunAudit({
      runId: agentRunId, orgId: input.orgId, userId: actor.user_id,
      provider: provider as 'openai' | 'anthropic', model, enabledToolCount: effectiveTools.length,
    })
    auditStarted = true
    const reservation = await reserveAiRunBudget(input.orgId, agentRunId, requestedBudget, {
      operation: 'virtual_office_agent', provider, model,
    })
    if (!reservation.allowed) {
      throw new OfficeRuntimeError('OFFICE_AGENT_BUDGET_EXCEEDED', reservation.message || 'The organization AI usage budget is exhausted')
    }
    reservationMade = true
    const llmConfig: LLMConfig = {
      provider: provider as LLMConfig['provider'], model, apiKey, temperature, maxTokens,
    }
    const deadlineAt = Date.now() + 5 * 60_000
    const result = await createAgentRun({
      config: llmConfig,
      systemPrompt,
      userMessage: task,
      tools: effectiveTools,
      maxIterations: effectiveMaxIterations,
      context,
      signal: input.signal,
      deadlineAt,
      tokenCeiling: requestedBudget + 256,
      usageSink: nextUsage => { usage = nextUsage },
      onStep: trace.onStep,
      beforeProviderCall: async () => {
        if (input.signal.aborted) throw Object.assign(new Error('Office run cancelled'), { code: 'AGENT_CANCELLED' })
        await assertAgentRunActive({ runId: agentRunId, orgId: input.orgId, userId: actor!.user_id })
        await assertModelStillAllowed({ orgId: input.orgId, provider, model, estimatedInputTokens, maxOutputTokens: maxTokens, task: 'agent' })
      },
    })
    const auditCommitted = await finishAgentRunAudit({
      runId: agentRunId, orgId: input.orgId, userId: actor.user_id, status: 'completed',
      toolCount: result.iterations.filter(iteration => Boolean(iteration.action)).length,
      promptTokens: result.totalTokens.promptTokens,
      completionTokens: result.totalTokens.completionTokens,
      totalTokens: result.totalTokens.totalTokens,
      cacheReadInputTokens: result.totalTokens.cacheReadInputTokens,
      cacheWrite5mInputTokens: result.totalTokens.cacheWrite5mInputTokens,
      cacheWrite1hInputTokens: result.totalTokens.cacheWrite1hInputTokens,
      cacheWrite30mInputTokens: result.totalTokens.cacheWrite30mInputTokens,
      cacheWrite12hInputTokens: result.totalTokens.cacheWrite12hInputTokens,
      usageReported: result.totalTokens.usageReported,
      providerRequestIds: result.totalTokens.providerRequestIds,
      pricingRegion: result.totalTokens.pricingRegion,
      pricingTier: result.totalTokens.pricingTier,
      pricingRateType: result.totalTokens.pricingRateType,
      allowServerPricingScopeFallback: false,
      budgetReserved: true,
      trace: trace.build({ stopReason: 'answered', usageReported: result.totalTokens.usageReported }),
    })
    if (!auditCommitted) throw new OfficeRuntimeError('OFFICE_AGENT_AUDIT_FENCED', 'AI Employee result could not be committed')
    return {
      runId: agentRunId,
      roleId: role.id,
      roleName: role.name,
      provider,
      model,
      finalAnswer: result.finalAnswer,
      totalTokens: result.totalTokens.totalTokens,
      actions: result.iterations.filter(iteration => Boolean(iteration.action)).length,
      knowledgePassages: knowledge.used,
    }
  } catch (error) {
    const code = providerErrorCode(error)
    if (code === 'PROVIDER_OUTCOME_UNKNOWN') {
      await markAiRunProviderOutcomeUnknown(input.orgId, agentRunId).catch(markError => {
        logger.error({ error: markError, agentRunId }, 'Office Agent unknown provider outcome could not be recorded')
      })
    }
    if (auditStarted) {
      await finishAgentRunAudit({
        runId: agentRunId, orgId: input.orgId, userId: actor.user_id, status: 'failed',
        errorCode: error instanceof OfficeRuntimeError ? error.code : code,
        budgetReserved: reservationMade && code !== 'PROVIDER_OUTCOME_UNKNOWN',
        ...(reservationMade && usage ? {
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          totalTokens: usage.totalTokens,
          usageReported: usage.usageReported,
          providerRequestIds: usage.providerRequestIds,
          pricingRegion: usage.pricingRegion,
          pricingTier: usage.pricingTier,
          pricingRateType: usage.pricingRateType,
        } : {}),
        trace: trace.build({ stopReason: stopReasonFor(error) }),
      }).catch(auditError => logger.error({ error: auditError, agentRunId }, 'Office Agent failed-run audit could not be finalized'))
    }
    if (error instanceof OfficeRuntimeError) throw error
    if (code === 'PROVIDER_OUTCOME_UNKNOWN') throw new OfficeRuntimeError('OFFICE_AGENT_OUTCOME_UNKNOWN', 'AI provider outcome is unknown. Check provider usage before retrying this office run.')
    throw new OfficeRuntimeError('OFFICE_AGENT_EXECUTION_FAILED', 'AI Employee execution failed')
  } finally {
    clearExecutionCredentialCache(agentRunId)
  }
}

async function readResponseBounded(response: Response, limit: number): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel('response_too_large')
        throw new OfficeRuntimeError('HTTP_RESPONSE_TOO_LARGE', 'HTTP response exceeded the 96 KiB office limit')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder().decode(bytes)
}

async function waitForOfficeHttpRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new OfficeRuntimeError('HTTP_OUTCOME_UNKNOWN', 'HTTP request was interrupted before its retry')
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(new OfficeRuntimeError('HTTP_OUTCOME_UNKNOWN', 'HTTP request was interrupted before its retry'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Runs one connector operation through the same executor the workflow canvas uses, so the office gets the
 * same saved-credential scope checks, write-never-retried rule and social duplicate guard. A write that
 * fails is never replayed: the retry route does not list app_action as replayable.
 */
async function executeAppActionNode(config: Record<string, unknown>, context: Record<string, unknown>, signal: AbortSignal, scope: { orgId: string; runId: string; nodeId: string }): Promise<Record<string, unknown>> {
  const projectId = String(config.projectId || '').trim()
  const credentialId = String(config.credentialId || '').trim()
  const integration = String(config.integration || '').trim()
  const operation = String(config.operation || '').trim()
  if (!projectId || !credentialId || !integration || !operation) {
    throw new OfficeRuntimeError('APP_ACTION_CONFIG_INVALID', 'Choose a project, saved connection, app and operation for this step')
  }
  const { data: project, error: projectError } = await supabaseAdmin.from('projects')
    .select('id').eq('id', projectId).eq('org_id', scope.orgId).maybeSingle()
  if (projectError) throw new OfficeRuntimeError('APP_ACTION_SCOPE_UNAVAILABLE', 'Could not verify the project for this app action', true)
  if (!project) throw new OfficeRuntimeError('APP_ACTION_SCOPE_DENIED', 'The selected project does not belong to this organization')
  const output = await integrationActionExecutor.execute({
    node: { id: scope.nodeId, type: 'integration_action', data: { integration, operation, credentialId, input: isRecord(config.input) ? config.input : {} } },
    context, orgId: scope.orgId, projectId, executionId: scope.runId, signal,
  })
  if (output.error) throw new OfficeRuntimeError(output.error.code || 'APP_ACTION_FAILED', output.error.message, output.error.retryable === true)
  return output.output
}

async function executeHttpNode(config: Record<string, unknown>, context: Record<string, unknown>, signal: AbortSignal, scope: { orgId: string; runId: string }): Promise<Record<string, unknown>> {
  const urlValue = interpolate(config.url, context)
  if (typeof urlValue !== 'string' || !urlValue.trim() || urlValue.length > 2048) throw new OfficeRuntimeError('HTTP_URL_REQUIRED', 'HTTP Request node requires a URL up to 2,048 characters')
  let parsedUrl: URL
  try { parsedUrl = new URL(urlValue) } catch { throw new OfficeRuntimeError('HTTP_URL_INVALID', 'HTTP Request URL is invalid') }
  if (parsedUrl.username || parsedUrl.password) throw new OfficeRuntimeError('HTTP_URL_CREDENTIALS_BLOCKED', 'Do not embed credentials in an HTTP URL; select a saved credential instead')
  const credentialConfigured = typeof config.credentialId === 'string' && config.credentialId.trim().length > 0
  const allowInsecureHttp = parsedUrl.protocol === 'http:' && config.allowInsecureHttp === true && !credentialConfigured
  if (parsedUrl.protocol !== 'https:' && !allowInsecureHttp) {
    throw new OfficeRuntimeError('HTTP_HTTPS_REQUIRED', 'Use HTTPS. Plain HTTP is allowed only when explicitly enabled for a public endpoint without credentials.')
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') throw new OfficeRuntimeError('HTTP_PROTOCOL_BLOCKED', 'Only HTTPS endpoints are supported')
  const method = String(config.method || 'GET').toUpperCase()
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new OfficeRuntimeError('HTTP_METHOD_NOT_ALLOWED', 'HTTP Request method is not supported')
  const headers: Record<string, string> = {}
  const credentialId = typeof config.credentialId === 'string' ? config.credentialId.trim() : ''
  const projectId = typeof config.projectId === 'string' ? config.projectId.trim() : ''
  if (credentialId || projectId) {
    if (!credentialId || !projectId) throw new OfficeRuntimeError('HTTP_CREDENTIAL_REFERENCE_INVALID', 'Select both a project and a saved credential for this HTTP node')
    const { data: project, error: projectError } = await supabaseAdmin.from('projects')
      .select('id').eq('id', projectId).eq('org_id', scope.orgId).maybeSingle()
    if (projectError) throw new OfficeRuntimeError('HTTP_CREDENTIAL_SCOPE_UNAVAILABLE', 'Could not verify the saved credential project', true)
    if (!project) throw new OfficeRuntimeError('HTTP_CREDENTIAL_SCOPE_DENIED', 'The saved credential project does not belong to this organization')
    const credential = await resolveNodeCredential(scope.runId, projectId, { credentialId })
    if (!credential) throw new OfficeRuntimeError('HTTP_CREDENTIAL_UNAVAILABLE', 'The selected saved credential could not be resolved')
    const authType = String(credential.__authType || '')
    const pickSecret = (...keys: string[]) => {
      for (const key of keys) {
        const value = credential[key]
        if (typeof value === 'string' && value.trim()) return value.trim()
      }
      return ''
    }
    if (authType === 'api_key') {
      const secret = pickSecret('apiKey', 'api_key', 'token', 'accessToken', 'access_token', 'key')
      const headerName = typeof config.authHeaderName === 'string' && config.authHeaderName.trim() ? config.authHeaderName.trim() : 'X-API-Key'
      const prefix = typeof config.authPrefix === 'string' ? config.authPrefix.trim() : ''
      if (!secret || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,80}$/.test(headerName)) {
        throw new OfficeRuntimeError('HTTP_CREDENTIAL_INVALID', 'The selected API-key credential has no usable key or header configuration')
      }
      headers[headerName] = prefix ? `${prefix} ${secret}` : secret
    } else if (authType === 'bearer_token' || authType === 'oauth2') {
      const token = pickSecret('accessToken', 'access_token', 'token', 'apiKey', 'api_key')
      if (!token) throw new OfficeRuntimeError('HTTP_CREDENTIAL_INVALID', 'The selected credential has no usable bearer token')
      headers.Authorization = `Bearer ${token}`
    } else if (authType === 'basic_auth') {
      const username = pickSecret('username', 'user', 'email', 'identifier')
      const password = pickSecret('password', 'apiKey', 'api_key', 'key')
      if (!username || !password) throw new OfficeRuntimeError('HTTP_CREDENTIAL_INVALID', 'The selected basic-auth credential is missing its username or password')
      headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
    } else if (authType !== 'none') {
      throw new OfficeRuntimeError('HTTP_CREDENTIAL_TYPE_UNSUPPORTED', `HTTP Request does not support the '${authType}' credential type`)
    }
  }
  if (config.headers !== undefined && !isRecord(config.headers)) throw new OfficeRuntimeError('HTTP_HEADERS_INVALID', 'HTTP headers must be an object')
  for (const [name, rawValue] of Object.entries((config.headers || {}) as Record<string, unknown>)) {
    const normalizedHeaderName = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/_/g, '-')
    if (/(^|-)(authorization|proxy-authorization|cookie|set-cookie|api-key|api-token|auth-token|access-token|refresh-token|client-secret|secret|password|token)(-|$)/.test(normalizedHeaderName)) {
      throw new OfficeRuntimeError('HTTP_CREDENTIALS_UNSUPPORTED', 'Store authentication in an office credential connection; plaintext secret headers are not accepted')
    }
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,80}$/.test(name) || typeof rawValue !== 'string' || rawValue.length > 2000) {
      throw new OfficeRuntimeError('HTTP_HEADERS_INVALID', 'HTTP headers contain an invalid name or value')
    }
    const resolvedHeaderValue = String(interpolate(rawValue, context))
    if (/[\r\n]/.test(resolvedHeaderValue)) {
      throw new OfficeRuntimeError('HTTP_HEADERS_INVALID', 'HTTP header values must not contain line breaks')
    }
    headers[name] = resolvedHeaderValue
  }
  if (Object.values(headers).some(value => /[\r\n]/.test(value))) {
    throw new OfficeRuntimeError('HTTP_CREDENTIAL_INVALID', 'Resolved credential headers must not contain line breaks')
  }
  let body: string | undefined
  if (method !== 'GET' && method !== 'DELETE' && config.body !== undefined) {
    const resolved = interpolate(config.body, context)
    body = typeof resolved === 'string' ? resolved : JSON.stringify(resolved)
    if (Buffer.byteLength(body, 'utf8') > 128 * 1024) throw new OfficeRuntimeError('HTTP_REQUEST_TOO_LARGE', 'HTTP request body exceeds 128 KiB')
    if (typeof resolved !== 'string' && !headers['content-type'] && !headers['Content-Type']) headers['content-type'] = 'application/json'
  }
  const configuredTimeout = Number(config.timeoutMs ?? 15000)
  if (!Number.isInteger(configuredTimeout) || configuredTimeout < 1000 || configuredTimeout > MAX_NODE_TIMEOUT_MS) {
    throw new OfficeRuntimeError('HTTP_TIMEOUT_INVALID', 'HTTP timeout must be between 1,000 and 30,000 milliseconds')
  }
  const retryAttempts = Number(config.retryAttempts ?? 3)
  if (!Number.isInteger(retryAttempts) || retryAttempts < 1 || retryAttempts > 4) {
    throw new OfficeRuntimeError('HTTP_RETRY_ATTEMPTS_INVALID', 'HTTP retry attempts must be between 1 and 4')
  }
  // Automatic retries are enabled only for idempotent GET requests. Side-effecting
  // methods are never replayed after a provider may have accepted the request.
  const maxAttempts = method === 'GET' ? retryAttempts : 1
  const controller = new AbortController()
  const abort = () => controller.abort(signal.reason)
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('HTTP node timeout')), configuredTimeout)
  try {
    let response: Response | null = null
    const retryableHttpStatuses = new Set([408, 425, 429, 500, 502, 503, 504])
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      response = await safeFetch(urlValue, { method, headers, body, signal: controller.signal, redirect: 'manual' }, { allowHttp: allowInsecureHttp })
      if (method !== 'GET' || !retryableHttpStatuses.has(response.status) || attempt === maxAttempts) break

      const retryAfterHeader = response.headers.get('retry-after')
      let retryAfterMs = 0
      if (retryAfterHeader) {
        const seconds = Number(retryAfterHeader)
        retryAfterMs = Number.isFinite(seconds)
          ? Math.max(0, seconds * 1000)
          : Math.max(0, Date.parse(retryAfterHeader) - Date.now())
      }
      // Drain before retrying so response resources are released. The response is
      // still bounded to protect the worker from a hostile upstream.
      await readResponseBounded(response, MAX_HTTP_RESPONSE_BYTES)
      const exponentialBackoff = Math.min(2000, 250 * (2 ** (attempt - 1)))
      const delay = Math.min(2500, Math.max(exponentialBackoff, Math.min(retryAfterMs, 2500))) + Math.floor(Math.random() * 100)
      await waitForOfficeHttpRetry(delay, controller.signal)
    }
    if (!response) throw new OfficeRuntimeError('HTTP_OUTCOME_UNKNOWN', 'HTTP request did not return a response')
    const responseText = await readResponseBounded(response, MAX_HTTP_RESPONSE_BYTES)
    if (response.status >= 300 && response.status < 400) throw new OfficeRuntimeError('HTTP_REDIRECT_BLOCKED', 'HTTP redirects are blocked; use the final HTTPS destination directly')
    let responseBody: unknown = responseText
    if ((response.headers.get('content-type') || '').toLowerCase().includes('application/json') && responseText) {
      try { responseBody = JSON.parse(responseText) } catch { throw new OfficeRuntimeError('HTTP_JSON_INVALID', 'HTTP endpoint returned invalid JSON') }
    }
    const safeHeaders = Object.fromEntries([...response.headers.entries()].filter(([key]) => ['content-type', 'content-length', 'date', 'retry-after'].includes(key.toLowerCase())))
    return { status: response.status, ok: response.ok, headers: safeHeaders, body: responseBody }
  } catch (error) {
    if (error instanceof OfficeRuntimeError) throw error
    if (error instanceof UnsafeUrlError) throw new OfficeRuntimeError('HTTP_URL_UNSAFE', error.message)
    if (signal.aborted || controller.signal.aborted) throw new OfficeRuntimeError('HTTP_OUTCOME_UNKNOWN', 'HTTP request was interrupted; verify the remote outcome before retrying')
    throw new OfficeRuntimeError('HTTP_OUTCOME_UNKNOWN', 'HTTP request failed before its remote outcome could be confirmed')
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

export function validateOfficeWorkflowDefinition(definition: OfficeDefinition): { isValid: boolean; errors: string[] } {
  try {
    const ordered = topologicalOrder(definition)
    const triggerTypes = new Set(['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger'])
    const triggers = ordered.filter(node => triggerTypes.has(node.type))
    if (triggers.length === 0) return { isValid: false, errors: ['Add at least one manual, schedule, webhook or event trigger.'] }
    const errors: string[] = []
    for (const node of ordered) {
      if (node.type === 'condition' || node.type === 'decision') {
        for (const edge of definition.edges.filter(item => item.source === node.id)) {
          if (edge.sourcePort !== 'true' && edge.sourcePort !== 'false') {
            errors.push(`${node.label} connection '${edge.id}' must use a true or false output port.`)
          }
        }
      }
      if (node.type === 'switch') {
        const cases = Array.isArray(node.config.cases) ? node.config.cases : []
        if (cases.length < 1 || cases.length > 20) errors.push(`Switch '${node.label}' needs between 1 and 20 cases.`)
        if (cases.some(item => !isRecord(item) || !Object.prototype.hasOwnProperty.call(item, 'value'))) errors.push(`Every Switch case in '${node.label}' needs a value.`)
        const ports = new Set(cases.map((_item, index) => `case_${index + 1}`).concat('default'))
        for (const edge of definition.edges.filter(item => item.source === node.id)) {
          if (!edge.sourcePort || !ports.has(edge.sourcePort)) errors.push(`Switch connection '${edge.id}' must use a configured case or default output port.`)
        }
      }
      if (node.type === 'classifier') {
        const rules = Array.isArray(node.config.rules) ? node.config.rules : []
        if (rules.length < 1 || rules.length > 20) errors.push(`Classifier '${node.label}' needs between 1 and 20 rules.`)
        if (rules.some(item => !isRecord(item) || typeof item.label !== 'string' || !item.label.trim())) errors.push(`Every Classifier rule in '${node.label}' needs a label.`)
        const ports = new Set(rules.map((_item, index) => `case_${index + 1}`).concat('default'))
        for (const edge of definition.edges.filter(item => item.source === node.id)) {
          if (!edge.sourcePort || !ports.has(edge.sourcePort)) errors.push(`Classifier connection '${edge.id}' must use a configured rule or default output port.`)
        }
      }
      if (node.type === 'loop' || node.type === 'filter') {
        if (typeof node.config.items !== 'string' || !node.config.items.trim()) errors.push(`${node.label} needs an array path in its items setting.`)
      }
      if (node.type === 'store' || node.type === 'retrieve') {
        if (typeof node.config.key !== 'string' || !node.config.key.trim()) errors.push(`${node.label} needs a storage key.`)
        if (node.type === 'store' && node.config.value === undefined) errors.push(`Store '${node.label}' needs a value to persist.`)
      }
      if (node.type === 'ai_agent' || node.type === 'ai_assistant' || node.type === 'classifier') {
        if (typeof node.config.roleId !== 'string' || !node.config.roleId.trim()) errors.push(`${node.label} must be assigned an active Office Agent role.`)
      }
      if (node.type === 'assignment' && (typeof node.config.assignedToUserId !== 'string' || !node.config.assignedToUserId.trim())) {
        errors.push(`Assignment '${node.label}' must select an active organization member.`)
      }
      if (node.type === 'email') {
        for (const field of ['provider', 'projectId', 'credentialId', 'from', 'to', 'subject']) {
          if (typeof node.config[field] !== 'string' || !String(node.config[field]).trim()) errors.push(`Email '${node.label}' needs ${field}.`)
        }
        if (!['resend', 'sendgrid', 'postmark'].includes(String(node.config.provider))) errors.push(`Email '${node.label}' must use Resend, SendGrid or Postmark.`)
      }
      if (node.type === 'app_action') {
        for (const field of ['projectId', 'credentialId', 'integration', 'operation']) {
          if (typeof node.config[field] !== 'string' || !String(node.config[field]).trim()) errors.push(`App action '${node.label}' needs ${field}.`)
        }
        if (node.config.input !== undefined && !isRecord(node.config.input)) errors.push(`App action '${node.label}' input must be an object.`)
      }
      if (node.type === 'http_request' && typeof node.config.url !== 'string') errors.push(`HTTP Request '${node.label}' needs a URL.`)
      if (node.type === 'http_request' && typeof node.config.url === 'string' && !node.config.url.includes('{{')) {
        try {
          const endpoint = new URL(node.config.url)
          if (endpoint.username || endpoint.password) errors.push(`HTTP Request '${node.label}' must not embed credentials in its URL.`)
          else if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && node.config.allowInsecureHttp === true && !node.config.credentialId)) {
            errors.push(`HTTP Request '${node.label}' must use HTTPS unless a public HTTP endpoint is explicitly allowed.`)
          }
        } catch {
          errors.push(`HTTP Request '${node.label}' has an invalid URL.`)
        }
      }
      if (node.type === 'event_trigger' && (typeof node.config.eventName !== 'string' || !node.config.eventName.trim())) {
        errors.push(`Event Trigger '${node.label}' needs an eventName.`)
      }


    }
    return { isValid: errors.length === 0, errors }
  } catch (error) {
    return { isValid: false, errors: [error instanceof Error ? error.message : 'Office workflow graph is invalid'] }
  }
}

function officeOutputPorts(node: OfficeNode): Set<string> {
  if (node.type === 'condition' || node.type === 'decision') return new Set(['true', 'false'])
  if (node.type === 'switch') {
    const cases = Array.isArray(node.config.cases) ? node.config.cases : []
    return new Set([...cases.slice(0, 20).map((_item, index) => `case_${index + 1}`), 'default'])
  }
  if (node.type === 'classifier') {
    const rules = Array.isArray(node.config.rules) ? node.config.rules : []
    return new Set([...rules.slice(0, 20).map((_item, index) => `case_${index + 1}`), 'default'])
  }
  return new Set(['output'])
}

function topologicalOrder(definition: OfficeDefinition): OfficeNode[] {
  if (!Array.isArray(definition.nodes) || !Array.isArray(definition.edges) || definition.nodes.length < 1 || definition.nodes.length > 100 || definition.edges.length > 300) {
    throw new OfficeRuntimeError('OFFICE_GRAPH_INVALID', 'Office workflow graph is empty or exceeds its node and connection limits')
  }
  const byId = new Map<string, OfficeNode>()
  for (const node of definition.nodes) {
    if (!node?.id || byId.has(node.id)) throw new OfficeRuntimeError('OFFICE_GRAPH_INVALID', 'Office workflow contains duplicate node IDs')
    byId.set(node.id, node)
  }
  const indegree = new Map<string, number>(definition.nodes.map(node => [node.id, 0]))
  const outgoing = new Map<string, OfficeEdge[]>()
  const seenEdges = new Set<string>()
  for (const edge of definition.edges) {
    if (!edge?.id || seenEdges.has(edge.id) || !byId.has(edge.source) || !byId.has(edge.target) || edge.source === edge.target) {
      throw new OfficeRuntimeError('OFFICE_GRAPH_INVALID', 'Office workflow contains an invalid connection')
    }
    const sourceNode = byId.get(edge.source)!
    const sourcePort = edge.sourcePort || 'output'
    if (!officeOutputPorts(sourceNode).has(sourcePort)) {
      throw new OfficeRuntimeError('OFFICE_GRAPH_PORT_INVALID', `Connection '${edge.id}' uses an output port that does not exist on '${sourceNode.label}'`)
    }
    if (edge.targetPort && edge.targetPort !== 'input') {
      throw new OfficeRuntimeError('OFFICE_GRAPH_PORT_INVALID', `Connection '${edge.id}' targets an unsupported input port`)
    }
    seenEdges.add(edge.id)
    indegree.set(edge.target, (indegree.get(edge.target) || 0) + 1)
    outgoing.set(edge.source, [...(outgoing.get(edge.source) || []), edge])
  }
  const queue = definition.nodes.filter(node => indegree.get(node.id) === 0).sort((a, b) => a.id.localeCompare(b.id))
  const ordered: OfficeNode[] = []
  while (queue.length) {
    const node = queue.shift()!
    ordered.push(node)
    for (const edge of outgoing.get(node.id) || []) {
      const next = (indegree.get(edge.target) || 0) - 1
      indegree.set(edge.target, next)
      if (next === 0) {
        const candidate = byId.get(edge.target)!
        queue.push(candidate)
        queue.sort((a, b) => a.id.localeCompare(b.id))
      }
    }
  }
  if (ordered.length !== definition.nodes.length) throw new OfficeRuntimeError('OFFICE_GRAPH_CYCLE', 'Office workflow connections contain a cycle')
  return ordered
}

function outputSize(value: unknown): void {
  boundedJson(value, MAX_RESULT_BYTES, 'Node result')
}

async function recoverPendingOfficeRuns(): Promise<void> {
  const { data, error } = await supabaseAdmin.from('virtual_office_runs')
    .select('id,org_id').eq('status', 'queued').order('created_at', { ascending: true }).limit(RECOVERY_BATCH)
  if (error) {
    logger.error({ error }, 'Virtual Office pending-run recovery query failed')
    return
  }
  for (const run of data || []) {
    const jobId = `office-${String(run.id)}`
    try {
      const current = await getJobStatus(jobId)
      if (current && ['active', 'waiting', 'delayed', 'pending'].includes(current.status)) continue
      await requeue(QUEUE, jobId, { runId: String(run.id), orgId: String(run.org_id) })
    } catch (error) {
      logger.error({ error, runId: run.id }, 'Virtual Office run republish failed')
    }
  }
}

/**
 * Expire overdue approval requests (approval nodes with expiresInMinutes).
 * Each expired approval fences its run: a run still paused at the checkpoint
 * is failed with OFFICE_APPROVAL_EXPIRED, so no workflow can resume through
 * an approval that no longer exists. Driven by the worker recovery loop.
 */
async function expireStaleOfficeApprovals(): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin.rpc('expire_stale_virtual_office_approvals', { p_batch: 50 })
    if (error) {
      logger.error({ error }, 'Office approval expiry sweep failed')
      return
    }
    const expired = Number(Array.isArray(data) ? data[0] : data)
    if (Number.isFinite(expired) && expired > 0) {
      logger.info({ expired }, 'Expired overdue office approvals')
    }
  } catch (error) {
    logger.error({ error }, 'Office approval expiry sweep crashed')
  }
}

/**
 * Walk the workflow graph backwards from an approval node to find which
 * checkpoints a "send back with feedback" revision must reset. Returns every
 * non-trigger ancestor id (they re-run in topological order) plus the nearest
 * AI ancestor whose previous output is shown to the reviewer-rewritten agent.
 */
function upstreamRevisionReset(definition: OfficeDefinition, approvalNodeId: string): { resetIds: string[]; aiNodeId: string | null } {
  const byId = new Map(definition.nodes.map(node => [node.id, node] as const))
  const inbound = new Map<string, string[]>()
  for (const edge of definition.edges) inbound.set(edge.target, [...(inbound.get(edge.target) || []), edge.source])
  const visited = new Set<string>()
  const queue = [...(inbound.get(approvalNodeId) || [])]
  let aiNodeId: string | null = null
  while (queue.length) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)
    const node = byId.get(current)
    if (!node) continue
    if (!aiNodeId && (node.type === 'ai_agent' || node.type === 'ai_assistant' || node.type === 'classifier')) aiNodeId = current
    for (const parent of inbound.get(current) || []) if (!visited.has(parent)) queue.push(parent)
  }
  const resetIds = [...visited].filter(id => {
    const node = byId.get(id)
    return Boolean(node) && !TRIGGER_NODE_TYPES.includes(node!.type)
  })
  return { resetIds, aiNodeId }
}

async function handleOfficeRunJob(job: { id: string; data: Record<string, unknown> }): Promise<void> {
  const runId = typeof job.data.runId === 'string' ? job.data.runId : ''
  const orgId = typeof job.data.orgId === 'string' ? job.data.orgId : ''
  if (!runId || !orgId || !/^ofr-[0-9a-f-]{36}$/i.test(runId)) throw new OfficeRuntimeError('INVALID_JOB', 'Office execution job payload is invalid')
  const { data, error } = await supabaseAdmin.rpc('claim_virtual_office_run', {
    p_run_id: runId, p_org_id: orgId, p_worker_id: WORKER_ID, p_lease_seconds: LEASE_SECONDS,
  })
  if (error) throw new OfficeRuntimeError('LEASE_CLAIM_FAILED', 'Could not claim office execution', true)
  const row = Array.isArray(data) ? data[0] as OfficeLease | undefined : undefined
  if (!row) return // duplicate delivery or a terminal execution
  const leaseToken = row.lease_token
  const generation = Number(row.lease_generation)
  if (typeof leaseToken !== 'string' || !Number.isInteger(generation)) throw new OfficeRuntimeError('LEASE_INVALID', 'Office execution lease is invalid')
  const controller = new AbortController()
  let heartbeatBusy = false
  const heartbeat = setInterval(() => {
    if (heartbeatBusy || controller.signal.aborted) return
    heartbeatBusy = true
    void (async () => {
      try {
        const { data: active, error: heartbeatError } = await supabaseAdmin.rpc('heartbeat_virtual_office_run', {
          p_run_id: runId, p_worker_id: WORKER_ID, p_lease_token: leaseToken,
          p_lease_generation: generation, p_lease_seconds: LEASE_SECONDS,
        })
        if (heartbeatError || active !== true) {
          logger.error({ runId, heartbeatError }, 'Virtual Office execution lease was lost')
          controller.abort(new Error('OFFICE_LEASE_FENCED'))
        }
      } catch (error) {
        logger.error({ runId, error }, 'Virtual Office execution heartbeat failed')
        controller.abort(new Error('OFFICE_LEASE_FENCED'))
      } finally {
        heartbeatBusy = false
      }
    })()
  }, 5_000)
  heartbeat.unref?.()

  const fencedUpdate = async (patch: Record<string, unknown>) => {
    const { data: updated, error: updateError } = await supabaseAdmin.from('virtual_office_runs').update(patch)
      .eq('id', runId).eq('worker_id', WORKER_ID).eq('lease_token', leaseToken)
      .eq('lease_generation', generation).eq('status', 'running').select('id').maybeSingle()
    if (updateError || !updated) throw new OfficeRuntimeError('LEASE_FENCED', 'Office execution no longer owns its lease')
  }

  try {
    const definition = row.workflow_snapshot
    const ordered = topologicalOrder(definition)
    const { data: priorSteps, error: stepsError } = await supabaseAdmin.from('virtual_office_run_steps')
      .select('node_id,node_type,status,output').eq('run_id', runId).eq('org_id', orgId)
    if (stepsError) throw new OfficeRuntimeError('STEP_HISTORY_UNAVAILABLE', 'Could not read office node checkpoints', true)
    const completed = new Map<string, unknown>()
    for (const step of priorSteps || []) {
      if (step.status === 'running' && step.node_type === 'approval') {
        const { data: approval, error: approvalLookupError } = await supabaseAdmin.from('virtual_office_approvals')
          .select('id,status,resolved_by').eq('run_id', runId).eq('org_id', orgId).eq('node_id', step.node_id).maybeSingle()
        if (approvalLookupError) throw new OfficeRuntimeError('APPROVAL_LOOKUP_FAILED', 'Could not recover the office approval checkpoint', true)
        if (!approval) {
          await fencedUpdate({ status: 'outcome_unknown', error_code: 'OFFICE_APPROVAL_CHECKPOINT_MISSING', error_message: 'The approval checkpoint could not be recovered safely.', finished_at: new Date().toISOString(), lease_token: null, lease_expires_at: null })
          return
        }
        if (approval.status === 'pending') {
          const { error: recoverStepError } = await supabaseAdmin.from('virtual_office_run_steps').update({
            status: 'waiting_approval', output: { approvalId: String(approval.id) }, finished_at: null,
          }).eq('run_id', runId).eq('org_id', orgId).eq('node_id', step.node_id).eq('status', 'running')
          if (recoverStepError) throw new OfficeRuntimeError('APPROVAL_PERSISTENCE_FAILED', 'Could not recover the pending office approval checkpoint', true)
          await fencedUpdate({ status: 'waiting_approval', current_node_id: String(step.node_id), lease_token: null, lease_expires_at: null })
          return
        }
        if (approval.status === 'approved') {
          const approvalOutput = { approved: true, approvalId: String(approval.id), resolvedBy: approval.resolved_by ? String(approval.resolved_by) : null }
          const { error: recoverStepError } = await supabaseAdmin.from('virtual_office_run_steps').update({
            status: 'succeeded', output: approvalOutput, finished_at: new Date().toISOString(),
          }).eq('run_id', runId).eq('org_id', orgId).eq('node_id', step.node_id).eq('status', 'running')
          if (recoverStepError) throw new OfficeRuntimeError('APPROVAL_PERSISTENCE_FAILED', 'Could not recover the approved office checkpoint', true)
          completed.set(String(step.node_id), approvalOutput)
          continue
        }
        await supabaseAdmin.from('virtual_office_run_steps').update({
          status: 'failed', error_code: 'OFFICE_APPROVAL_REJECTED',
          error_message: 'A required office approval was rejected.', finished_at: new Date().toISOString(),
        }).eq('run_id', runId).eq('org_id', orgId).eq('node_id', step.node_id).eq('status', 'running')
        await fencedUpdate({ status: 'failed', error_code: 'OFFICE_APPROVAL_REJECTED', error_message: 'A required office approval was rejected.', finished_at: new Date().toISOString(), lease_token: null, lease_expires_at: null })
        return
      }
      if (step.status === 'running') {
        await fencedUpdate({ status: 'outcome_unknown', error_code: 'OFFICE_NODE_OUTCOME_UNKNOWN', error_message: 'A worker stopped during a node operation. Verify external effects before running the workflow again.', finished_at: new Date().toISOString(), lease_token: null, lease_expires_at: null })
        return
      }
      if (step.status === 'waiting_approval') {
        const { data: approval, error: approvalLookupError } = await supabaseAdmin.from('virtual_office_approvals')
          .select('id,status,resolved_by').eq('run_id', runId).eq('org_id', orgId).eq('node_id', step.node_id).maybeSingle()
        if (approvalLookupError) throw new OfficeRuntimeError('APPROVAL_LOOKUP_FAILED', 'Could not read the office approval decision', true)
        if (approval && approval.status === 'pending' && row.revision
          && typeof row.revision.approvalNodeId === 'string'
          && String(row.revision.approvalNodeId) === String(step.node_id)
          && typeof row.revision.feedback === 'string'
          && row.revision.feedback.trim().length > 0) {
          // "Send back with feedback": reset the producing upstream checkpoints
          // so the workflow re-runs them with the reviewer's feedback injected.
          // The approval step itself stays in place; when the revised result
          // reaches the approval node again it re-uses the pending approval row.
          const { resetIds, aiNodeId } = upstreamRevisionReset(definition, String(step.node_id))
          if (resetIds.length > 0) {
            const previous = aiNodeId ? (priorSteps || []).find(candidate => candidate.node_id === aiNodeId && candidate.status === 'succeeded') : undefined
            const prevOutput = previous?.output === undefined || previous?.output === null
              ? null
              : JSON.stringify(previous.output).slice(0, 8000)
            const { error: deleteError } = await supabaseAdmin.from('virtual_office_run_steps')
              .delete().eq('run_id', runId).eq('org_id', orgId).in('node_id', resetIds)
            if (deleteError) throw new OfficeRuntimeError('STEP_PERSISTENCE_FAILED', 'Could not reset the office revision checkpoints', true)
            await fencedUpdate({ revision: { ...row.revision, ...(prevOutput ? { prevOutput } : {}) } })
          }
          // Not completed: the topological loop re-executes the reset ancestors.
          continue
        }
        if (!approval || approval.status === 'pending') {
          await fencedUpdate({ status: 'waiting_approval', lease_token: null, lease_expires_at: null })
          return
        }
        if (approval.status !== 'approved') {
          await supabaseAdmin.from('virtual_office_run_steps').update({
            status: 'failed', error_code: 'OFFICE_APPROVAL_REJECTED',
            error_message: 'A required office approval was rejected.', finished_at: new Date().toISOString(),
          }).eq('run_id', runId).eq('org_id', orgId).eq('node_id', step.node_id)
          await fencedUpdate({ status: 'failed', error_code: 'OFFICE_APPROVAL_REJECTED', error_message: 'A required office approval was rejected.', finished_at: new Date().toISOString(), lease_token: null, lease_expires_at: null })
          return
        }
        const approvalOutput = { approved: true, approvalId: String(approval.id), resolvedBy: approval.resolved_by ? String(approval.resolved_by) : null }
        const { error: approvalStepError } = await supabaseAdmin.from('virtual_office_run_steps').update({
          status: 'succeeded', output: approvalOutput, finished_at: new Date().toISOString(),
        }).eq('run_id', runId).eq('org_id', orgId).eq('node_id', step.node_id).eq('status', 'waiting_approval')
        if (approvalStepError) throw new OfficeRuntimeError('APPROVAL_PERSISTENCE_FAILED', 'Could not checkpoint the approval decision', true)
        completed.set(String(step.node_id), approvalOutput)
        continue
      }
      if (step.status === 'succeeded') completed.set(String(step.node_id), step.output)
    }

    const nodeOutputs: Record<string, unknown> = Object.fromEntries(completed)
    let accumulatedNodeOutputBytes = Buffer.byteLength(JSON.stringify(nodeOutputs), 'utf8')
    const activeEdges = new Set<string>()
    const inbound = new Map<string, OfficeEdge[]>()
    for (const edge of definition.edges) inbound.set(edge.target, [...(inbound.get(edge.target) || []), edge])
    const context = { trigger: row.trigger_data, nodes: nodeOutputs }

    for (let position = 0; position < ordered.length; position += 1) {
      if (controller.signal.aborted) throw new OfficeRuntimeError('LEASE_FENCED', 'Office execution was interrupted')
      const node = ordered[position]
      if (completed.has(node.id)) {
        const priorOutput = nodeOutputs[node.id]
        if (node.type === 'condition' || node.type === 'decision' || node.type === 'switch' || node.type === 'classifier') {
          const branch = isRecord(priorOutput) && typeof priorOutput.branchPort === 'string'
            ? priorOutput.branchPort
            : isRecord(priorOutput) && typeof priorOutput.passed === 'boolean'
              ? (priorOutput.passed ? 'true' : 'false')
              : null
          for (const edge of definition.edges.filter(edge => edge.source === node.id && edge.sourcePort === branch)) activeEdges.add(edge.id)
        } else {
          for (const edge of definition.edges) if (edge.source === node.id) activeEdges.add(edge.id)
        }
        continue
      }
      const incoming = inbound.get(node.id) || []
      const parentEdges = incoming.filter(edge => activeEdges.has(edge.id))
      const isTrigger = TRIGGER_NODE_TYPES.includes(node.type)
      const triggerNodeId = typeof row.trigger_data._officeTrigger === 'object'
        && row.trigger_data._officeTrigger !== null
        && typeof (row.trigger_data._officeTrigger as Record<string, unknown>).nodeId === 'string'
        ? String((row.trigger_data._officeTrigger as Record<string, unknown>).nodeId)
        : typeof row.trigger_data.nodeId === 'string' ? row.trigger_data.nodeId : null
      const legacyManualTriggerId = definition.nodes.find(candidate => candidate.type === 'manual_trigger')?.id
      const triggerMatches = node.type === 'manual_trigger'
        ? row.trigger_type === 'manual' && (triggerNodeId ? triggerNodeId === node.id : node.id === legacyManualTriggerId)
        : node.type === 'schedule_trigger'
          ? row.trigger_type === 'schedule' && triggerNodeId === node.id
          : node.type === 'webhook_trigger'
            ? row.trigger_type === 'webhook' && triggerNodeId === node.id
            : node.type === 'event_trigger'
              ? row.trigger_type === 'event'
                && triggerNodeId === node.id
                && String(node.config.eventName || '').trim() === String(row.trigger_data.eventName || '').trim()
              : node.type === 'rss_trigger'
                ? row.trigger_type === 'schedule' && triggerNodeId === node.id
                : false
      if (isTrigger && !triggerMatches || (!isTrigger && incoming.length > 0 && parentEdges.length === 0) || (!isTrigger && incoming.length === 0)) {
        const { error: skippedError } = await supabaseAdmin.from('virtual_office_run_steps').upsert({
          run_id: runId, org_id: orgId, node_id: node.id, node_type: node.type,
          position, status: 'skipped', input: {}, output: null, finished_at: new Date().toISOString(),
        }, { onConflict: 'run_id,node_id' })
        if (skippedError) throw new OfficeRuntimeError('STEP_PERSISTENCE_FAILED', 'Could not record a skipped office node', true)
        continue
      }

      const resolvedConfig = interpolate(node.config, context) as Record<string, unknown>
      const input = { trigger: row.trigger_data, upstream: Object.fromEntries(parentEdges.map(edge => [edge.source, nodeOutputs[edge.source]])) }
      outputSize(input)
      const { error: beginError } = await supabaseAdmin.from('virtual_office_run_steps').upsert({
        run_id: runId, org_id: orgId, node_id: node.id, node_type: node.type,
        position, status: 'running', input, output: null, error_code: null, error_message: null,
        started_at: new Date().toISOString(), finished_at: null,
      }, { onConflict: 'run_id,node_id' })
      if (beginError) throw new OfficeRuntimeError('STEP_PERSISTENCE_FAILED', 'Could not checkpoint office node before execution', true)
      await fencedUpdate({ current_node_id: node.id })

      let result: unknown
      if (isTrigger) {
        result = row.trigger_data
      } else if (node.type === 'transform') {
        const mapping = isRecord(resolvedConfig.mapping) ? resolvedConfig.mapping : { value: resolvedConfig.value }
        result = Object.fromEntries(Object.entries(mapping).map(([key, value]) => [key, value]))
      } else if (node.type === 'condition' || node.type === 'decision') {
        const passed = conditionResult(resolvedConfig, context)
        const branchPort = passed ? 'true' : 'false'
        result = { passed, branchPort }
        for (const edge of definition.edges.filter(edge => edge.source === node.id && edge.sourcePort === branchPort)) activeEdges.add(edge.id)
      } else if (node.type === 'switch') {
        const selected = switchBranch(resolvedConfig, context)
        result = selected
        for (const edge of definition.edges.filter(edge => edge.source === node.id && edge.sourcePort === selected.branchPort)) activeEdges.add(edge.id)
      } else if (node.type === 'classifier') {
        const classification = await executeOfficeAgentNode({
          ...resolvedConfig,
          task: [
            'Classify the provided office event using the allowed labels.',
            `Allowed labels: ${(resolvedConfig.rules as Array<Record<string, unknown>>).map(rule => String(rule.label)).join(', ')}`,
            'Return one JSON object only: {"label":"one allowed label","confidence":0.0,"reason":"brief reason"}.',
            `Input: ${JSON.stringify(context)}`,
          ].join('\n'),
        }, context, { orgId, runId, createdBy: row.created_by, signal: controller.signal })
        let parsed: Record<string, unknown>
        try {
          const answerText = typeof classification.finalAnswer === 'string' ? classification.finalAnswer : JSON.stringify(classification.finalAnswer ?? '')
          const jsonMatch = answerText.match(/\{[\s\S]*\}/)
          parsed = jsonMatch ? JSON.parse(jsonMatch[0]) as Record<string, unknown> : {}
        } catch {
          throw new OfficeRuntimeError('OFFICE_CLASSIFIER_OUTPUT_INVALID', 'Classifier returned invalid JSON')
        }
        const rules = resolvedConfig.rules as Array<Record<string, unknown>>
        const matchedIndex = rules.findIndex(rule => rule.label === parsed.label)
        if (matchedIndex < 0) throw new OfficeRuntimeError('OFFICE_CLASSIFIER_LABEL_INVALID', 'Classifier returned a label that is not in the configured list')
        const confidence = Number(parsed.confidence)
        result = {
          label: String(parsed.label),
          confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : null,
          reason: typeof parsed.reason === 'string' ? parsed.reason.slice(0, 1000) : '',
          agentRunId: classification.runId,
          provider: classification.provider,
          model: classification.model,
          branchPort: `case_${matchedIndex + 1}`,
        }
        for (const edge of definition.edges.filter(edge => edge.source === node.id && edge.sourcePort === (result as Record<string, unknown>).branchPort)) activeEdges.add(edge.id)
      } else if (node.type === 'filter') {
        const values = requireBoundedArray(interpolate(resolvedConfig.items, context), 'Filter items', 500)
        const filtered = values.filter(item => conditionResult({
          value: resolvedConfig.valuePath ? resolvePath(item, String(resolvedConfig.valuePath)) : item,
          operator: String(resolvedConfig.operator || 'equals'),
          compareTo: resolvedConfig.compareTo,
        }, context))
        result = { items: filtered, count: filtered.length, removed: values.length - filtered.length }
      } else if (node.type === 'loop') {
        const values = requireBoundedArray(interpolate(resolvedConfig.items, context), 'Loop items', 200)
        const rawMapping = isRecord(node.config.mapping) ? node.config.mapping : { value: '{{loop.item}}' }
        const mapped = values.map((item, index) => interpolate(rawMapping, { ...context, loop: { item, index } }))
        result = { items: mapped, count: mapped.length }
      } else if (node.type === 'store') {
        const key = String(interpolate(resolvedConfig.key, context) ?? '').trim()
        if (!key || key.length > 160 || /[\u0000-\u001f\u007f]/.test(key)) throw new OfficeRuntimeError('OFFICE_STORE_KEY_INVALID', 'Store keys must be 1–160 safe characters')
        const value = interpolate(resolvedConfig.value, context)
        outputSize(value)
        const { error: storeError } = await supabaseAdmin.from('virtual_office_data_store').upsert({
          org_id: orgId, workflow_id: row.workflow_id, store_key: key, value,
          last_run_id: runId, last_node_id: node.id, updated_at: new Date().toISOString(),
        }, { onConflict: 'org_id,workflow_id,store_key' })
        if (storeError) throw new OfficeRuntimeError('OFFICE_STORE_PERSISTENCE_FAILED', 'Could not persist the office workflow value', true)
        result = { key, stored: true }
      } else if (node.type === 'retrieve') {
        const key = String(interpolate(resolvedConfig.key, context) ?? '').trim()
        if (!key || key.length > 160 || /[\u0000-\u001f\u007f]/.test(key)) throw new OfficeRuntimeError('OFFICE_STORE_KEY_INVALID', 'Retrieve keys must be 1–160 safe characters')
        const { data: stored, error: retrieveError } = await supabaseAdmin.from('virtual_office_data_store')
          .select('value,updated_at,last_run_id,last_node_id')
          .eq('org_id', orgId).eq('workflow_id', row.workflow_id).eq('store_key', key).maybeSingle()
        if (retrieveError) throw new OfficeRuntimeError('OFFICE_STORE_LOOKUP_FAILED', 'Could not retrieve the office workflow value', true)
        result = stored ? { key, found: true, value: stored.value, updatedAt: stored.updated_at } : { key, found: false, value: null }
      } else if (node.type === 'http_request') {
        result = await executeHttpNode(resolvedConfig, context, controller.signal, { orgId, runId })
      } else if (node.type === 'app_action') {
        result = await executeAppActionNode(resolvedConfig, context, controller.signal, { orgId, runId, nodeId: node.id })
      } else if (node.type === 'email') {
        const provider = String(resolvedConfig.provider || '')
        const toRaw = resolvedConfig.to
        const recipients = Array.isArray(toRaw) ? toRaw.map(String) : [String(toRaw || '')]
        const from = String(resolvedConfig.from || '').trim()
        const subject = String(resolvedConfig.subject || '').trim()
        const textBody = typeof resolvedConfig.text === 'string' ? resolvedConfig.text : ''
        const htmlBody = typeof resolvedConfig.html === 'string' ? resolvedConfig.html : ''
        const safeEmail = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/
        if (!safeEmail.test(from) || recipients.length < 1 || recipients.length > 20 || recipients.some(email => !safeEmail.test(email.trim()))) {
          throw new OfficeRuntimeError('OFFICE_EMAIL_ADDRESS_INVALID', 'Enter a valid sender address and between 1 and 20 recipient email addresses')
        }
        if (!subject || subject.length > 200 || (!textBody && !htmlBody) || textBody.length > 20000 || htmlBody.length > 50000) {
          throw new OfficeRuntimeError('OFFICE_EMAIL_CONTENT_INVALID', 'Email subject and a text or HTML body are required within the supported size limits')
        }
        const emailConfig: Record<string, unknown> = {
          method: 'POST',
          projectId: resolvedConfig.projectId,
          credentialId: resolvedConfig.credentialId,
          timeoutMs: resolvedConfig.timeoutMs ?? 15000,
          headers: { 'content-type': 'application/json' },
        }
        if (provider === 'resend') {
          emailConfig.url = 'https://api.resend.com/emails'
          emailConfig.authHeaderName = 'Authorization'
          emailConfig.authPrefix = 'Bearer'
          emailConfig.body = { from, to: recipients, subject, ...(textBody ? { text: textBody } : {}), ...(htmlBody ? { html: htmlBody } : {}) }
        } else if (provider === 'sendgrid') {
          emailConfig.url = 'https://api.sendgrid.com/v3/mail/send'
          emailConfig.authHeaderName = 'Authorization'
          emailConfig.authPrefix = 'Bearer'
          emailConfig.body = {
            personalizations: [{ to: recipients.map(email => ({ email })) }],
            from: { email: from }, subject,
            content: [
              ...(textBody ? [{ type: 'text/plain', value: textBody }] : []),
              ...(htmlBody ? [{ type: 'text/html', value: htmlBody }] : []),
            ],
          }
        } else if (provider === 'postmark') {
          emailConfig.url = 'https://api.postmarkapp.com/email'
          emailConfig.authHeaderName = 'X-Postmark-Server-Token'
          emailConfig.authPrefix = ''
          emailConfig.body = { From: from, To: recipients.join(','), Subject: subject, ...(textBody ? { TextBody: textBody } : {}), ...(htmlBody ? { HtmlBody: htmlBody } : {}) }
        } else {
          throw new OfficeRuntimeError('OFFICE_EMAIL_PROVIDER_UNSUPPORTED', 'Email provider is not supported')
        }
        const delivery = await executeHttpNode(emailConfig, context, controller.signal, { orgId, runId })
        if (delivery.ok !== true) throw new OfficeRuntimeError('OFFICE_EMAIL_PROVIDER_REJECTED', `Email provider rejected the message (HTTP ${String(delivery.status)})`)
        const providerBody = isRecord(delivery.body) ? delivery.body : {}
        result = { provider, accepted: true, status: delivery.status, messageId: providerBody.id || providerBody.messageId || providerBody.MessageID || null, recipientCount: recipients.length }
      } else if (node.type === 'assignment') {
        const assigneeUserId = String(resolvedConfig.assignedToUserId || '').trim()
        const { data: assignee, error: assigneeError } = await supabaseAdmin.from('organization_members')
          .select('user_id').eq('org_id', orgId).eq('user_id', assigneeUserId).eq('status', 'active').maybeSingle()
        if (assigneeError) throw new OfficeRuntimeError('OFFICE_ASSIGNMENT_MEMBER_LOOKUP_FAILED', 'Could not verify the assigned organization member', true)
        if (!assignee) throw new OfficeRuntimeError('OFFICE_ASSIGNMENT_MEMBER_UNAVAILABLE', 'The selected assignee is no longer an active organization member')
        const title = String(interpolate(resolvedConfig.title || node.label, context)).trim().slice(0, 200) || node.label
        const descriptionValue = interpolate(resolvedConfig.description ?? resolvedConfig.details ?? '', context)
        const description = (typeof descriptionValue === 'string' ? descriptionValue : JSON.stringify(descriptionValue)).slice(0, 8000)
        const proposedTaskId = `oft-${crypto.randomUUID()}`
        const { data: createdTask, error: taskInsertError } = await supabaseAdmin.from('virtual_office_tasks').insert({
          id: proposedTaskId, org_id: orgId, workflow_id: row.workflow_id, run_id: runId,
          node_id: node.id, assignee_user_id: assigneeUserId, title, description,
          status: 'open', created_by: row.created_by || null,
        }).select('id,status').maybeSingle()
        let taskId = proposedTaskId
        let taskStatus = 'open'
        if (taskInsertError?.code === '23505') {
          const { data: existingTask, error: existingTaskError } = await supabaseAdmin.from('virtual_office_tasks')
            .select('id,status,assignee_user_id').eq('org_id', orgId).eq('run_id', runId).eq('node_id', node.id).maybeSingle()
          if (existingTaskError || !existingTask || String(existingTask.assignee_user_id) !== assigneeUserId) {
            throw new OfficeRuntimeError('OFFICE_ASSIGNMENT_PERSISTENCE_FAILED', 'Could not safely recover the existing assigned task', true)
          }
          taskId = String(existingTask.id)
          taskStatus = String(existingTask.status)
        } else if (taskInsertError || !createdTask) {
          throw new OfficeRuntimeError('OFFICE_ASSIGNMENT_PERSISTENCE_FAILED', 'Could not create the assigned office task', true)
        }
        result = { taskId, assigneeUserId, title, status: taskStatus }
      } else if (node.type === 'notification') {
        const title = String(interpolate(resolvedConfig.title || node.label, context)).trim().slice(0, 200) || node.label
        const messageValue = interpolate(resolvedConfig.message ?? resolvedConfig.value ?? '', context)
        const message = (typeof messageValue === 'string' ? messageValue : JSON.stringify(messageValue)).slice(0, 4000)
        const severityValue = String(resolvedConfig.severity || 'info')
        const severity = ['info', 'success', 'warning', 'error'].includes(severityValue) ? severityValue : 'info'
        const notificationId = `ovn-${crypto.createHash('sha256').update(runId + ':' + node.id).digest('hex').slice(0, 32)}`
        const { data: notification, error: notificationError } = await supabaseAdmin.from('virtual_office_notifications')
          .upsert({
            id: notificationId, org_id: orgId, run_id: runId,
            workflow_id: row.workflow_id, node_id: node.id, title, message, severity,
          }, { onConflict: 'run_id,node_id' })
          .select('id').single()
        if (notificationError || !notification) throw new OfficeRuntimeError('OFFICE_NOTIFICATION_PERSISTENCE_FAILED', 'Could not save the office notification', true)
        result = { notificationId, title, message, severity }
      } else if (node.type === 'output' || node.type === 'external_api_response') {
        result = {
          status: Number(interpolate(resolvedConfig.status ?? 200, context)),
          body: interpolate(resolvedConfig.value ?? resolvedConfig.body ?? resolvedConfig.message ?? node.label, context),
          headers: isRecord(interpolate(resolvedConfig.headers ?? {}, context)) ? interpolate(resolvedConfig.headers ?? {}, context) : {},
        }
      } else if (node.type === 'report') {
        result = reportResult(resolvedConfig, context)
      } else if (node.type === 'approval') {
        const proposedApprovalId = `ofa-${crypto.randomUUID()}`
        // Optional time-to-live from the node config: an approval that sits
        // past its deadline is expired by the worker sweep (migration 0189)
        // and its run fails with OFFICE_APPROVAL_EXPIRED. Bounded 5 min..14 d.
        const requestedTtlMinutes = Number(resolvedConfig.expiresInMinutes)
        const ttlMinutes = Number.isFinite(requestedTtlMinutes) && requestedTtlMinutes > 0
          ? Math.min(20_160, Math.max(5, Math.floor(requestedTtlMinutes)))
          : null
        const expiresAt = ttlMinutes
          ? new Date(Date.now() + ttlMinutes * 60_000).toISOString()
          : null
        const { error: approvalError } = await supabaseAdmin.from('virtual_office_approvals').insert({
          id: proposedApprovalId, org_id: orgId, run_id: runId, node_id: node.id,
          title: String(resolvedConfig.title || node.label).slice(0, 200),
          message: String(resolvedConfig.message || '').slice(0, 4000),
          requested_by: row.created_by || null,
          expires_at: expiresAt,
        })
        let approvalId = proposedApprovalId
        if (approvalError?.code === '23505') {
          const { data: existingApproval, error: lookupError } = await supabaseAdmin.from('virtual_office_approvals')
            .select('id,status').eq('org_id', orgId).eq('run_id', runId).eq('node_id', node.id).maybeSingle()
          if (lookupError || !existingApproval || existingApproval.status !== 'pending') {
            throw new OfficeRuntimeError('APPROVAL_PERSISTENCE_FAILED', 'Could not safely recover the existing office approval', true)
          }
          approvalId = String(existingApproval.id)
        } else if (approvalError) {
          throw new OfficeRuntimeError('APPROVAL_PERSISTENCE_FAILED', 'Could not create approval request', true)
        }
        const { error: approvalStepError } = await supabaseAdmin.from('virtual_office_run_steps').update({
          status: 'waiting_approval', output: { approvalId }, finished_at: null,
        }).eq('run_id', runId).eq('org_id', orgId).eq('node_id', node.id)
        if (approvalStepError) throw new OfficeRuntimeError('APPROVAL_PERSISTENCE_FAILED', 'Could not checkpoint the office approval request', true)
        await fencedUpdate({ status: 'waiting_approval', current_node_id: node.id, lease_token: null, lease_expires_at: null })
        return
      } else if (node.type === 'ai_agent' || node.type === 'ai_assistant') {
        // Revision loop: when a reviewer sent this run back with feedback and
        // this node feeds the approval node, inject the feedback into the task.
        const revisionInfo = row.revision
          && typeof row.revision.approvalNodeId === 'string'
          && typeof row.revision.feedback === 'string'
          && row.revision.feedback.trim().length > 0
          && definition.edges.some(edge => edge.source === node.id && edge.target === String(row.revision!.approvalNodeId))
          ? row.revision : null
        if (revisionInfo) {
          const revisionNumber = Number.isFinite(Number(revisionInfo.revisionCount)) ? Number(revisionInfo.revisionCount) : 1
          const prevOutput = typeof revisionInfo.prevOutput === 'string' ? revisionInfo.prevOutput.slice(0, 4000) : ''
          resolvedConfig.task = [
            String(resolvedConfig.task ?? resolvedConfig.prompt ?? ''),
            '',
            `REVISION REQUEST #${revisionNumber}: the human reviewer sent your previous result back with this feedback: "${String(revisionInfo.feedback).trim().slice(0, 4000)}"`,
            prevOutput ? `Your previous result was: ${prevOutput}` : '',
            'Produce an improved version that fully addresses the feedback. The revised result will return to the reviewer for a fresh approval.',
          ].filter(Boolean).join('\n')
        }
        result = await executeOfficeAgentNode(resolvedConfig, {
          trigger: row.trigger_data,
          input,
          nodes: nodeOutputs,
        }, { orgId, runId, createdBy: row.created_by, signal: controller.signal })
      } else {
        throw new OfficeRuntimeError('OFFICE_NODE_UNSUPPORTED', `Node type ${node.type} is not supported by the office runtime`)
      }
      outputSize(result)
      accumulatedNodeOutputBytes += Buffer.byteLength(JSON.stringify(result), 'utf8')
      if (accumulatedNodeOutputBytes > MAX_TRIGGER_BYTES) throw new OfficeRuntimeError('OFFICE_RUN_CONTEXT_TOO_LARGE', 'Office workflow outputs exceeded the 256 KiB cumulative context limit')
      const { error: finishStepError } = await supabaseAdmin.from('virtual_office_run_steps').update({
        status: 'succeeded', output: result, finished_at: new Date().toISOString(),
      }).eq('run_id', runId).eq('org_id', orgId).eq('node_id', node.id).eq('status', 'running')
      if (finishStepError) throw node.type === 'ai_agent'
        ? new OfficeRuntimeError('OFFICE_AGENT_RESULT_PERSISTENCE_UNKNOWN', 'The AI Employee finished, but its result could not be checkpointed. Verify the agent run before replaying this workflow.')
        : new OfficeRuntimeError('STEP_PERSISTENCE_FAILED', 'Could not persist office node result', true)
      nodeOutputs[node.id] = result
      const isBranchedNode = ['condition', 'decision', 'switch', 'classifier'].includes(node.type)
      if (!isBranchedNode) {
        for (const edge of definition.edges) if (edge.source === node.id) activeEdges.add(edge.id)
      }
      context.nodes = nodeOutputs
    }
    const outputNodeIds = new Set(ordered.filter(node => ['output', 'report', 'external_api_response'].includes(node.type)).map(node => node.id))
    const output = outputNodeIds.size > 0
      ? Object.fromEntries(Object.entries(nodeOutputs).filter(([nodeId]) => outputNodeIds.has(nodeId)))
      : {}
    outputSize(output)
    await fencedUpdate({ status: 'completed', output, current_node_id: null, finished_at: new Date().toISOString(), lease_token: null, lease_expires_at: null, error_code: null, error_message: null, revision: null })
  } catch (error) {
    const officeError = error instanceof OfficeRuntimeError ? error : new OfficeRuntimeError('OFFICE_EXECUTION_FAILED', 'Office workflow execution failed')
    logger.error({ error, runId, orgId, code: officeError.code }, 'Virtual Office workflow execution failed')
    const terminalStatus = officeError.code === 'HTTP_OUTCOME_UNKNOWN' || officeError.code === 'OFFICE_AGENT_OUTCOME_UNKNOWN' || officeError.code === 'OFFICE_AGENT_RESULT_PERSISTENCE_UNKNOWN' ? 'outcome_unknown' : officeError.retryable ? 'queued' : 'failed'
    try {
      await fencedUpdate({
        status: terminalStatus,
        error_code: officeError.code,
        error_message: officeError.message.slice(0, 2000),
        finished_at: terminalStatus === 'queued' ? null : new Date().toISOString(),
        lease_token: null,
        lease_expires_at: null,
        revision: null,
      })
      await supabaseAdmin.from('virtual_office_run_steps').update({
        status: 'failed', error_code: officeError.code, error_message: officeError.message.slice(0, 2000),
        finished_at: new Date().toISOString(),
      }).eq('run_id', runId).eq('org_id', orgId).eq('status', 'running')
    } catch (persistError) {
      logger.error({ persistError, runId, orgId }, 'Could not persist Virtual Office run failure')
    }
    if (officeError.retryable) throw officeError
  } finally {
    clearInterval(heartbeat)
    clearExecutionCredentialCache(runId)
  }
}

export async function syncOfficeWorkflowSchedules(workflow: OfficeWorkflowSnapshot): Promise<void> {
  const scheduleNodes = workflow.definition.nodes.filter(node => node.type === 'schedule_trigger' || node.type === 'rss_trigger')
  const { error: disableError } = await supabaseAdmin.from('virtual_office_schedules')
    .update({ enabled: false })
    .eq('org_id', workflow.org_id)
    .eq('workflow_id', workflow.id)
  if (disableError) throw new OfficeRuntimeError('SCHEDULE_PERSISTENCE_FAILED', 'Could not pause the existing office schedules', true)
  if (workflow.status !== 'active') return

  for (const node of scheduleNodes) {
    let cron: string
    let timezone: string
    if (node.type === 'rss_trigger') {
      // RSS nodes poll on a fixed interval expressed as a cron expression.
      const intervalMinutes = Number(node.config.intervalMinutes)
      const cronByInterval: Record<string, string> = {
        '15': '*/15 * * * *',
        '30': '*/30 * * * *',
        '60': '0 * * * *',
        '120': '0 */2 * * *',
        '240': '0 */4 * * *',
        '720': '0 */12 * * *',
        '1440': '0 0 * * *',
      }
      cron = cronByInterval[String(intervalMinutes)] || ''
      if (!cron) {
        throw new OfficeRuntimeError('OFFICE_RSS_INTERVAL_INVALID', `RSS node '${node.label}' needs a poll interval of 15, 30, 60, 120, 240, 720 or 1440 minutes`)
      }
      const feedUrl = typeof node.config.feedUrl === 'string' ? node.config.feedUrl.trim() : ''
      if (!/^https:\/\//i.test(feedUrl) || feedUrl.length > 2000) {
        throw new OfficeRuntimeError('OFFICE_RSS_URL_INVALID', `RSS node '${node.label}' needs an HTTPS feed URL`)
      }
      timezone = 'UTC'
    } else {
      cron = typeof node.config.cron === 'string' ? node.config.cron.trim() : ''
      timezone = typeof node.config.timezone === 'string' ? node.config.timezone.trim() : 'UTC'
      if (!validateCron(cron)) throw new OfficeRuntimeError('SCHEDULE_CRON_INVALID', `Schedule node '${node.label}' needs a valid five-field cron expression`)
    }
    let nextRunAt: Date
    try { nextRunAt = nextCronOccurrence(cron, timezone, new Date()) }
    catch { throw new OfficeRuntimeError('SCHEDULE_TIMEZONE_INVALID', `Schedule node '${node.label}' has an invalid timezone`) }
    const scheduleId = `ofs-${crypto.createHash('sha256').update(workflow.id + ':' + node.id).digest('hex').slice(0, 32)}`
    const { error } = await supabaseAdmin.from('virtual_office_schedules').upsert({
      id: scheduleId, org_id: workflow.org_id, workflow_id: workflow.id, node_id: node.id,
      cron_expression: cron, timezone, enabled: true, next_run_at: nextRunAt.toISOString(),
    }, { onConflict: 'workflow_id,node_id' })
    if (error) throw new OfficeRuntimeError('SCHEDULE_PERSISTENCE_FAILED', 'Could not save an office schedule', true)
  }
}

type OfficeScheduleRow = {
  id: string
  org_id: string
  workflow_id: string
  node_id: string
  cron_expression: string
  timezone: string
  next_run_at: string
}

const RSS_SEEN_STORE_PREFIX = '__rss_seen:'
const RSS_SEEN_LEDGER_LIMIT = 300
const RSS_MAX_ITEMS_PER_POLL = 10

/**
 * Poll an office rss_trigger node: fetch the feed, dedupe items against the
 * persisted seen-guid ledger (office data store), and enqueue one run per new
 * item with a per-item idempotency key. Every run passes the clean, sanitized
 * item fields (title, summary, author, imageUrl, publishedAt) as trigger data
 * for the Lead Agent nodes downstream.
 */
async function pollOfficeRssTrigger(workflow: OfficeWorkflowSnapshot, schedule: OfficeScheduleRow, occurrence: Date): Promise<void> {
  const node = workflow.definition.nodes.find(candidate => candidate.id === schedule.node_id)
  if (!node) return
  const feedUrl = typeof node.config.feedUrl === 'string' ? node.config.feedUrl.trim() : ''
  if (!feedUrl) throw new OfficeRuntimeError('OFFICE_RSS_URL_INVALID', `RSS node '${node.label}' has no feed URL`)

  const items = await fetchOfficeFeedItems(feedUrl, new AbortController().signal)

  const seenKey = `${RSS_SEEN_STORE_PREFIX}${schedule.node_id}`
  const { data: stored } = await supabaseAdmin.from('virtual_office_data_store')
    .select('value').eq('org_id', workflow.org_id).eq('workflow_id', workflow.id).eq('store_key', seenKey).maybeSingle()
  const storedValue = stored && isRecord(stored.value) ? stored.value : null
  const priorSeen: string[] = storedValue && Array.isArray(storedValue.seen)
    ? (storedValue.seen as unknown[]).filter((entry): entry is string => typeof entry === 'string').slice(-RSS_SEEN_LEDGER_LIMIT)
    : []
  const seen = new Set(priorSeen)
  const newItems = items.filter(item => !seen.has(item.guid)).slice(0, RSS_MAX_ITEMS_PER_POLL)
  if (newItems.length === 0) return

  for (const item of newItems) {
    await enqueueOfficeWorkflowRun({
      workflow,
      orgId: workflow.org_id,
      userId: null,
      triggerType: 'schedule',
      triggerData: {
        scheduleId: schedule.id,
        nodeId: schedule.node_id,
        scheduledAt: occurrence.toISOString(),
        _officeTrigger: { nodeId: schedule.node_id, type: 'rss' },
        rss: {
          title: item.title,
          link: item.link,
          guid: item.guid,
          summary: item.summary,
          author: item.author,
          imageUrl: item.imageUrl,
          publishedAt: item.publishedAt,
        },
      },
      idempotencyKey: `rss:${schedule.id}:${crypto.createHash('sha256').update(item.guid).digest('hex').slice(0, 24)}`,
    })
    seen.add(item.guid)
  }

  // Persist the extended seen ledger so the next poll skips delivered items.
  const nextSeen = [...seen].slice(-RSS_SEEN_LEDGER_LIMIT)
  const { error: storeError } = await supabaseAdmin.from('virtual_office_data_store').upsert({
    org_id: workflow.org_id, workflow_id: workflow.id, store_key: seenKey,
    value: { seen: nextSeen },
    last_run_id: null, last_node_id: schedule.node_id, updated_at: new Date().toISOString(),
  }, { onConflict: 'org_id,workflow_id,store_key' })
  if (storeError) logger.error({ error: storeError, orgId: workflow.org_id, workflowId: workflow.id }, 'Office RSS seen-ledger could not be persisted')
}

let scheduleSweepBusy = false
async function runDueOfficeSchedules(): Promise<void> {
  if (scheduleSweepBusy) return
  scheduleSweepBusy = true
  try {
    const now = new Date()
    const { data: due, error } = await supabaseAdmin.from('virtual_office_schedules')
      .select('id,org_id,workflow_id,node_id,cron_expression,timezone,next_run_at')
      .eq('enabled', true).lte('next_run_at', now.toISOString())
      .order('next_run_at', { ascending: true }).limit(25)
    if (error) throw error
    for (const schedule of due || []) {
      const occurrence = new Date(String(schedule.next_run_at))
      const { data: workflow, error: workflowError } = await supabaseAdmin.from('virtual_office_workflows')
        .select('id,org_id,name,description,definition,version,status')
        .eq('id', schedule.workflow_id).eq('org_id', schedule.org_id).eq('status', 'active').maybeSingle()
      if (workflowError) {
        logger.error({ error: workflowError, scheduleId: schedule.id }, 'Office schedule workflow lookup failed')
        continue
      }
      if (!workflow) {
        await supabaseAdmin.from('virtual_office_schedules').update({ enabled: false }).eq('id', schedule.id).eq('org_id', schedule.org_id)
        continue
      }
      const workflowSnapshot = workflow as unknown as OfficeWorkflowSnapshot
      // RSS trigger nodes poll their feed on this occurrence and start one run
      // per new item, deduplicated by guid/link through the office data store.
      const scheduleNode = workflowSnapshot.definition?.nodes?.find(node => node.id === schedule.node_id)
      if (scheduleNode?.type === 'rss_trigger') {
        try {
          await pollOfficeRssTrigger(workflowSnapshot, schedule, occurrence)
        } catch (rssError) {
          const code = rssError instanceof OfficeFeedError ? rssError.code : 'OFFICE_RSS_POLL_FAILED'
          logger.error({ error: rssError, code, scheduleId: schedule.id }, 'Office RSS trigger poll failed')
        }
        // Advance the schedule regardless: a broken feed must not hot-loop.
        try {
          const next = nextCronOccurrence(String(schedule.cron_expression), String(schedule.timezone), occurrence)
          await supabaseAdmin.from('virtual_office_schedules')
            .update({ last_run_at: occurrence.toISOString(), next_run_at: next.toISOString() })
            .eq('id', schedule.id).eq('org_id', schedule.org_id).eq('next_run_at', schedule.next_run_at)
        } catch (advanceError) {
          logger.error({ error: advanceError, scheduleId: schedule.id }, 'Office RSS schedule could not advance')
        }
        continue
      }
      const idempotencyKey = `schedule:${schedule.id}:${occurrence.toISOString()}`
      try {
        await enqueueOfficeWorkflowRun({
          workflow: workflowSnapshot,
          orgId: String(schedule.org_id),
          userId: null,
          triggerType: 'schedule',
          triggerData: { scheduleId: schedule.id, nodeId: schedule.node_id, scheduledAt: occurrence.toISOString(), timezone: schedule.timezone },
          idempotencyKey,
        })
        const next = nextCronOccurrence(String(schedule.cron_expression), String(schedule.timezone), occurrence)
        const { error: advanceError } = await supabaseAdmin.from('virtual_office_schedules')
          .update({ last_run_at: occurrence.toISOString(), next_run_at: next.toISOString() })
          .eq('id', schedule.id).eq('org_id', schedule.org_id).eq('next_run_at', schedule.next_run_at)
        if (advanceError) logger.error({ error: advanceError, scheduleId: schedule.id }, 'Office schedule occurrence could not advance')
      } catch (scheduleError) {
        logger.error({ error: scheduleError, scheduleId: schedule.id }, 'Office schedule occurrence failed')
      }
    }
  } catch (error) {
    logger.error({ error }, 'Virtual Office schedule sweep failed')
  } finally {
    scheduleSweepBusy = false
  }
}

let recoveryTimer: ReturnType<typeof setInterval> | null = null
let recoveryBusy = false
let scheduleTimer: ReturnType<typeof setInterval> | null = null
export async function startVirtualOfficeExecutionWorker(): Promise<void> {
  await createWorker(QUEUE, handleOfficeRunJob, { concurrency: 4 })
  await recoverPendingOfficeRuns()
  await runDueOfficeSchedules()
  if (!scheduleTimer) {
    scheduleTimer = setInterval(() => { void runDueOfficeSchedules() }, 30_000)
    scheduleTimer.unref?.()
  }
  if (!recoveryTimer) {
    recoveryTimer = setInterval(() => {
      if (recoveryBusy) return
      recoveryBusy = true
      void recoverPendingOfficeRuns()
        .then(() => expireStaleOfficeApprovals())
        .finally(() => { recoveryBusy = false })
    }, RECOVERY_INTERVAL_MS)
    recoveryTimer.unref?.()
  }
}
export function stopVirtualOfficeExecutionWorker(): void {
  if (scheduleTimer) clearInterval(scheduleTimer)
  scheduleTimer = null
  if (recoveryTimer) clearInterval(recoveryTimer)
  recoveryTimer = null
}
