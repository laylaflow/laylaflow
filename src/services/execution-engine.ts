import { getAiMonthlyUsage, aiMonthlyMessage } from '@/lib/plan-limits'
import { loadOrgVariables } from '@/services/org-variables'
import { environmentForTrigger } from '@/lib/org-variables'
import { foldAttachments } from '@/lib/sub-nodes'
import { bypassDisabledSteps } from '@/lib/disabled-steps'
import { applyDefaultModelTier } from '@/lib/ai-tier-constants'
import { gateAiModel } from './ai-model-gate'
import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { enqueue } from './queue-manager'
import { decryptCredentialAsync } from './credential-vault'
import { assertManagedConnectionAllowed } from './managed-connections'
import { resolveExternalSecret, applyFieldMap, type ExternalSecretStore, type ExternalSecretReference } from './external-secret-stores'
import type { WorkflowDefinition, ExecutionStatus } from '@/lib/types'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { safeSingle } from '@/lib/safe-single'
import { validateTriggerData } from './execution-validator'
import { validateWorkflowDAG } from './dag-validator'
import logger from '@/lib/logger'
import { sanitizeErrorMessage } from '@/lib/redaction'
import { resolveWorkflowTemplates } from './workflow-template'
import { applyApprovedSocialCaption, buildDownstreamApprovalActions, buildManualHandoffPreview } from './approval-actions'
import { rewriteUnsupportedSocialActions, sendManualHandoffEmail } from './manual-handoff'
import { estimateWorkflowAiNodeBudget, estimateWorkflowAiNodeTokenEstimate, extractAiUsageDetails, finalizeAiRunBudget, peekAiBudgetRemaining, reportedWorkflowAiUsageTokens, reserveAiRunBudget } from './ai-budget'
import { defaultAiModelId, normalizeAiModelId } from './ai-models'
import { mergeWorkflowNodeOutput } from './workflow-context'
import { FOR_EACH_ALLOWED_TYPES, FOR_EACH_AI_TYPES, FOR_EACH_DURABLE_THRESHOLD, itemContext, readForEachSetting, resolveForEachList, runForEachStep, withoutForEach } from './for-each'
import { createSupabaseIteratorStore, runDurableForEachStep, type IteratorRunStore } from './iterator-run'
import { executionQueueFor, normalizeExecutionTriggerData } from './execution-queue-routing'
import { readRunVariableOverrides, resolveRunWorkflowVariables, VARIABLE_OVERRIDES_MARKER } from '@/lib/workflow-variable-overrides'
import { FEATURE_FLAGS, isFeatureEnabled } from '@/lib/feature-flags'
import { encodeSensitiveField, decodeSensitiveField } from './data-encryption'
import { computeUpstreamNodeIds, definitionHasNode } from './upstream-closure'
import { findUnknownOutcomeStep, carriedStepIds, findChangedCarriedSteps, findReconciledSuccessInReplayRange } from './execution-resume'
import { executionGate } from '@/lib/workflow-run-gate'
import { executionCredentialCache, executionAbortControllers, clearExecutionCredentialCache, requestExecutionAbort } from './execution-cancel'
import { DEFAULT_TIMEOUT_MS, executeNodeWithSafeRetries } from './execution-node-runner'
import { stripStepNotes } from '@/lib/step-notes'
import { canContinueAfterError, failedStepOutput, readStepFallback, readStepOnError } from '@/lib/continue-on-error'
import { approvalBranchFromOutput, computeLoopReopen, isLoopSourceHandle, loopEdgeIsActive, loopReopenAllowed, readLoopIteration, readLoopMaxIterations, withLoopIteration } from '@/lib/loop-edges'
import { ERROR_PORT_HANDLE, hasConnectedErrorPort, resolveErrorRoute } from '@/lib/error-edge'
import { hasBreakpoint, shouldPauseAtBreakpoint } from './execution-breakpoints'
import { getPinned } from '@/lib/node-test'
import { isParallelBranchNode } from './execution-branch-policy'
import { planRaceGroups, raceFirstSuccess } from './execution-race'
import { isParallelPureNode, pureNodeConcurrency } from './execution-parallel-policy'
import type { NodeExecutionResult } from './execution-node-runner'
import { emitExecutionTerminalEvent } from './event-emitter'
import { injectSocialPacingDelays } from './social-safe-pacing'


/** Workflow variables by name, from their default values. Names that could pollute the context are skipped. */

export { clearExecutionCredentialCache, requestExecutionAbort } from './execution-cancel'
export { executeNode, executeNodeWithSafeRetries } from './execution-node-runner'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function getReconciledSucceededNodeIds(executionId: string, rows: readonly Record<string, unknown>[]): Promise<string[]> {
  if (rows.length === 0) return []
  const { data, error } = await supabaseAdmin
    .from('provider_action_reconciliation_events')
    .select('node_execution_id')
    .eq('execution_id', executionId)
    .eq('decision', 'confirmed_succeeded')
    .limit(1000)
  if (error || (data?.length ?? 0) >= 1000) throw new Error('Reconciled provider outcomes could not be verified')
  const nodeByExecutionId = new Map(rows.map(row => [String(row.id), String(row.node_id)]))
  return [...new Set((data ?? [])
    .map((event: Record<string, unknown>) => nodeByExecutionId.get(String(event.node_execution_id)))
    .filter((nodeId): nodeId is string => Boolean(nodeId)))]
}

function isWorkflowDefinition(value: unknown): value is WorkflowDefinition {
  return isRecord(value) && Array.isArray(value.nodes) && Array.isArray(value.edges)
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** The organization switched off running workflows (the `execution_enabled` flag). */
export class ExecutionDisabledError extends Error {
  constructor() {
    super('Running workflows is switched off for this organization')
    this.name = 'ExecutionDisabledError'
  }
}

/**
 * Emergency kill switch. New executions are denied unless the project's
 * organization and its flag settings can be verified successfully.
 */
async function assertExecutionEnabled(projectId: string): Promise<void> {
  const { data: project, error } = await supabaseAdmin
    .from(TABLES.projects)
    .select('org_id')
    .eq('id', projectId)
    .maybeSingle()

  if (error) {
    logger.error({ projectId, error }, 'Execution kill-switch project lookup failed')
    throw new Error('Execution policy could not be verified; no new run was started')
  }
  const orgId = project && typeof (project as { org_id?: unknown }).org_id === 'string'
    ? (project as { org_id: string }).org_id
    : ''
  if (!orgId) {
    logger.error({ projectId }, 'Execution kill-switch project organization is missing')
    throw new Error('Execution policy could not be verified; no new run was started')
  }

  try {
    if (!(await isFeatureEnabled(orgId, FEATURE_FLAGS.executionEnabled))) {
      throw new ExecutionDisabledError()
    }
  } catch (error) {
    if (error instanceof ExecutionDisabledError) throw error
    logger.error({ projectId, orgId, error }, 'Execution kill-switch flag lookup failed')
    throw new Error('Execution policy could not be verified; no new run was started')
  }
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super('Idempotency-Key was already used with a different execution request')
    this.name = 'IdempotencyConflictError'
  }
}

export type ExecutionReplayErrorCode =
  | 'confirmation_required'
  | 'idempotency_key_invalid'
  | 'source_unavailable'
  | 'source_not_found'
  | 'source_not_terminal'
  | 'preflight_unavailable'
  | 'outcome_unknown'
  | 'reconciled_side_effect'
  | 'snapshot_invalid'

export class ExecutionReplayError extends Error {
  constructor(readonly code: ExecutionReplayErrorCode, message: string) {
    super(message)
    this.name = 'ExecutionReplayError'
  }
}

async function getExecutionStatus(executionId: string): Promise<ExecutionStatus | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.executions)
    .select('status')
    .eq('id', executionId)
    .maybeSingle()
  if (error) throw error
  return data?.status as ExecutionStatus | null
}

export async function resolveNodeCredential(
  executionId: string,
  projectId: string,
  nodeData: Record<string, unknown>,
  orgId?: string,
): Promise<Record<string, unknown> | undefined> {
  const credId = nodeData.credentialId || nodeData.credential_id
  if (!credId) return undefined

  // Check cache first
  let execCache = executionCredentialCache.get(executionId)
  if (execCache?.has(String(credId))) {
    return execCache.get(String(credId))
  }

  // Fetch and decrypt credential. The lookup includes the external-store
  // reference columns added in migration 0143: when external_store_id is
  // set, the credential's encrypted_data may be empty and the engine
  // resolves the secret from the named external store at runtime.
  const { data: credential, error: credentialLookupError } = await safeSingle(
    supabaseAdmin
      .from(TABLES.credentials)
      .select('id, encrypted_data, project_id, integration_id, auth_type, external_store_id, external_secret_path, external_field_map')
      .eq('id', String(credId))
      .eq('project_id', projectId),
  )
  // A database outage is not equivalent to a credential that does not exist.
  // Fail the node attempt so the worker can recover/retry instead of reporting
  // a permanent MISSING_CREDENTIALS configuration error.
  if (credentialLookupError) {
    logger.error({ executionId, projectId, credentialId: String(credId), error: credentialLookupError }, 'Workflow credential lookup failed')
    throw new Error('Workflow credential lookup is temporarily unavailable')
  }

  if (!credential) {
    return undefined
  }
  const credentialRow = credential as Record<string, unknown>

  // Managed connections: when the org has designated this app, first-party
  // executors (slack/gmail/twilio/openai resolve their credentials here, not
  // through executeIntegrationOperation) must run on the pinned company
  // connection. Fail closed with the same explicit-message pattern the
  // external-store path uses, so the node surfaces a readable policy error
  // instead of silently running on a personal credential.
  if (orgId) {
    const managed = await assertManagedConnectionAllowed(orgId, String(credentialRow.integration_id || ''), String(credentialRow.id))
    if (!managed.ok) throw new Error(managed.error)
  }

  const externalStoreId = typeof credentialRow.external_store_id === 'string' ? credentialRow.external_store_id : null
  const externalSecretPath = typeof credentialRow.external_secret_path === 'string' ? credentialRow.external_secret_path : ''
  const externalFieldMap = credentialRow.external_field_map as Record<string, string> | undefined

  // External-secret-store resolution path. When a credential is bound to
  // an external store, the engine resolves the secret from that store
  // via the same safeFetch path every other outbound call uses. There
  // is NO FALLBACK to encrypted_data: if the external store is
  // unreachable, the credential resolution fails closed and the node
  // receives a clear error, so a degraded vault never silently leaks
  // stale credentials. The encrypted_data column is allowed to be
  // empty in this mode but is never consulted.
  if (externalStoreId && externalSecretPath) {
    try {
      const credentialVaultObject = await resolveCredentialFromExternalStore(executionId, projectId, externalStoreId, externalSecretPath, externalFieldMap)
      if (credentialVaultObject) {
        const credentialWithMetadata = {
          ...credentialVaultObject,
          __integrationId: String(credentialRow.integration_id || ''),
          __authType: String(credentialRow.auth_type || ''),
          __externalStoreId: externalStoreId,
          __externalSecretPath: externalSecretPath,
        }
        if (!execCache) {
          execCache = new Map()
          executionCredentialCache.set(executionId, execCache)
        }
        execCache.set(String(credId), credentialWithMetadata)
        return credentialWithMetadata
      }
      // resolveCredentialFromExternalStore returns null only when the
      // store was not found or is disabled — treat both as
      // MISSING_CREDENTIALS so the worker surfaces a clear error.
      return undefined
    } catch (err) {
      logger.error({ executionId, projectId, credentialId: String(credId), externalStoreId, error: err instanceof Error ? err.message : String(err) }, 'External secret store resolution failed')
      // Re-throw so the executor surfaces a clear, fail-closed error
      // rather than silently running the node without credentials.
      throw new Error(`Could not resolve credential from external secret store: ${err instanceof Error ? err.message : 'unknown error'}`)
    }
  }

  // Self-contained credential path: encrypted_data holds the secret.
  if (!credentialRow.encrypted_data) {
    return undefined
  }

  try {
    const decrypted = await decryptCredentialAsync(credentialRow.encrypted_data as string)
    const credentialWithMetadata = { ...decrypted, __integrationId: String(credentialRow.integration_id || ''), __authType: String(credentialRow.auth_type || '') }
    // Cache for this execution
    if (!execCache) {
      execCache = new Map()
      executionCredentialCache.set(executionId, execCache)
    }
    execCache.set(String(credId), credentialWithMetadata)
    return credentialWithMetadata
  } catch {
    return undefined
  }
}

/**
 * Resolve a credential from an external secret store (HashiCorp Vault,
 * AWS Secrets Manager, Doppler). The store row is fetched from the
 * org-scoped external_secret_stores table; the secret is resolved via
 * the same safeFetch path every other outbound call uses; the optional
 * field map renames provider payload fields to LaylaFlow credential
 * field names. Returns null if the store was not found or is disabled
 * (fail-closed: no degraded mode where a missing vault silently
 * degrades to a fallback credential).
 */
async function resolveCredentialFromExternalStore(
  executionId: string,
  projectId: string,
  storeId: string,
  secretPath: string,
  fieldMap?: Record<string, string>,
): Promise<Record<string, unknown> | null> {
  void executionId
  // Fetch the store row by id. Org membership is verified below
  // against the project's org — a credential that points at a store
  // owned by a different org is rejected explicitly, never silently.
  const { data: storeRowDirect, error: storeErrorDirect } = await safeSingle(
    supabaseAdmin.from(TABLES.external_secret_stores)
      .select('id, org_id, name, provider, endpoint_url, encrypted_config, aws_region, status')
      .eq('id', storeId),
  )
  if (storeErrorDirect) {
    logger.error({ executionId, projectId, storeId, error: storeErrorDirect }, 'External secret store lookup failed')
    throw new Error('External secret store lookup is temporarily unavailable')
  }
  if (!storeRowDirect) return null
  // Verify the store belongs to the same org as the project. A
  // credential can only reference a store in its own org; cross-org
  // references are a tenant-safety violation.
  const { data: projectRow, error: projectError } = await safeSingle(
    supabaseAdmin.from(TABLES.projects).select('org_id').eq('id', projectId),
  )
  if (projectError || !projectRow) {
    throw new Error('Could not verify the project organization for external secret store access')
  }
  const storeOrgId = String((storeRowDirect as Record<string, unknown>).org_id || '')
  const projectOrgId = String((projectRow as Record<string, unknown>).org_id || '')
  if (!storeOrgId || !projectOrgId || storeOrgId !== projectOrgId) {
    logger.warn({ executionId, projectId, storeId, storeOrgId, projectOrgId }, 'External secret store org mismatch')
    return null
  }
  const store = storeRowDirect as unknown as ExternalSecretStore
  const reference: ExternalSecretReference = { storeId, secretPath, fieldMap }
  const resolved = await resolveExternalSecret(store, reference)
  return applyFieldMap(resolved, fieldMap)
}

async function executionCreatedBy(executionId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.from(TABLES.executions).select('created_by').eq('id', executionId).maybeSingle()
  if (error) {
    logger.error({ executionId, error }, 'Execution creator lookup failed')
    throw new Error('Execution ownership context is temporarily unavailable')
  }
  return data?.created_by ? String(data.created_by) : null
}

/** The workflow an execution belongs to, for durable-loop run records. */
async function executionWorkflowIdOf(executionId: string): Promise<string> {
  const { data, error } = await supabaseAdmin.from(TABLES.executions).select('workflow_id').eq('id', executionId).maybeSingle()
  if (error) {
    logger.error({ executionId, error }, 'Execution workflow lookup failed')
    throw new Error('Execution workflow context is temporarily unavailable')
  }
  if (!data?.workflow_id) throw new Error('Execution workflow could not be resolved')
  return String(data.workflow_id)
}

export async function startExecution(params: {
  workflowId: string
  projectId: string
  userId?: string
  triggeredBy: string
  triggerData: Record<string, unknown>
  background?: boolean
  timeoutMs?: number
  workflowDefinition?: WorkflowDefinition
  workflowVersion?: number
  executionId?: string
  requireActive?: boolean
  /** With requireActive: still run an inactive workflow (interactive manual runs only). Invalid workflows never run. */
  allowInactive?: boolean
  /**
   * Which stored definition a run uses when the caller did not pass one.
   * 'draft' (default) executes `workflows.definition` — test and manual
   * runs. 'published' executes `published_definition` — what production
   * serves; production callers that pass no explicit snapshot (API/MCP
   * runs) set this. Callers that do pass a snapshot control the choice
   * themselves and should pass the published columns.
   */
  definitionSource?: 'draft' | 'published'
  replayOf?: string
  /** Continue a failed run: start a new run that carries its successful and skipped steps (needs retryRequestKey). */
  resumeFrom?: string
  /** With resumeFrom: carry only these nodes' checkpoints (a "run from step" replay). Absent = carry every successful/skipped step. */
  resumeNodeFilter?: string[]
  retryRequestKey?: string
  scheduleRunKey?: string
  triggerIdempotencyKey?: string
  /** Source webhook endpoint for provider-triggered executions; persisted for ledger reconciliation. */
  sourceWebhookId?: string
  /** Parent worker lease required to fence nested child creation against cancellation. */
  parentWorkerLeaseId?: string
  /** Validated per-run overrides for workflow variables. Set by the execute route only. */
  variableOverrides?: Record<string, unknown>
}): Promise<string> {
  // C6: Validate and sanitize trigger data to prevent injection
  const { sanitized: validatedTriggerData, errors: validationErrors } = validateTriggerData(params.triggerData)
  if (validationErrors.length > 0) {
    throw new Error(`Invalid trigger data: ${validationErrors.map(e => `${e.path}: ${e.message}`).join('; ')}`)
  }
  // The nesting marker controls execution depth and queue routing. Never let
  // an external trigger forge or reset it; only internal child executions
  // may carry a validated depth marker.
  const normalizedTriggerData = normalizeExecutionTriggerData(params.triggeredBy, validatedTriggerData)
  // Overrides go in after normalization, so no caller payload can forge them. They are part of the idempotency hash.
  const safeTriggerData = params.variableOverrides && Object.keys(params.variableOverrides).length > 0
    ? { ...normalizedTriggerData, [VARIABLE_OVERRIDES_MARKER]: params.variableOverrides }
    : normalizedTriggerData

  const { data: workflow, error: workflowLookupError } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id, project_id, definition, version, published_definition, published_version, is_active, is_valid')
    .eq('id', params.workflowId)
    .eq('project_id', params.projectId)
    .maybeSingle()
  if (workflowLookupError) {
    logger.error({ workflowId: params.workflowId, projectId: params.projectId, error: workflowLookupError }, 'Workflow lookup failed before execution')
    throw new Error('Workflow lookup is temporarily unavailable')
  }
  if (!workflow) throw new Error('Workflow not found for the requested project')

  const gateFailure = executionGate({
    requireActive: Boolean(params.requireActive),
    allowInactive: params.allowInactive,
    isActive: Boolean(workflow.is_active),
    isValid: Boolean(workflow.is_valid),
  })
  if (gateFailure) throw new Error(gateFailure.message)
  await assertExecutionEnabled(params.projectId)

  // Definition resolution: an explicit snapshot always wins. Otherwise the
  // source is the draft (test/manual runs) or the published snapshot
  // (production callers without a pre-loaded copy), falling back to the
  // draft when a row predates its first publish.
  const servePublished = params.definitionSource === 'published'
  const resolvedDefinition = servePublished
    ? (workflow.published_definition ?? workflow.definition)
    : workflow.definition
  const resolvedVersion = servePublished
    ? (workflow.published_version ?? workflow.version)
    : workflow.version
  const workflowDefinition = (params.workflowDefinition || (resolvedDefinition as WorkflowDefinition))
  const workflowVersion = params.workflowVersion || Number(resolvedVersion || 1)
  const triggerIdempotencyKey = params.triggerIdempotencyKey?.trim()
  if (triggerIdempotencyKey && (triggerIdempotencyKey.length > 200 || /[\r\n]/.test(triggerIdempotencyKey))) {
    throw new Error('Idempotency-Key must be at most 200 characters and contain no line breaks')
  }
  // The digest binds a key to the semantic request. Reusing a key with a
  // different trigger type or payload is a client conflict, not a replay.
  const triggerRequestHash = triggerIdempotencyKey
    ? crypto.createHash('sha256').update(canonicalJson({ workflowId: params.workflowId, projectId: params.projectId, triggeredBy: params.triggeredBy, triggerData: safeTriggerData })).digest('hex')
    : null
  if (triggerIdempotencyKey) {
    const { data: existingRequest, error: existingRequestError } = await supabaseAdmin
      .from(TABLES.executions)
      .select('id, trigger_request_hash')
      .eq('workflow_id', params.workflowId)
      .eq('trigger_idempotency_key', triggerIdempotencyKey)
      .maybeSingle()
    if (existingRequestError) throw new Error(`Failed to check execution idempotency: ${existingRequestError.message}`)
    if (existingRequest?.id) {
      if (existingRequest.trigger_request_hash !== triggerRequestHash) throw new IdempotencyConflictError()
      return String(existingRequest.id)
    }
  }
  const definitionBytes = Buffer.byteLength(JSON.stringify(workflowDefinition), 'utf8')
  if (definitionBytes > 2 * 1024 * 1024) throw new Error('Workflow definition exceeds the 2 MiB production limit')
  const workflowValidation = validateWorkflowDAG(workflowDefinition)
  if (!workflowValidation.isValid) throw new Error(`Workflow validation failed: ${workflowValidation.errors.join('; ')}`)

  const id = params.executionId || `exec-${crypto.randomUUID()}`
  if (!/^exec-[A-Za-z0-9-]{16,120}$/.test(id)) throw new Error('Invalid execution id')
  const requestedTimeoutMs = Number(params.timeoutMs)
  const executionTimeoutMs = Number.isSafeInteger(requestedTimeoutMs) && requestedTimeoutMs >= 1000
    ? Math.min(300_000, requestedTimeoutMs)
    : DEFAULT_TIMEOUT_MS

  // A resume copies the failed run's checkpoints in the same transaction as the insert, so a
  // recovery scan can never see the new run without them and start it from scratch.
  // With resumeNodeFilter the checkpoints are restricted to the caller-computed
  // upstream set of a chosen step ("run from this step" replay): the chosen step
  // and everything after it re-execute, everything feeding it keeps its result.
  if (params.resumeFrom) {
    if (!params.retryRequestKey) throw new Error('Resuming an execution requires a retry request key')
    const filter = params.resumeNodeFilter
    if (filter !== undefined && (!Array.isArray(filter) || filter.length < 1 || filter.length > 2000 || filter.some((n) => typeof n !== 'string' || n.length < 1 || n.length > 200))) {
      throw new Error('Invalid resume node filter')
    }
    const rpcName = filter ? 'resume_execution_from_node_checkpoints' : 'resume_execution_from_checkpoints'
    const { data: resumedId, error: resumeError } = await supabaseAdmin.rpc(rpcName, {
      p_source_id: params.resumeFrom,
      p_new_id: id,
      p_workflow_definition: workflowDefinition,
      p_workflow_version: workflowVersion,
      p_created_by: params.userId,
      p_retry_request_key: params.retryRequestKey,
      ...(filter ? { p_include_node_ids: filter } : {}),
    })
    if (resumeError) throw new Error(`Failed to resume execution: ${resumeError.message}`)
    // The same key returns the run created first; it was already queued.
    if (typeof resumedId === 'string' && resumedId !== id) return resumedId
  }

  // Persist the execution snapshot before publishing any asynchronous work.
  const executionInsert = {
    id,
    workflow_id: params.workflowId,
    project_id: params.projectId,
    workflow_version: workflowVersion,
    workflow_definition: workflowDefinition,
    timeout_ms: executionTimeoutMs,
    ...(params.replayOf ? { replay_of: params.replayOf } : {}),
    ...(params.retryRequestKey ? { retry_request_key: params.retryRequestKey } : {}),
    ...(params.scheduleRunKey ? { schedule_run_key: params.scheduleRunKey } : {}),
    ...(params.sourceWebhookId ? { source_webhook_id: params.sourceWebhookId } : {}),
    ...(triggerIdempotencyKey ? { trigger_idempotency_key: triggerIdempotencyKey, trigger_request_hash: triggerRequestHash } : {}),
    // Sub-workflow linkage remains queryable after trigger_data is sealed.
    ...(isRecord(safeTriggerData) && safeTriggerData.parentExecutionId != null ? { parent_execution_id: String(safeTriggerData.parentExecutionId) } : {}),
    ...(isRecord(safeTriggerData) && safeTriggerData.parentNodeId != null ? { parent_node_id: String(safeTriggerData.parentNodeId) } : {}),
    triggered_by: params.triggeredBy,
    trigger_data: encodeSensitiveField('executions', 'trigger_data', safeTriggerData),
    status: 'pending',
    created_by: params.userId,
  }

  let insertError: { code: string; message: string } | null = null
  if (!params.resumeFrom) {
    const parentExecutionId = isRecord(safeTriggerData) ? String(safeTriggerData.parentExecutionId || '') : ''
    const parentNodeId = isRecord(safeTriggerData) ? String(safeTriggerData.parentNodeId || '') : ''
    if (params.triggeredBy === 'sub_workflow' && parentExecutionId && parentNodeId && params.parentWorkerLeaseId) {
      // The RPC locks the parent row, validates the current node/lease, and
      // inserts the child in the same transaction. Parent cancellation takes
      // the same lock before enumerating descendants, closing the late-child
      // race left by an application-level preflight check.
      const { data: childId, error: childCreateError } = await supabaseAdmin.rpc('create_subworkflow_execution', {
        p_execution_id: id,
        p_workflow_id: params.workflowId,
        p_project_id: params.projectId,
        p_workflow_version: workflowVersion,
        p_workflow_definition: workflowDefinition,
        p_timeout_ms: executionTimeoutMs,
        p_created_by: params.userId || null,
        p_trigger_data: executionInsert.trigger_data,
        p_trigger_idempotency_key: triggerIdempotencyKey,
        p_trigger_request_hash: triggerRequestHash,
        p_parent_execution_id: parentExecutionId,
        p_parent_node_id: parentNodeId,
        p_parent_worker_id: params.parentWorkerLeaseId,
      })
      if (childCreateError) throw new Error(`Failed to create fenced sub-workflow execution: ${childCreateError.message}`)
      if (typeof childId !== 'string' || !childId) throw new Error('Fenced sub-workflow creation returned no execution ID')
      if (childId !== id) return childId
    } else {
      const { error } = await supabaseAdmin.from(TABLES.executions).insert(executionInsert)
      insertError = error
    }
  }

  if (insertError) {
    // Concurrent retries with the same idempotency key converge on the first
    // durable execution instead of enqueueing duplicate external side effects.
    if (insertError.code === '23505' && params.replayOf && params.retryRequestKey) {
      const { data: existingRetry, error: lookupError } = await supabaseAdmin
        .from(TABLES.executions)
        .select('id')
        .eq('replay_of', params.replayOf)
        .eq('retry_request_key', params.retryRequestKey)
        .maybeSingle()
      if (lookupError) throw new Error(`Failed to resolve concurrent replay retry: ${lookupError.message}`)
      if (existingRetry?.id) return String(existingRetry.id)
    }
    if (insertError.code === '23505' && triggerIdempotencyKey) {
      const { data: existingRequest, error: lookupError } = await supabaseAdmin
        .from(TABLES.executions)
        .select('id, trigger_request_hash')
        .eq('workflow_id', params.workflowId)
        .eq('trigger_idempotency_key', triggerIdempotencyKey)
        .maybeSingle()
      if (lookupError) throw new Error(`Failed to resolve concurrent execution idempotency: ${lookupError.message}`)
      if (existingRequest?.id) {
        if (existingRequest.trigger_request_hash !== triggerRequestHash) throw new IdempotencyConflictError()
        return String(existingRequest.id)
      }
    }
    if (insertError.code === '23505' && params.scheduleRunKey) {
      const { data: existingScheduledRun, error: lookupError } = await supabaseAdmin
        .from(TABLES.executions)
        .select('id')
        .eq('schedule_run_key', params.scheduleRunKey)
        .maybeSingle()
      if (lookupError) throw new Error(`Failed to resolve concurrent scheduled execution: ${lookupError.message}`)
      // The pending-execution recovery loop will publish a job if the process
      // crashed after the durable insert but before queue publication.
      if (existingScheduledRun?.id) return String(existingScheduledRun.id)
    }
    throw new Error(`Failed to create execution: ${insertError.message}`)
  }

  const { error: workflowUpdateError } = await supabaseAdmin
    .from(TABLES.workflows)
    .update({ last_execution_at: new Date().toISOString() })
    .eq('id', params.workflowId)
  if (workflowUpdateError) {
    // last_execution_at is observability metadata, not execution state.
    // Never convert a durable execution into a failure because this secondary
    // write failed; the execution record remains the source of truth.
    logger.warn({ workflowId: params.workflowId, executionId: id, error: workflowUpdateError }, 'Failed to update workflow execution metadata')
  }

  if (params.background !== false) {
    try {
      await enqueue(executionQueueFor(params.triggeredBy, safeTriggerData), {
        executionId: id,
        workflowId: params.workflowId,
        projectId: params.projectId,
        userId: params.userId,
        triggeredBy: params.triggeredBy,
        // No triggerData: it is persisted (sealed) on the execution row and the worker loads it
        // from there, so it never sits in plaintext in Redis. Routing only needs it here.
        timeoutMs: executionTimeoutMs,
      }, { jobId: id })
    } catch (error) {
      // The execution row is already the durable source of truth. Do not mark
      // it failed or throw as though no execution exists merely because the
      // queue is temporarily unavailable: that can mislead callers into retrying
      // a trigger and create duplicate executions. The worker's pending-execution
      // recovery scan republishes the same execution ID after a bounded delay.
      logger.warn({ executionId: id, scheduleRunKey: params.scheduleRunKey, triggeredBy: params.triggeredBy, error }, 'Execution persisted but queue publication failed; durable recovery will retry')
      return id
    }
  }

  return id
}

export async function replayExecution(
  executionId: string,
  userId: string,
  options: { confirmSideEffects: boolean; retryRequestKey?: string },
): Promise<string> {
  // Enforce this at the service boundary as well as the HTTP route. Replay is
  // a new execution, not inspection, and can repeat external provider actions.
  if (options?.confirmSideEffects !== true) {
    throw new ExecutionReplayError('confirmation_required', 'Explicit confirmation is required before replaying external side effects')
  }
  const retryRequestKey = options.retryRequestKey?.trim() || `replay:${executionId}`
  if (retryRequestKey.length > 200 || /[\r\n]/.test(retryRequestKey)) {
    throw new ExecutionReplayError('idempotency_key_invalid', 'Idempotency-Key must be at most 200 characters and contain no line breaks')
  }
  const { data: origExec, error: originalExecutionLookupError } = await safeSingle(
    supabaseAdmin
      .from(TABLES.executions)
      .select('id, workflow_id, project_id, trigger_data, workflow_definition, workflow_version, timeout_ms, status')
      .eq('id', executionId),
  )
  if (originalExecutionLookupError) {
    logger.error({ executionId, error: originalExecutionLookupError }, 'Execution replay source lookup failed')
    throw new ExecutionReplayError('source_unavailable', 'Execution replay source is temporarily unavailable')
  }

  if (!origExec) throw new ExecutionReplayError('source_not_found', 'Execution not found')

  const exec = origExec as Record<string, unknown>
  if (!['completed', 'failed', 'timeout', 'cancelled'].includes(String(exec.status))) {
    throw new ExecutionReplayError('source_not_terminal', 'Only terminal executions can be replayed')
  }

  const { data: stepRows, error: stepRowsError } = await supabaseAdmin
    .from(TABLES.node_executions)
    .select('id,node_id,node_type,input,status,error')
    .eq('execution_id', executionId)
  if (stepRowsError) {
    logger.error({ executionId, error: stepRowsError }, 'Execution replay preflight failed')
    throw new ExecutionReplayError('preflight_unavailable', 'Execution replay preflight is temporarily unavailable')
  }
  const steps = (stepRows || []).map((row: Record<string, unknown>) => ({
    ...row,
    input: decodeSensitiveField('node_executions', 'input', row.input),
    error: decodeSensitiveField('node_executions', 'error', row.error),
  }))
  if (findUnknownOutcomeStep(steps)) {
    throw new ExecutionReplayError('outcome_unknown', 'A step in this run has an unknown provider outcome. Reconcile that step before replaying the workflow.')
  }
  let reconciledSuccessNodes: string[]
  try {
    reconciledSuccessNodes = await getReconciledSucceededNodeIds(executionId, (stepRows || []) as Record<string, unknown>[])
  } catch (error) {
    logger.error({ executionId, error }, 'Execution replay reconciliation preflight failed')
    throw new ExecutionReplayError('preflight_unavailable', 'Execution replay reconciliation preflight is temporarily unavailable')
  }
  if (reconciledSuccessNodes.length > 0) {
    throw new ExecutionReplayError('reconciled_side_effect', 'Full replay is blocked because an external action in this run was confirmed successful. Resume from a checkpoint or replay from a later step to avoid repeating it.')
  }

  const workflowSnapshot = exec.workflow_definition
  if (!isWorkflowDefinition(workflowSnapshot)) {
    throw new ExecutionReplayError('snapshot_invalid', 'Execution has no valid workflow snapshot and cannot be replayed')
  }
  const snapshotVersion = Number(exec.workflow_version)
  if (!Number.isSafeInteger(snapshotVersion) || snapshotVersion < 1) {
    throw new ExecutionReplayError('snapshot_invalid', 'Execution has no valid workflow version snapshot and cannot be replayed')
  }

  const replayTriggerData = decodeSensitiveField('executions', 'trigger_data', exec.trigger_data)
  return startExecution({
    workflowId: exec.workflow_id as string,
    projectId: exec.project_id as string,
    userId,
    triggeredBy: 'replay',
    triggerData: (replayTriggerData && typeof replayTriggerData === 'object' ? replayTriggerData as Record<string, unknown> : {}),
    variableOverrides: carriedVariableOverrides(workflowSnapshot.variables, replayTriggerData),
    workflowDefinition: workflowSnapshot,
    workflowVersion: snapshotVersion,
    timeoutMs: Number.isSafeInteger(Number(exec.timeout_ms)) ? Number(exec.timeout_ms) : undefined,
    replayOf: executionId,
    retryRequestKey,
  })
}

/**
 * Per-run variable overrides stored on a run, read back for a run that continues it (replay, retry,
 * resume). Validated against the definition the new run will use, so a changed variable fails loudly.
 */
function carriedVariableOverrides(variables: unknown, triggerData: unknown): Record<string, unknown> {
  return readRunVariableOverrides(variables, triggerData && typeof triggerData === 'object' ? triggerData as Record<string, unknown> : {})
}

/**
 * Replay a failed/timeout run from a chosen step as a NEW execution.
 *
 * Keeps the recorded result of every step that feeds the chosen step
 * (nothing upstream re-runs, so no repeated side effects there) and
 * re-executes the chosen step and everything after it. The workflow as
 * saved NOW is used, so a fix to the chosen step takes effect — but only
 * when every carried step is unchanged in that definition; a carried step
 * that changed would have its stale result reused, which is rejected.
 *
 * Idempotent per (source, chosen step): the same combination returns the
 * run created first.
 */
export async function replayExecutionFromStep(
  executionId: string,
  userId: string,
  fromNodeId: string,
  options: { confirmSideEffects: boolean },
): Promise<string> {
  // Replay from a step is a new execution with new side effects from the
  // chosen step onward. Same explicit-confirmation contract as full replay.
  if (options?.confirmSideEffects !== true) {
    throw new Error('Explicit confirmation is required before replaying external side effects')
  }
  if (typeof fromNodeId !== 'string' || fromNodeId.length < 1 || fromNodeId.length > 200) {
    throw new Error('A valid step id is required')
  }

  const { data: origExec, error: originalExecutionLookupError } = await safeSingle(
    supabaseAdmin
      .from(TABLES.executions)
      .select('id, workflow_id, project_id, trigger_data, workflow_definition, workflow_version, timeout_ms, status')
      .eq('id', executionId),
  )
  if (originalExecutionLookupError) {
    logger.error({ executionId, error: originalExecutionLookupError }, 'Step replay source lookup failed')
    throw new Error('Execution replay source is temporarily unavailable')
  }
  if (!origExec) throw new Error('Execution not found')

  const exec = origExec as Record<string, unknown>
  // Successful runs are allowed too: re-running one step with the stored
  // upstream results is how a person tests a change without re-triggering.
  if (exec.status !== 'failed' && exec.status !== 'timeout' && exec.status !== 'completed') {
    throw new Error('Only failed or timed-out executions can be replayed from a step')
  }

  const snapshot = exec.workflow_definition as WorkflowDefinition | null
  if (!snapshot || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.edges)) {
    throw new Error('The run has no valid workflow snapshot and cannot be replayed from a step')
  }
  if (!definitionHasNode(snapshot, fromNodeId)) {
    throw new Error('The chosen step is not part of this run\'s workflow snapshot')
  }

  // The published snapshot drives the new run — this is a production
  // continuation, so it re-serves what production serves. A draft fix must
  // be published first (the canvas's publish badge tracks exactly this);
  // debug replays with overrides deliberately run the draft instead. The
  // published definition must be structurally valid before anything happens.
  const { data: workflow, error: workflowLookupError } = await safeSingle(
    supabaseAdmin
      .from(TABLES.workflows)
      .select('definition, version, published_definition, published_version')
      .eq('id', String(exec.workflow_id))
      .eq('project_id', String(exec.project_id))
      .maybeSingle(),
  )
  if (workflowLookupError) {
    logger.error({ executionId, error: workflowLookupError }, 'Step replay workflow lookup failed')
    throw new Error('Workflow lookup is temporarily unavailable')
  }
  const replayDefinition = (workflow?.published_definition ?? workflow?.definition) as WorkflowDefinition | undefined
  if (!workflow || !isWorkflowDefinition(replayDefinition)) {
    throw new Error('The workflow no longer exists and the run cannot be replayed from a step')
  }
  const currentDefinition = replayDefinition as WorkflowDefinition

  // Carry only the chosen step's upstream. The prior run's step rows decide
  // safety: an unknown-outcome step anywhere in the run blocks the replay
  // (its side effect may or may not have happened), and a carried step that
  // changed in the current definition would have a stale result reused.
  const upstreamIds = computeUpstreamNodeIds(snapshot, fromNodeId)
  const { data: stepRows, error: stepRowsError } = await supabaseAdmin
    .from(TABLES.node_executions)
    .select('id, node_id, node_type, input, status, error')
    .eq('execution_id', executionId)
  if (stepRowsError) {
    logger.error({ executionId, error: stepRowsError }, 'Step replay prior-steps lookup failed')
    throw new Error('Execution replay source is temporarily unavailable')
  }
  const steps = (stepRows || []).map((row: Record<string, unknown>) => ({
    ...row,
    input: decodeSensitiveField('node_executions', 'input', row.input),
    error: decodeSensitiveField('node_executions', 'error', row.error),
  }))
  if (findUnknownOutcomeStep(steps)) {
    throw new Error('A step in this run may already have acted on an outside service and its outcome is unknown. Check the result with the provider first.')
  }
  const reconciledSuccessNodes = await getReconciledSucceededNodeIds(executionId, (stepRows || []) as Record<string, unknown>[])
  const repeatedConfirmedAction = findReconciledSuccessInReplayRange(snapshot, fromNodeId, reconciledSuccessNodes)
  if (repeatedConfirmedAction) {
    throw new Error(`Replay would repeat an external action already confirmed successful at step ${repeatedConfirmedAction}; choose a step after that action.`)
  }
  const checkpointedCarried = carriedStepIds(steps).filter((nodeId) => upstreamIds.includes(nodeId))
  if (checkpointedCarried.length < 1) {
    throw new Error('The chosen step has no completed upstream steps to carry; use replay from the start instead')
  }
  const changed = findChangedCarriedSteps(snapshot, currentDefinition, checkpointedCarried)
  if (changed.length) {
    throw new Error(`These carried steps have since changed in the workflow: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}. Run from the start instead.`)
  }

  const replayTriggerData = decodeSensitiveField('executions', 'trigger_data', exec.trigger_data)
  return startExecution({
    workflowId: String(exec.workflow_id),
    projectId: String(exec.project_id),
    userId,
    triggeredBy: 'replay',
    triggerData: (replayTriggerData && typeof replayTriggerData === 'object' ? replayTriggerData as Record<string, unknown> : {}),
    variableOverrides: carriedVariableOverrides(currentDefinition.variables, replayTriggerData),
    workflowDefinition: currentDefinition,
    workflowVersion: typeof (workflow.published_version ?? workflow.version) === 'number' ? Number(workflow.published_version ?? workflow.version) : undefined,
    timeoutMs: Number.isSafeInteger(Number(exec.timeout_ms)) ? Number(exec.timeout_ms) : undefined,
    replayOf: executionId,
    resumeFrom: executionId,
    resumeNodeFilter: checkpointedCarried,
    retryRequestKey: `replay-step:${crypto.createHash('sha256').update(JSON.stringify([executionId, fromNodeId])).digest('hex')}`,
  })
}

/**
 * The set of node types whose parameters may be patched on a debug replay.
 *
 * Time-travel debugging is for AI/LLM iteration: tweak a prompt, swap a model,
 * change a temperature or max-tokens cap. It is *not* a license to swap the
 * integration a node talks to or to inject a credential/reference the user
 * could not have selected in the editor. The allowlist below keeps the
 * patched draft inside the AI/LLM/branch surface area; everything else
 * (custom_connector, integration_action, sub_workflow, http_request, etc.)
 * keeps the saved workflow's parameters, so a debug replay can never be
 * used to talk to a different external system than the original run did.
 */
export const DEBUG_REPLAY_PATCHABLE_NODE_TYPES = new Set([
  'ai_agent',
  'openai_completion',
  'rag_query',
  'condition',
  'code',
  'set_variable',
  'formula',
])

/**
 * Fields a debug-replay patch may set on a patchable node's `data`.
 *
 * `credentialId` is intentionally absent: the saved workflow's credential
 * selection is what authorizes the node to talk to a given external system,
 * and a debug replay never re-selects it. Same for `connectorId`,
 * `operation`, `workflowId`, and other reference fields — the saved workflow
 * is the source of truth for cross-resource references.
 */
const DEBUG_REPLAY_ALLOWED_DATA_KEYS = new Set([
  // AI / LLM nodes
  'systemPrompt',
  'userMessage',
  'model',
  'temperature',
  'maxTokens',
  'topP',
  'frequencyPenalty',
  'presencePenalty',
  'stopSequences',
  'responseFormat',
  'tools',
  'toolChoice',
  'maxIterations',
  // AI guardrails (Gap #4 item 2): structured JSON output validation +
  // self-healing retries. Patchable on a debug replay so users can
  // iterate on the schema and retry budget without re-saving the
  // workflow.
  'enforceJsonSchema',
  'jsonSchema',
  'selfHealRetries',
  // RAG query tuning
  'query',
  'topK',
  'similarityThreshold',
  // Condition / branching
  'conditions',
  'expression',
  'combinator',
  // Code / set-variable / formula tuning
  'code',
  'expressionLanguage',
  'assignments',
  'value',
  // Common label/note fields (cosmetic only, never executed)
  'label',
  'note',
])

/**
 * Secret patterns a debug-replay patch is never allowed to carry. Even
 * though the field allowlist above already excludes credential payloads,
 * a user could paste a key directly into a `systemPrompt` or `code` field;
 * strip those values before the patched definition reaches the engine.
 * Mirrors the generator route's SECRET_VALUE pattern so the two surfaces
 * cannot drift on what counts as a leaked secret.
 */
const DEBUG_REPLAY_SECRET_VALUE = /(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{15,}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z]+ PRIVATE KEY-----)/

const DEBUG_REPLAY_MAX_OVERRIDES = 25
const DEBUG_REPLAY_MAX_OVERRIDE_BYTES = 200_000

function sanitizeDebugReplayOverride(value: unknown, depth = 0): unknown {
  if (depth > 12) return undefined
  if (typeof value === 'string') {
    if (DEBUG_REPLAY_SECRET_VALUE.test(value)) return ''
    return value.slice(0, 20_000)
  }
  if (Array.isArray(value)) {
    if (value.length > 200) return undefined
    return value.map(item => sanitizeDebugReplayOverride(item, depth + 1)).filter(item => item !== undefined)
  }
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    let count = 0
    for (const [key, childValue] of Object.entries(value as Record<string, unknown>)) {
      if (count++ > 200) break
      if (!DEBUG_REPLAY_ALLOWED_DATA_KEYS.has(key)) continue
      const sanitized = sanitizeDebugReplayOverride(childValue, depth + 1)
      if (sanitized !== undefined) output[key] = sanitized
    }
    return output
  }
  return value
}

export interface DebugReplayNodeOverride {
  nodeId: string
  data: Record<string, unknown>
}

export interface DebugReplayResult {
  executionId: string
  fromNodeId: string
  patchedDefinition: WorkflowDefinition
  appliedOverrides: Array<{ nodeId: string; type: string; fields: string[] }>
}

/**
 * Replay a run from a chosen step as a NEW execution, with inline per-node
 * overrides applied to a *copy* of the saved workflow definition. The saved
 * workflow is never modified — this is the "time-travel debugging" surface
 * for AI Agent Observability: click any past trace, tweak the system prompt
 * or tool schema at that step, replay from there, and inspect the new run
 * without re-running upstream steps and without touching the saved draft.
 *
 * Unlike {@link replayExecutionFromStep}, this accepts any *terminal* run
 * (completed/failed/timeout/cancelled), because the goal is iteration on a
 * past AI step — not retrying a failed run. The carried-upstream contract
 * is the same: only steps that feed the chosen step keep their recorded
 * result, and an unknown-outcome step anywhere in the run blocks the
 * replay (its side effect may or may not have happened).
 *
 * Patches are restricted by {@link DEBUG_REPLAY_PATCHABLE_NODE_TYPES} and
 * {@link DEBUG_REPLAY_ALLOWED_DATA_KEYS}; secret values are stripped by
 * {@link sanitizeDebugReplayOverride}. The patched definition is validated
 * against the workflow schema and the DAG validator before the new run
 * is created.
 *
 * Idempotent per (source, chosen step, overrides digest): the same
 * combination returns the run created first.
 */
export async function replayExecutionFromStepWithOverrides(
  executionId: string,
  userId: string,
  fromNodeId: string,
  options: {
    confirmSideEffects: boolean
    nodeOverrides?: DebugReplayNodeOverride[]
  },
): Promise<DebugReplayResult> {
  if (options?.confirmSideEffects !== true) {
    throw new Error('Explicit confirmation is required before replaying external side effects')
  }
  if (typeof fromNodeId !== 'string' || fromNodeId.length < 1 || fromNodeId.length > 200) {
    throw new Error('A valid step id is required')
  }
  const overrides = Array.isArray(options.nodeOverrides) ? options.nodeOverrides : []
  if (overrides.length > DEBUG_REPLAY_MAX_OVERRIDES) {
    throw new Error(`Too many node overrides (max ${DEBUG_REPLAY_MAX_OVERRIDES})`)
  }

  const { data: origExec, error: originalExecutionLookupError } = await safeSingle(
    supabaseAdmin
      .from(TABLES.executions)
      .select('id, workflow_id, project_id, trigger_data, workflow_definition, workflow_version, timeout_ms, status')
      .eq('id', executionId),
  )
  if (originalExecutionLookupError) {
    logger.error({ executionId, error: originalExecutionLookupError }, 'Debug replay source lookup failed')
    throw new Error('Execution replay source is temporarily unavailable')
  }
  if (!origExec) throw new Error('Execution not found')

  const exec = origExec as Record<string, unknown>
  // Debug replay is for iteration on a past step, not retry of a failure;
  // accept any terminal status so completed runs can be re-explored.
  const status = String(exec.status)
  if (!['completed', 'failed', 'timeout', 'cancelled'].includes(status)) {
    throw new Error('Only terminal executions can be replayed from a step')
  }

  const snapshot = exec.workflow_definition as WorkflowDefinition | null
  if (!snapshot || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.edges)) {
    throw new Error('The run has no valid workflow snapshot and cannot be replayed from a step')
  }
  if (!definitionHasNode(snapshot, fromNodeId)) {
    throw new Error('The chosen step is not part of this run\'s workflow snapshot')
  }

  // The saved workflow drives the new run; overrides patch a CLONE of it.
  const { data: workflow, error: workflowLookupError } = await safeSingle(
    supabaseAdmin
      .from(TABLES.workflows)
      .select('definition, version')
      .eq('id', String(exec.workflow_id))
      .eq('project_id', String(exec.project_id))
      .maybeSingle(),
  )
  if (workflowLookupError) {
    logger.error({ executionId, error: workflowLookupError }, 'Debug replay workflow lookup failed')
    throw new Error('Workflow lookup is temporarily unavailable')
  }
  if (!workflow || !isWorkflowDefinition(workflow.definition)) {
    throw new Error('The workflow no longer exists and the run cannot be replayed from a step')
  }
  const currentDefinition = structuredClone(workflow.definition as WorkflowDefinition)

  // Apply overrides to the cloned definition. Patches are restricted to
  // the AI/LLM/branch surface area; secret values are stripped; the
  // credential/connector/workflow references the saved workflow holds are
  // preserved verbatim. The applied-fields list is returned to the caller
  // so the UI can show exactly what changed in the debug run.
  const appliedOverrides: DebugReplayResult['appliedOverrides'] = []
  const snapshotNodeById = new Map(snapshot.nodes.map(node => [node.id, node.type]))
  const overridesByNodeId = new Map<string, DebugReplayNodeOverride>()
  for (const override of overrides) {
    if (!override || typeof override.nodeId !== 'string' || override.nodeId.length < 1 || override.nodeId.length > 200) {
      throw new Error('Each override must reference a valid nodeId')
    }
    if (!snapshotNodeById.has(override.nodeId)) {
      throw new Error(`Override references a node that is not part of this run: ${override.nodeId}`)
    }
    if (overridesByNodeId.has(override.nodeId)) {
      throw new Error(`Duplicate override for node: ${override.nodeId}`)
    }
    const dataBytes = Buffer.byteLength(JSON.stringify(override.data || {}), 'utf8')
    if (dataBytes > DEBUG_REPLAY_MAX_OVERRIDE_BYTES) {
      throw new Error(`Override for node ${override.nodeId} exceeds the 200 KB limit`)
    }
    overridesByNodeId.set(override.nodeId, override)
  }
  for (const node of currentDefinition.nodes) {
    const override = overridesByNodeId.get(node.id)
    if (!override) continue
    if (!DEBUG_REPLAY_PATCHABLE_NODE_TYPES.has(node.type)) {
      throw new Error(`Node ${node.id} (type ${node.type}) does not support debug-replay overrides`)
    }
    const sanitized = sanitizeDebugReplayOverride(override.data) as Record<string, unknown> | undefined
    if (!sanitized || typeof sanitized !== 'object') {
      continue
    }
    const appliedFields: string[] = []
    for (const [key, value] of Object.entries(sanitized)) {
      // Merge per-key so a patch can update the system prompt without
      // wiping the existing model selection. Reference fields the
      // allowlist excludes (credentialId, connectorId, workflowId, …)
      // stay whatever the saved workflow already has.
      node.data[key] = value
      appliedFields.push(key)
    }
    if (appliedFields.length) {
      appliedOverrides.push({ nodeId: node.id, type: node.type, fields: appliedFields })
    }
  }

  // Validate the patched definition against the schema and DAG before any
  // external state is touched. A patch that breaks the workflow shape is
  // rejected at the boundary; the engine never sees it.
  const patchedValidation = WorkflowDefinitionSchema.safeParse(currentDefinition)
  if (!patchedValidation.success) {
    throw new Error('The patched workflow definition failed schema validation')
  }
  const patchedDefinition = patchedValidation.data as WorkflowDefinition
  const dagValidation = validateWorkflowDAG(patchedDefinition)
  if (!dagValidation.isValid) {
    throw new Error(`The patched workflow failed structural validation: ${dagValidation.errors.slice(0, 3).join('; ')}`)
  }

  // Carry only the chosen step's upstream, exactly like the strict replay:
  // an unknown-outcome step anywhere blocks the replay, and a carried step
  // that changed in the saved workflow would have a stale result reused.
  const upstreamIds = computeUpstreamNodeIds(snapshot, fromNodeId)
  const { data: stepRows, error: stepRowsError } = await supabaseAdmin
    .from(TABLES.node_executions)
    .select('id, node_id, node_type, input, status, error')
    .eq('execution_id', executionId)
  if (stepRowsError) {
    logger.error({ executionId, error: stepRowsError }, 'Debug replay prior-steps lookup failed')
    throw new Error('Execution replay source is temporarily unavailable')
  }
  const steps = (stepRows || []).map((row: Record<string, unknown>) => ({
    ...row,
    input: decodeSensitiveField('node_executions', 'input', row.input),
    error: decodeSensitiveField('node_executions', 'error', row.error),
  }))
  if (findUnknownOutcomeStep(steps)) {
    throw new Error('A step in this run may already have acted on an outside service and its outcome is unknown. Check the result with the provider first.')
  }
  const reconciledSuccessNodes = await getReconciledSucceededNodeIds(executionId, (stepRows || []) as Record<string, unknown>[])
  const repeatedConfirmedAction = findReconciledSuccessInReplayRange(snapshot, fromNodeId, reconciledSuccessNodes)
  if (repeatedConfirmedAction) {
    throw new Error(`Replay would repeat an external action already confirmed successful at step ${repeatedConfirmedAction}; choose a step after that action.`)
  }
  const checkpointedCarried = carriedStepIds(steps).filter((nodeId) => upstreamIds.includes(nodeId))
  if (checkpointedCarried.length < 1) {
    throw new Error('The chosen step has no completed upstream steps to carry; use replay from the start instead')
  }
  const changed = findChangedCarriedSteps(snapshot, currentDefinition, checkpointedCarried)
  if (changed.length) {
    throw new Error(`These carried steps have since changed in the workflow: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}. Run from the start instead.`)
  }

  // The overrides digest binds the idempotency key to the exact patch the
  // caller applied, so two debug replays with different prompts produce
  // two different runs (and two identical patches converge on one run).
  const overridesDigest = overrides.length === 0
    ? 'none'
    : crypto.createHash('sha256').update(JSON.stringify(overrides.map(o => ({ nodeId: o.nodeId, data: o.data })))).digest('hex').slice(0, 32)
  const replayTriggerData = decodeSensitiveField('executions', 'trigger_data', exec.trigger_data)
  const newId = await startExecution({
    workflowId: String(exec.workflow_id),
    projectId: String(exec.project_id),
    userId,
    triggeredBy: 'replay',
    triggerData: {
      ...(replayTriggerData && typeof replayTriggerData === 'object' ? replayTriggerData as Record<string, unknown> : {}),
      __laylaflow_debug_replay: true,
      __laylaflow_debug_replay_overrides: appliedOverrides.map(o => ({ nodeId: o.nodeId, type: o.type, fields: o.fields })),
      __laylaflow_debug_replay_from: fromNodeId,
    },
    variableOverrides: carriedVariableOverrides(patchedDefinition.variables, replayTriggerData),
    workflowDefinition: patchedDefinition,
    workflowVersion: typeof workflow.version === 'number' ? workflow.version : undefined,
    timeoutMs: Number.isSafeInteger(Number(exec.timeout_ms)) ? Number(exec.timeout_ms) : undefined,
    replayOf: executionId,
    resumeFrom: executionId,
    resumeNodeFilter: checkpointedCarried,
    retryRequestKey: `debug-replay-step:${crypto.createHash('sha256').update(JSON.stringify([executionId, fromNodeId, overridesDigest])).digest('hex')}`,
  })
  return {
    executionId: newId,
    fromNodeId,
    patchedDefinition,
    appliedOverrides,
  }
}

export async function cancelExecution(executionId: string): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('cancel_execution_tree', {
    p_execution_id: executionId,
  })
  if (error) {
    logger.error({ executionId, error }, 'Atomic execution-tree cancellation failed')
    throw new Error('Execution cancellation could not be completed; retry the operation')
  }
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error('Execution cancellation returned no execution tree')
  }

  // The database transition is atomic and durable. Abort workers only after
  // commit; if this process does not own a descendant worker, its heartbeat
  // will observe the cancelled status and abort at the next lease check.
  const cancelledIds: string[] = []
  for (const row of data as Array<{ execution_id?: unknown; previous_status?: unknown; changed?: unknown }>) {
    if (typeof row.execution_id !== 'string' || !row.execution_id) continue
    cancelledIds.push(row.execution_id)
    requestExecutionAbort(row.execution_id)
    clearExecutionCredentialCache(row.execution_id)
  }
  if (!cancelledIds.includes(executionId)) {
    throw new Error('Execution cancellation did not include the requested root execution')
  }
  logger.info({
    executionId,
    descendantCount: Math.max(0, cancelledIds.length - 1),
    cancelledExecutionIds: cancelledIds,
  }, 'Execution tree cancellation committed')
}

async function executeSubWorkflow(
  node: { id: string; type: string; data: Record<string, unknown> },
  context: Record<string, unknown>,
  parentExecutionId: string,
  parentProjectId: string,
  createdBy: string | null,
  orgId: string,
  timeoutMs: number,
  signal: AbortSignal,
  parentWorkerLeaseId?: string,
  /** Set when "Run once per item" starts one child run per list entry. */
  loopIndex?: number,
): Promise<{ output: Record<string, unknown>; error?: { message: string; code?: string; retryable?: boolean }; durationMs: number }> {
  const start = Date.now()
  const childWorkflowId = String(node.data.workflowId || '')
  if (!childWorkflowId) return { output: {}, error: { message: 'Sub Workflow requires a workflowId', code: 'SUBWORKFLOW_CONFIG', retryable: false }, durationMs: 0 }
  const depthRaw = context.__laylaflow_subflow_depth
  const depth = Number.isInteger(depthRaw) ? Number(depthRaw) : 0
  if (depth >= 3) return { output: {}, error: { message: 'Sub Workflow nesting limit exceeded', code: 'SUBWORKFLOW_DEPTH', retryable: false }, durationMs: 0 }
  const { data: childWorkflow, error: childError } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id,project_id,definition,version,published_definition,published_version,is_active')
    .eq('id', childWorkflowId)
    .eq('project_id', parentProjectId)
    .maybeSingle()
  if (childError) {
    logger.error({ parentExecutionId, childWorkflowId, error: childError }, 'Sub-workflow lookup failed')
    return { output: {}, error: { message: 'Sub Workflow lookup is temporarily unavailable', code: 'SUBWORKFLOW_LOOKUP_UNAVAILABLE', retryable: true }, durationMs: Date.now() - start }
  }
  if (!childWorkflow) return { output: {}, error: { message: 'Sub Workflow not found in the current project', code: 'SUBWORKFLOW_NOT_FOUND', retryable: false }, durationMs: Date.now() - start }
  // Production semantics: the parent runs the child's published snapshot, so
  // only activity gates it — the child's draft validity is irrelevant to what
  // has already been promoted.
  if (!childWorkflow.is_active) return { output: {}, error: { message: 'Sub Workflow must be active and valid', code: 'SUBWORKFLOW_INVALID', retryable: false }, durationMs: Date.now() - start }
  if (signal.aborted) return { output: {}, error: { message: 'Execution cancelled', code: 'EXECUTION_CANCELLED', retryable: false }, durationMs: Date.now() - start }

  let childId: string
  try {
    // A parent worker can die while waiting for its durable child. On safe
    // parent recovery, reattach to that child instead of creating a second
    // child execution and repeating the nested workflow's external actions.
    // The lookup uses the plaintext parent columns (migration 0101): the former
    // .contains('trigger_data', { parentExecutionId, parentNodeId: node.id })
    // containment filter cannot match once trigger_data is sealed at rest.
    // In a per-item loop one node owns many children, so the lookup would hand every item the
    // same child. Each item is identified by its own idempotency key instead (below).
    const { data: existingChild, error: existingChildError } = loopIndex !== undefined
      ? { data: null, error: null }
      : await supabaseAdmin
        .from(TABLES.executions)
        .select('id')
        .eq('project_id', parentProjectId)
        .eq('parent_execution_id', parentExecutionId)
        .eq('parent_node_id', node.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
    if (existingChildError) throw existingChildError

    if (existingChild?.id) {
      childId = String(existingChild.id)
    } else {
      childId = await startExecution({
        workflowId: String(childWorkflow.id),
        projectId: String(childWorkflow.project_id),
        userId: createdBy || undefined,
        triggeredBy: 'sub_workflow',
        triggerData: {
          parentExecutionId,
          parentNodeId: node.id,
          input: context,
          __laylaflow_subflow_depth: depth + 1,
        },
        background: true,
        timeoutMs: Math.min(timeoutMs, 300000),
        workflowDefinition: (childWorkflow.published_definition ?? childWorkflow.definition) as WorkflowDefinition,
        workflowVersion: Number(childWorkflow.published_version ?? (childWorkflow.version || 1)),
        // A stale parent worker and its recovery replacement may both reach
        // this point. The DB's unique trigger-idempotency index makes child
        // creation converge on one durable child even if both lookup queries
        // observed no row before either insert committed.
        triggerIdempotencyKey: `subworkflow:${crypto.createHash('sha256').update(JSON.stringify([parentExecutionId, node.id])).digest('hex')}`,
        // A per-item loop owns one child per list entry, so the item position joins the key.
        ...(loopIndex === undefined ? {} : { triggerIdempotencyKey: `subworkflow:${crypto.createHash('sha256').update(JSON.stringify([parentExecutionId, node.id, loopIndex])).digest('hex')}` }),
        requireActive: true,
        parentWorkerLeaseId,
      })
    }
  } catch (error) {
    return { output: {}, error: { message: error instanceof Error ? error.message : 'Failed to start Sub Workflow', code: 'SUBWORKFLOW_START_FAILED', retryable: false }, durationMs: Date.now() - start }
  }

  const deadline = Date.now() + Math.min(timeoutMs, 300000)
  let childStatusReadFailed = false
  while (Date.now() < deadline) {
    if (signal.aborted) {
      const childCancelled = await cancelSubWorkflowChild(parentExecutionId, childId, 'parent_cancelled')
      return {
        output: childCancelled ? {} : { childExecutionId: childId, status: 'cancellation_pending' },
        error: childCancelled
          ? { message: 'Execution cancelled', code: 'EXECUTION_CANCELLED', retryable: false }
          : { message: 'Execution was cancelled, but nested child cancellation is incomplete and requires reconciliation.', code: 'SUBWORKFLOW_CANCELLATION_INCOMPLETE', retryable: true },
        durationMs: Date.now() - start,
      }
    }
    const { data: child, error: childStatusError } = await supabaseAdmin.from(TABLES.executions).select('status,context,error').eq('id', childId).eq('project_id', parentProjectId).maybeSingle()
    if (childStatusError) {
      // A transient read failure is not evidence that the child is missing or
      // stalled. Keep polling while time remains, but never cancel a child
      // solely because its status could not be observed.
      childStatusReadFailed = true
      logger.warn({ parentExecutionId, childExecutionId: childId, error: childStatusError }, 'Could not read nested execution status; preserving child while retrying')
      await new Promise(resolve => setTimeout(resolve, 500))
      continue
    }
    const status = String(child?.status || '')
    // The child row's context/error are sealed at rest; decode before use.
    const childContextValue = child ? decodeSensitiveField('executions', 'context', child.context) : undefined
    const childErrorValue = child ? decodeSensitiveField('executions', 'error', child.error) : undefined
    if (status === 'completed') {
      const childContext = childContextValue && typeof childContextValue === 'object' ? childContextValue as Record<string, unknown> : {}
      return { output: { childExecutionId: childId, status, context: childContext }, durationMs: Date.now() - start }
    }
    if (['failed','timeout','cancelled'].includes(status)) {
      const childErrorData = childErrorValue && typeof childErrorValue === 'object' ? childErrorValue as Record<string, unknown> : {}
      const childContext = childContextValue && typeof childContextValue === 'object' ? childContextValue as Record<string, unknown> : {}
      const failureMessage = typeof childErrorData.message === 'string'
        ? childErrorData.message.slice(0, 2000)
        : `Sub Workflow ${status}`
      // Preserve the child's terminal context and diagnostics in the parent
      // node output. The parent can now distinguish a child failure from a
      // generic sub-workflow error and inspect the exact failed child run.
      return {
        output: {
          childExecutionId: childId,
          status,
          context: childContext,
          error: {
            message: failureMessage,
            ...(typeof childErrorData.code === 'string' ? { code: childErrorData.code.slice(0, 120) } : {}),
          },
        },
        error: { message: failureMessage, code: 'SUBWORKFLOW_FAILED', retryable: status === 'timeout' },
        durationMs: Date.now() - start,
      }
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (childStatusReadFailed) {
    // The child may still be running: do not cascade cancellation from an
    // observation timeout. A recovered parent can reattach using the durable
    // parentExecutionId/parentNodeId relationship.
    return {
      output: { childExecutionId: childId, status: 'unknown' },
      error: { message: 'Sub Workflow status could not be confirmed before the deadline; the child was left running for safe reconciliation.', code: 'SUBWORKFLOW_STATUS_UNAVAILABLE', retryable: true },
      durationMs: Date.now() - start,
    }
  }
  const childCancelled = await cancelSubWorkflowChild(parentExecutionId, childId, 'child_timeout')
  if (!childCancelled) {
    return {
      output: { childExecutionId: childId, status: 'cancellation_pending' },
      error: { message: 'Sub Workflow timed out, but child cancellation is incomplete. The child remains linked to this parent for reconciliation.', code: 'SUBWORKFLOW_CANCELLATION_INCOMPLETE', retryable: true },
      durationMs: Date.now() - start,
    }
  }
  return { output: { childExecutionId: childId, status: 'cancelled' }, error: { message: 'Sub Workflow timed out', code: 'SUBWORKFLOW_TIMEOUT', retryable: true }, durationMs: Date.now() - start }
}


/**
 * Cancellation is idempotent, but a failed descendant lookup/update means the
 * child may still be running. Never hide that partial failure: log the durable
 * parent/child relationship and let the caller preserve a retryable diagnostic.
 */
async function cancelSubWorkflowChild(
  parentExecutionId: string,
  childExecutionId: string,
  reason: 'parent_cancelled' | 'child_timeout',
): Promise<boolean> {
  try {
    await cancelExecution(childExecutionId)
    return true
  } catch (error) {
    logger.error(
      { parentExecutionId, childExecutionId, reason, error },
      'Sub-workflow child cancellation is incomplete; descendant reconciliation must be retried',
    )
    return false
  }
}


// Full workflow execution (topological)
/**
 * Durable delays (Phase 2 work package 2.2): a delay longer than the
 * in-process threshold pauses the execution transactionally (wait_kind
 * 'delay' with a resume_at timestamp, lease released) instead of sleeping
 * with the lease held, so a worker restart neither re-sleeps the whole delay
 * nor holds capacity while waiting. The wait-resume sweep flips due waits
 * back to 'pending'; checkpoint replay then skips the completed wait node
 * with its recorded output. Delays up to the threshold keep sleeping
 * in-process exactly as before.
 */
export const DURABLE_DELAY_THRESHOLD_SECONDS = 60
export const DURABLE_DELAY_MAX_SECONDS = 86_400

/**
 * The durable iterator store is built lazily so importing this module during a
 * production build (without runtime credentials) never touches Supabase.
 */
let durableIteratorStoreInstance: IteratorRunStore | null = null
function getDurableIteratorStore(): IteratorRunStore {
  durableIteratorStoreInstance ||= createSupabaseIteratorStore()
  return durableIteratorStoreInstance
}

export async function runWorkflowExecution(
  executionId: string,
  storedDefinition: WorkflowDefinition,
  triggerData: Record<string, unknown>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  projectId?: string,
  workerLeaseId?: string,
): Promise<void> {
  const start = Date.now()
  const effectiveTimeoutMs = Math.max(1000, Math.min(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, 900000))
  if (!projectId) throw new Error('Execution requires a projectId')
  // Sub-nodes (a Chat Model plugged into an AI step) are never run as steps: their values are folded into the step
  // they plug into, so the model policy, budget and credential rules below apply to them unchanged.
  const definition = applyDefaultModelTier(foldAttachments(stripStepNotes(bypassDisabledSteps(storedDefinition))))

  // Field-aware write boundary: seal executions.context/error at rest for every
  // caller. Null/undefined keep their semantics (encode passes them through);
  // the caller's object is never mutated.
  const updateExecution = (changes: Record<string, unknown>) => {
    const encoded: Record<string, unknown> = { ...changes }
    if ('context' in encoded && encoded.context != null) encoded.context = encodeSensitiveField('executions', 'context', encoded.context)
    if ('error' in encoded && encoded.error != null) encoded.error = encodeSensitiveField('executions', 'error', encoded.error)
    let query = supabaseAdmin.from(TABLES.executions).update(encoded).eq('id', executionId)
    if (workerLeaseId) query = query.eq('worker_lease_id', workerLeaseId)
    return query
  }

  const updateNodeExecution = (nodeExecutionId: string, changes: Record<string, unknown>) => {
    const encoded: Record<string, unknown> = { ...changes }
    if ('input' in encoded && encoded.input != null) encoded.input = encodeSensitiveField('node_executions', 'input', encoded.input)
    if ('output' in encoded && encoded.output != null) encoded.output = encodeSensitiveField('node_executions', 'output', encoded.output)
    if ('error' in encoded && encoded.error != null) encoded.error = encodeSensitiveField('node_executions', 'error', encoded.error)
    let query = supabaseAdmin.from(TABLES.node_executions).update(encoded).eq('id', nodeExecutionId)
    if (workerLeaseId) query = query.eq('worker_lease_id', workerLeaseId)
    return query
  }

  const hasWorkerLease = async (): Promise<boolean> => {
    if (!workerLeaseId) return true
    const { data, error } = await supabaseAdmin
      .from(TABLES.executions)
      .select('worker_lease_id, status')
      .eq('id', executionId)
      .maybeSingle()
    if (error) throw error
    return data?.status === 'running' && data.worker_lease_id === workerLeaseId
  }

  // Keep execution-scoped secrets and cancellation handles from surviving
  // exceptional exits.
  const executionAbortController = new AbortController()
  executionAbortControllers.set(executionId, executionAbortController)
  try {

  // The worker atomically claims the execution before entering this function.
  // Do not issue an unconditional `status = running` update here: a user may
  // cancel the execution in the small window between worker claim and engine
  // entry, and resurrecting it would violate the terminal-state invariant.
  const initialNodeUpdate = updateExecution({ current_node_id: null })
  const { error: currentNodeError } = await initialNodeUpdate.eq('status', 'running')
  if (currentNodeError) throw currentNodeError

  const executionCreatedById = await executionCreatedBy(executionId)
  const executionWorkflowId = await executionWorkflowIdOf(executionId)
  const { data: projectRecord, error: projectRecordError } = await supabaseAdmin
    .from(TABLES.projects)
    .select('org_id')
    .eq('id', projectId)
    .maybeSingle()
  if (projectRecordError || !projectRecord?.org_id) throw projectRecordError || new Error('Execution project organization could not be resolved')
  const executionOrgId = String(projectRecord.org_id)

  let nodes = definition.nodes
  let edges = definition.edges
  let nodeById = new Map(nodes.map(node => [node.id, node] as const))
  const adjList: Map<string, WorkflowDefinition['edges']> = new Map()
  const remainingPredecessors = new Map<string, number>()
  const activePredecessors = new Map<string, number>()
  const queued = new Set<string>()
  const completedOrSkipped = new Set<string>()

  // Resume from durable checkpoints after a worker restart. Successful and
  // skipped nodes are never executed again; their stored outputs are replayed
  // through the DAG so branch decisions and downstream readiness are rebuilt.
  const { data: persistedExecution, error: persistedExecutionError } = await supabaseAdmin
    .from(TABLES.executions)
    .select('context, triggered_by, workflow_id')
    .eq('id', executionId)
    .maybeSingle()
  // A failed checkpoint read must never look like an empty context: doing so
  // would rebuild the workflow from its trigger and repeat already completed
  // external side effects after a transient database outage.
  if (persistedExecutionError) {
    logger.error({ executionId, error: persistedExecutionError }, 'Execution checkpoint context lookup failed')
    throw new Error('Execution checkpoint context is temporarily unavailable')
  }
  // Keep the reserved nesting-depth marker at the execution-context root.
  // Child executions receive it in triggerData; without this promotion the
  // subworkflow executor would always read depth zero after every handoff.
  const rawInheritedDepth = triggerData.__laylaflow_subflow_depth
  const inheritedSubworkflowDepth = rawInheritedDepth === undefined ? 0 : rawInheritedDepth
  if (typeof inheritedSubworkflowDepth !== 'number' || !Number.isSafeInteger(inheritedSubworkflowDepth) || inheritedSubworkflowDepth < 0 || inheritedSubworkflowDepth > 3) {
    throw new Error('Invalid persisted sub-workflow nesting depth')
  }
  // The persisted context is sealed at rest; decode before the object check so
  // an envelope string is not mistaken for an absent context (which is what the
  // previous direct `persistedExecution?.context` access would see).
  // Per-run variable overrides apply to this run and to its resumes. They are
  // checked against the definition that is running, and kept out of the
  // trigger data that nodes can read.
  const runWorkflowVariables = resolveRunWorkflowVariables(definition.variables, triggerData)
  const { visibleTriggerData } = runWorkflowVariables
  const persistedContextValue = persistedExecution ? decodeSensitiveField('executions', 'context', persistedExecution.context) : undefined
  // executions.context defaults to '{}' (migration 0001), so a brand-new run reads back an empty object. That is
  // not a checkpoint: only a context that already holds keys continues a previous run. Treating '{}' as a
  // checkpoint dropped the trigger payload and every node saw an empty triggerData.
  const persistedContextIsCheckpoint = Boolean(persistedContextValue)
    && typeof persistedContextValue === 'object'
    && !Array.isArray(persistedContextValue)
    && Object.keys(persistedContextValue as Record<string, unknown>).length > 0
  let context: Record<string, unknown> = persistedContextIsCheckpoint
    ? { ...(persistedContextValue as Record<string, unknown>) }
    : { triggerData: visibleTriggerData, __laylaflow_subflow_depth: inheritedSubworkflowDepth }
  if (context.triggerData === undefined) context = { ...context, triggerData: visibleTriggerData }
  // Organization variables ({{vars.NAME}}) are read fresh each time a run starts or resumes.
  // Test runs read test values; real triggers read production values. {{system.NAME}} are built-in values.
  const runEnvironment = environmentForTrigger(typeof persistedExecution?.triggered_by === 'string' ? persistedExecution.triggered_by : undefined)
  const runStartedAt = new Date()
  context = {
    ...context,
    vars: await loadOrgVariables(executionOrgId, runEnvironment),
    // Workflow variables: {{ workflow.name }}. Each takes its default value for this run.
    workflow: runWorkflowVariables.workflow,
    system: {
      environment: runEnvironment,
      executionId,
      workflowId: typeof persistedExecution?.workflow_id === 'string' ? persistedExecution.workflow_id : '',
      now: runStartedAt.toISOString(),
      today: runStartedAt.toISOString().slice(0, 10),
      timestamp: runStartedAt.getTime(),
    },
  }
  const persistedDepth = context.__laylaflow_subflow_depth
  if (persistedDepth === undefined) {
    context = { ...context, __laylaflow_subflow_depth: inheritedSubworkflowDepth }
  } else if (typeof persistedDepth !== 'number' || !Number.isSafeInteger(persistedDepth) || persistedDepth < 0 || persistedDepth > 3 || persistedDepth !== inheritedSubworkflowDepth) {
    throw new Error('Persisted execution context has an invalid sub-workflow nesting depth')
  }

  // Safe Pacing inserts a deterministic durable delay node immediately before
  // each enabled social publish action. The existing delay checkpoint releases
  // the worker lease and resumes without replaying completed side effects.
  const handoffDefinition = rewriteUnsupportedSocialActions({ ...definition, nodes, edges }, context)
  const pacedDefinition = await injectSocialPacingDelays(handoffDefinition, projectId, context)
  nodes = pacedDefinition.nodes
  edges = pacedDefinition.edges
  nodeById = new Map(nodes.map(node => [node.id, node] as const))
  adjList.clear()
  remainingPredecessors.clear()
  activePredecessors.clear()
  for (const node of nodes) {
    adjList.set(node.id, [])
    remainingPredecessors.set(node.id, 0)
    activePredecessors.set(node.id, 0)
  }
  // Loop edges (`rejected` / `retry` ports) are runtime-activated: they are
  // excluded from static scheduling so the Kahn topological order and the
  // predecessor counts describe the acyclic forward skeleton only.
  const loopEdgesBySource = new Map<string, WorkflowDefinition['edges']>()
  for (const edge of edges) {
    if (isLoopSourceHandle(edge.sourceHandle) && nodeById.has(edge.source) && nodeById.has(edge.target)) {
      const list = loopEdgesBySource.get(edge.source)
      if (list) list.push(edge)
      else loopEdgesBySource.set(edge.source, [edge])
      continue
    }
    adjList.get(edge.source)?.push(edge)
    remainingPredecessors.set(edge.target, (remainingPredecessors.get(edge.target) || 0) + 1)
  }

  const { data: persistedNodes, error: persistedNodesError } = await supabaseAdmin
    .from(TABLES.node_executions)
    .select('id, node_id, status, output, error, created_at')
    .eq('execution_id', executionId)
    .in('status', ['success', 'skipped'])
    .order('created_at', { ascending: true })
  if (persistedNodesError) throw persistedNodesError

  const persistedByNode = new Map<string, { status: string; output: Record<string, unknown> }>()
  for (const row of persistedNodes || []) {
    if (typeof row.node_id !== 'string') continue
    const replayedOutput = decodeSensitiveField('node_executions', 'output', row.output)
    persistedByNode.set(row.node_id, {
      status: String(row.status),
      output: (replayedOutput && typeof replayedOutput === 'object') ? replayedOutput as Record<string, unknown> : {},
    })
  }
  for (const [nodeId, state] of persistedByNode) {
    completedOrSkipped.add(nodeId)
    if (state.status === 'success') {
      // A pinned output is the author's stand-in sample: partial-run replays
      // ("run from this step") and resumed runs feed it downstream instead of
      // the carried checkpoint, so later steps are exercised against the
      // pinned JSON without re-executing upstream AI/API nodes.
      const pinnedOutput = getPinned(nodeById.get(nodeId) ?? null)
      context = mergeWorkflowNodeOutput(context, nodeId, (pinnedOutput as Record<string, unknown> | null) ?? state.output)
    }
  }

  const topological: string[] = []
  const topoIn = new Map<string, number>(remainingPredecessors)
  const topoQueue = [...nodes.filter(n => (topoIn.get(n.id) || 0) === 0).map(n => n.id)]
  let topoHead = 0
  while (topoHead < topoQueue.length) {
    const current = topoQueue[topoHead++]
    topological.push(current)
    for (const edge of adjList.get(current) || []) {
      const next = (topoIn.get(edge.target) || 0) - 1
      topoIn.set(edge.target, next)
      if (next === 0) topoQueue.push(edge.target)
    }
  }

  // Replay predecessor resolution for every durable node so condition,
  // router AND human-approval branch choices from the previous worker are
  // authoritative without re-running side-effecting nodes.
  for (const nodeId of topological) {
    const state = persistedByNode.get(nodeId)
    if (!state) continue
    const node = nodeById.get(nodeId)
    const selectedBranch = state.status === 'success'
      ? (node?.type === 'condition' || node?.type === 'router')
        ? String(state.output.branch || state.output.route || '')
        : node?.type === 'human_approval'
          ? approvalBranchFromOutput(state.output)
          : null
      : null
    for (const edge of adjList.get(nodeId) || []) {
      const edgeIsActive = state.status === 'success' && (selectedBranch === null || edge.sourceHandle === selectedBranch)
      activePredecessors.set(edge.target, (activePredecessors.get(edge.target) || 0) + (edgeIsActive ? 1 : 0))
      remainingPredecessors.set(edge.target, Math.max(0, (remainingPredecessors.get(edge.target) || 0) - 1))
    }
  }

  const queue: string[] = []
  for (const node of nodes) {
    if (completedOrSkipped.has(node.id)) continue
    if ((remainingPredecessors.get(node.id) || 0) === 0) queue.push(node.id)
  }

  let hasError = false

  /**
   * Re-open a resolved node and its downstream closure so a revision loop
   * re-runs it: the loop target (and everything after it that already ran)
   * is cleared from the resolved set and its predecessor counts are rebuilt
   * from the post-clear state, so the walker re-executes the forward path
   * with the new revision data.
   */
  const reopenClosure = (loopTargetId: string): void => {
    const plan = computeLoopReopen(loopTargetId, nodes, edges, completedOrSkipped)
    if (!plan) return
    for (const nodeId of plan.reopen) {
      completedOrSkipped.delete(nodeId)
      queued.delete(nodeId)
    }
    for (const [nodeId, remaining] of Object.entries(plan.remainingPredecessors)) {
      remainingPredecessors.set(nodeId, remaining)
      activePredecessors.set(nodeId, plan.activePredecessors[nodeId] ?? 0)
      if (remaining === 0 && (plan.activePredecessors[nodeId] ?? 0) > 0 && !completedOrSkipped.has(nodeId) && !queued.has(nodeId)) {
        queued.add(nodeId)
        queue.push(nodeId)
      }
    }
  }

  // Revision loops activate across a resume: a replayed approval that was
  // rejected (under its iteration cap) re-opens the loop target so the run
  // revises the work instead of ending. The cap-exceeded case leaves the
  // settled state untouched — the run completes with the rejection recorded.
  for (const [nodeId, state] of persistedByNode) {
    if (state.status !== 'success') continue
    const sourceNode = nodeById.get(nodeId)
    if (!sourceNode) continue
    const loopEdges = loopEdgesBySource.get(nodeId) || []
    if (loopEdges.length === 0) continue
    const iteration = readLoopIteration(context, nodeId)
    const maxIterations = readLoopMaxIterations(sourceNode.data)
    for (const loopEdge of loopEdges) {
      if (!isLoopSourceHandle(loopEdge.sourceHandle)) continue
      if (!loopEdgeIsActive(loopEdge.sourceHandle, sourceNode.type, state.output)) continue
      if (!loopReopenAllowed(iteration, maxIterations)) continue
      reopenClosure(loopEdge.target)
    }
  }

  const propagateResolution = async (nodeId: string, active: boolean, rawSkipReason?: Record<string, unknown>): Promise<void> => {
    if (completedOrSkipped.has(nodeId)) {
      // A loop-driven re-execution reaches an already-resolved node: an
      // active edge re-opens it and its downstream closure so the revision
      // flows through the forward path again. Inactive edges (a branch that
      // was not selected this round) leave the settled state untouched.
      if (active) reopenClosure(nodeId)
      return
    }
    if (active) activePredecessors.set(nodeId, (activePredecessors.get(nodeId) || 0) + 1)
    const remaining = (remainingPredecessors.get(nodeId) || 0) - 1
    remainingPredecessors.set(nodeId, remaining)
    if (remaining !== 0) return
    if (activePredecessors.get(nodeId)! > 0) {
      if (!queued.has(nodeId)) { queued.add(nodeId); queue.push(nodeId) }
      return
    }
    const skippedExecId = `ne-${crypto.randomUUID()}`
    const skippedNodeType = nodeById.get(nodeId)?.type || 'unknown'
    // p_skip_reason persists into node_executions.error, so it is sealed at rest
    // like every other sensitive column (plaintext passes through without a key).
    const skipReason = encodeSensitiveField('node_executions', 'error', rawSkipReason || { code: 'UPSTREAM_NODE_SKIPPED', message: 'An upstream branch was not selected.' })
    if (workerLeaseId) {
      // A skip is a durable checkpoint too. Fence it in the database so a
      // worker that lost its lease cannot write a stale skip and complete the DAG.
      const { data: skippedCheckpoint, error: skippedCheckpointError } = await supabaseAdmin.rpc('checkpoint_node_skipped', {
        p_execution_id: executionId,
        p_node_execution_id: skippedExecId,
        p_node_id: nodeId,
        p_node_type: skippedNodeType,
        p_worker_id: workerLeaseId,
        p_skip_reason: skipReason,
      })
      if (skippedCheckpointError) throw skippedCheckpointError
      if (skippedCheckpoint !== true) throw new Error('Execution lease lost while persisting skipped-node checkpoint')
    } else {
      const { error: skippedInsertError } = await supabaseAdmin.from(TABLES.node_executions).insert({
        id: skippedExecId, execution_id: executionId, node_id: nodeId,
        node_type: skippedNodeType,
        status: 'skipped',
        input: encodeSensitiveField('node_executions', 'input', {}),
        output: encodeSensitiveField('node_executions', 'output', {}),
        error: skipReason,
        started_at: new Date().toISOString(), finished_at: new Date().toISOString(), duration_ms: 0,
        retry_count: 0, max_retries: 0,
      })
      if (skippedInsertError) throw skippedInsertError
    }
    completedOrSkipped.add(nodeId)
    for (const edge of adjList.get(nodeId) || []) {
      await propagateResolution(edge.target, false, { code: 'UPSTREAM_NODE_SKIPPED', sourceNodeId: nodeId, message: `Node ${nodeId} was skipped, so this downstream node was not eligible to run.` })
    }
  }

  let queueHead = 0
  while (queueHead < queue.length && !hasError) {
    // Stop between nodes as soon as cancellation or lease-loss is signalled.
    // Checking only the status column is insufficient when a heartbeat RPC
    // fails but the database still temporarily reports this worker as owner.
    if (executionAbortController.signal.aborted) {
      clearExecutionCredentialCache(executionId)
      return
    }
    const executionStatus = await getExecutionStatus(executionId)
    if (executionStatus === 'cancelled') {
      clearExecutionCredentialCache(executionId)
      return
    }
    if (['completed', 'failed'].includes(String(executionStatus))) {
      clearExecutionCredentialCache(executionId)
      return
    }

    if (Date.now() - start > effectiveTimeoutMs) {
      hasError = true
      const { data: timedOut, error: timeoutPersistError } = await updateExecution({
        status: 'timeout',
        error: { message: 'Workflow execution timeout', code: 'WORKFLOW_TIMEOUT', retryable: true },
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - start,
      }).eq('status', 'running').select('id').maybeSingle()
      if (timeoutPersistError) throw timeoutPersistError
      // Cancellation may commit after the loop's status check but before this
      // terminal write. Only a still-running execution may become timed out.
      if (!timedOut?.id) {
        const latestStatus = await getExecutionStatus(executionId)
        if (latestStatus === 'cancelled') { clearExecutionCredentialCache(executionId); return }
        if (latestStatus !== 'timeout') throw new Error('Execution timeout state changed unexpectedly')
      }
      // Event subscriptions (native webhooks): fire-and-forget emission —
      // delivery failure never affects the execution, and the reconciliation
      // sweep backstops anything missed here.
      void emitExecutionTerminalEvent({ executionId, orgId: executionOrgId, projectId, status: 'timeout' })
      break
    }
    // Execute a contiguous ready prefix of independent nodes as one bounded
    // wave: the deterministic pure transforms through their dedicated commit
    // discipline, and provider branch steps (HTTP, messaging, spreadsheets,
    // connector actions, sandboxed code) through the honest per-member branch
    // commit. The wave still stops at the first queued node that cannot join
    // — pauses, waits, approvals, child workflows, AI budget steps, context
    // mutators, "run once per item" steps and loop-edge sources keep the
    // original sequential path so their FIFO semantics are preserved.
    const parallelLimit = workerLeaseId
      ? pureNodeConcurrency(process.env.LAYLAFLOW_PURE_NODE_CONCURRENCY)
      : 1
    if (parallelLimit > 1) {
      const wave: Array<{ nodeId: string; node: WorkflowDefinition['nodes'][number]; nodeExecutionId: string; resolvedData: Record<string, unknown>; startedAt: number }> = []
      let waveCursor = queueHead
      while (waveCursor < queue.length && wave.length < parallelLimit) {
        const candidateId = queue[waveCursor]
        if (completedOrSkipped.has(candidateId)) { waveCursor += 1; continue }
        const candidate = nodeById.get(candidateId)
        if (!candidate) break
        // Pure members keep the original gate (deterministic and replay-safe
        // with the stop error route). Branch members join through the branch
        // commit, which honors every per-step error route. A pure step with
        // "continue on error" also takes the branch commit so its failure is
        // routed instead of aborting the wave.
        const candidatePure = isParallelPureNode(candidate.type, candidate.data) && readStepOnError(candidate.data) === 'stop'
        const candidateBranch = isParallelBranchNode(candidate.type)
        if (
          (!candidatePure && !candidateBranch)
          || readForEachSetting(candidate.data, candidate.type)
          || hasBreakpoint(candidate)
          || (loopEdgesBySource.get(candidateId)?.length ?? 0) > 0
        ) break
        wave.push({
          nodeId: candidateId,
          node: candidate,
          nodeExecutionId: `ne-${crypto.randomUUID()}`,
          resolvedData: applyApprovedSocialCaption(candidate, resolveWorkflowTemplates(candidate.data, context), nodes, edges, context),
          startedAt: Date.now(),
        })
        waveCursor += 1
      }

      if (wave.length >= 2) {
        // Canonical node-id ordering is the fan-in precedence rule. If sibling
        // transforms publish the same flattened context key, the lexically
        // greatest node ID wins; each full result also remains namespaced.
        wave.sort((left, right) => left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0)
        const waveIsPure = wave.every(item => isParallelPureNode(item.node.type, item.node.data) && readStepOnError(item.node.data) === 'stop')
        if (!waveIsPure) {
          const { data: branchWaveStarted, error: branchWaveStartError } = await supabaseAdmin.rpc('begin_branch_node_executions', {
            p_execution_id: executionId,
            p_worker_id: workerLeaseId,
            p_node_ids: wave.map(item => item.nodeId),
            p_node_execution_ids: wave.map(item => item.nodeExecutionId),
            p_node_types: wave.map(item => item.node.type),
            p_node_inputs: wave.map(item => encodeSensitiveField('node_executions', 'input', item.resolvedData)),
          })
          if (branchWaveStartError) throw branchWaveStartError
          if (branchWaveStarted !== true) { clearExecutionCredentialCache(executionId); return }
          queueHead = waveCursor

          const waveContext = context
          const runWaveMember = async (item: (typeof wave)[number], signal: AbortSignal) => {
            try {
              const credentialVault = projectId
                ? await resolveNodeCredential(executionId, projectId, item.resolvedData, executionOrgId)
                : undefined
              const result = await executeNodeWithSafeRetries(
                { ...item.node, data: item.resolvedData },
                waveContext,
                credentialVault,
                effectiveTimeoutMs,
                signal,
                executionId,
                item.nodeExecutionId,
                executionOrgId,
                projectId,
                [...new Set(edges.filter(edge => edge.target === item.nodeId).map(edge => edge.source))],
              )
              return result
            } catch (error) {
              return {
                output: {},
                error: {
                  message: error instanceof Error ? sanitizeErrorMessage(error.message) : 'Parallel branch execution failed',
                  code: 'EXECUTION_ERROR',
                  retryable: true,
                },
                durationMs: Date.now() - item.startedAt,
              }
            }
          }
          // First-wins races: members that share data.raceGroup (read-only or
          // computing steps only, see execution-race.ts) run side by side and
          // the first success wins; the others are stopped and recorded as
          // skipped below. Without a raceGroup nothing here changes.
          const racePlan = planRaceGroups(wave.map(item => ({ type: item.node.type, data: item.resolvedData })))
          const racingIndexes = new Set([...racePlan.values()].flat())
          const raceLost = new Set<number>()
          const waveResults: Array<Awaited<ReturnType<typeof runWaveMember>>> = new Array(wave.length)
          await Promise.all([
            ...wave.map(async (item, index) => {
              if (racingIndexes.has(index)) return
              waveResults[index] = await runWaveMember(item, executionAbortController.signal)
            }),
            ...[...racePlan.values()].map(async indexes => {
              const outcome = await raceFirstSuccess(
                indexes.map(index => (signal: AbortSignal) => runWaveMember(wave[index], signal)),
                executionAbortController.signal,
              )
              indexes.forEach((index, position) => {
                waveResults[index] = outcome.results[position]
                if (outcome.winner !== -1 && position !== outcome.winner) raceLost.add(index)
              })
            }),
          ])

          // Abort while the wave was in flight: no member's outcome may be
          // trusted — an external side effect may have committed even when the
          // executor returned success. Preserve the ambiguity for review
          // instead of labelling any member skipped or silently continuing.
          if (executionAbortController.signal.aborted) {
            for (const item of wave) {
              const { error: abortedPersistError } = await updateNodeExecution(item.nodeExecutionId, {
                status: 'error',
                output: {},
                error: {
                  message: 'The step was interrupted inside a parallel branch after its operation began. An external side effect may have completed; review the provider before retrying.',
                  code: 'EXECUTION_OUTCOME_UNKNOWN',
                  retryable: false,
                },
                finished_at: new Date().toISOString(),
                duration_ms: Date.now() - item.startedAt,
              })
              if (abortedPersistError) throw abortedPersistError
            }
            clearExecutionCredentialCache(executionId)
            return
          }

          // Honest per-member commit in canonical node-ID order. Provider side
          // effects already fired for every member, so nothing is ever marked
          // "not committed": successes checkpoint, routed failures follow the
          // step's own error choice, and the FIRST run-fatal step is failed
          // last — after every sibling's outcome is durably recorded.
          let fatalBranch: { item: (typeof wave)[number]; error: NonNullable<(typeof waveResults)[number]['error']>; output: Record<string, unknown>; durationMs: number } | null = null
          for (let index = 0; index < wave.length; index += 1) {
            const item = wave[index]
            const result = waveResults[index]
            if (raceLost.has(index)) {
              // Another member of the race group finished first. This one is
              // stopped and recorded like a branch that was not selected.
              const raceReason = { code: 'RACE_LOST', sourceNodeId: item.nodeId, message: `Step ${item.nodeId} lost a race: another step in the same race group finished first, so its result was not used.` }
              const { error: raceLostError } = await updateNodeExecution(item.nodeExecutionId, {
                status: 'skipped',
                output: encodeSensitiveField('node_executions', 'output', {}),
                error: encodeSensitiveField('node_executions', 'error', raceReason),
                finished_at: new Date().toISOString(),
                duration_ms: Date.now() - item.startedAt,
              })
              if (raceLostError) throw raceLostError
              completedOrSkipped.add(item.nodeId)
              for (const edge of adjList.get(item.nodeId) || []) {
                await propagateResolution(edge.target, false, raceReason)
              }
              continue
            }
            if ((result.retryCount || 0) > 0) {
              const { data: retrySaved, error: retryError } = await updateNodeExecution(item.nodeExecutionId, {
                retry_count: result.retryCount,
              }).eq('status', 'running').select('id').maybeSingle()
              if (retryError) throw retryError
              if (!retrySaved) { clearExecutionCredentialCache(executionId); return }
            }

            if (fatalBranch && result.error) {
              // A sibling already doomed the run and the run is failed after
              // the wave; record this member's own failure without routing
              // (its downstream never starts).
              const { error: lateFailureError } = await updateNodeExecution(item.nodeExecutionId, {
                status: 'error',
                output: encodeSensitiveField('node_executions', 'output', result.output && typeof result.output === 'object' && !Array.isArray(result.output) ? result.output : {}),
                error: encodeSensitiveField('node_executions', 'error', { ...result.error, message: sanitizeErrorMessage(result.error.message) }),
                finished_at: new Date().toISOString(),
                duration_ms: result.durationMs,
              })
              if (lateFailureError) throw lateFailureError
              continue
            }

            if (result.error) {
              const errorRoute = resolveErrorRoute(item.node.type, item.node.data, result.error, hasConnectedErrorPort(adjList.get(item.nodeId) || [], item.nodeId))
              if (errorRoute === 'fail') {
                fatalBranch = { item, error: result.error, output: result.output && typeof result.output === 'object' && !Array.isArray(result.output) ? result.output : {}, durationMs: result.durationMs }
                continue
              }
              if (errorRoute === 'error-port') {
                // The step's failure travels down its connected error port:
                // the step is marked error (so the canvas shows the red path)
                // while the run continues from the error edge instead of
                // stopping — same as the sequential path.
                const failedOutput = failedStepOutput(result.error, result.output && typeof result.output === 'object' ? result.output : {}, readStepFallback(item.node.data))
                const { error: routedPersistError } = await updateNodeExecution(item.nodeExecutionId, {
                  status: 'error',
                  output: encodeSensitiveField('node_executions', 'output', failedOutput),
                  error: encodeSensitiveField('node_executions', 'error', { message: sanitizeErrorMessage(result.error.message), code: result.error.code || 'NODE_EXECUTION_FAILED', retryable: result.error.retryable ?? false }),
                  finished_at: new Date().toISOString(),
                  duration_ms: result.durationMs,
                })
                if (routedPersistError) throw routedPersistError
                context = mergeWorkflowNodeOutput(context, item.nodeId, failedOutput)
                completedOrSkipped.add(item.nodeId)
                for (const edge of adjList.get(item.nodeId) || []) {
                  const edgeIsActive = edge.sourceHandle === ERROR_PORT_HANDLE
                  await propagateResolution(edge.target, edgeIsActive, edgeIsActive ? undefined : {
                    code: 'ERROR_PORT_SELECTED',
                    sourceNodeId: item.nodeId,
                    message: `Step ${item.nodeId} failed and routed its error down the error port, so this downstream step was not eligible to run.`,
                  })
                }
                continue
              }
              // No error port connected: the error becomes the step's output
              // and the run continues from the normal edge.
              result.output = failedStepOutput(result.error, result.output && typeof result.output === 'object' ? result.output : {}, readStepFallback(item.node.data))
              result.error = undefined
            }

            const nextContext = mergeWorkflowNodeOutput(context, item.nodeId, result.output)
            const contextBytes = Buffer.byteLength(JSON.stringify(nextContext), 'utf8')
            if (contextBytes > 4 * 1024 * 1024) {
              // Same 4 MiB cap as the sequential path. The overflowing member
              // becomes the run-fatal step (committed last, below) unless a
              // sibling already claimed that role — then it is recorded as its
              // own failure and every remaining sibling still commits.
              if (!fatalBranch) {
                fatalBranch = { item, error: { code: 'CONTEXT_TOO_LARGE', message: 'Execution context exceeds the 4 MiB safety limit', retryable: false }, output: {}, durationMs: result.durationMs }
              } else {
                const { error: sizeLateError } = await updateNodeExecution(item.nodeExecutionId, {
                  status: 'error',
                  output: encodeSensitiveField('node_executions', 'output', {}),
                  error: encodeSensitiveField('node_executions', 'error', { code: 'CONTEXT_TOO_LARGE', message: 'Execution context exceeds the 4 MiB safety limit', retryable: false }),
                  finished_at: new Date().toISOString(),
                  duration_ms: result.durationMs,
                })
                if (sizeLateError) throw sizeLateError
              }
              continue
            }

            const { data: successCheckpoint, error: successError } = await supabaseAdmin.rpc('checkpoint_node_success', {
              p_execution_id: executionId,
              p_node_execution_id: item.nodeExecutionId,
              p_worker_id: workerLeaseId,
              p_output: encodeSensitiveField('node_executions', 'output', result.output),
              p_context: encodeSensitiveField('executions', 'context', nextContext),
              p_duration_ms: result.durationMs,
            })
            if (successError) throw successError
            if (successCheckpoint !== true) { clearExecutionCredentialCache(executionId); return }
            context = nextContext
            completedOrSkipped.add(item.nodeId)

            if ((await getExecutionStatus(executionId)) === 'cancelled') {
              clearExecutionCredentialCache(executionId)
              return
            }
            const selectedBranch = (item.node.type === 'condition' || item.node.type === 'router')
              ? String(result.output.branch || result.output.route || '')
              : null
            for (const edge of adjList.get(item.nodeId) || []) {
              const edgeIsActive = selectedBranch === null || edge.sourceHandle === selectedBranch
              await propagateResolution(edge.target, edgeIsActive, edgeIsActive ? undefined : {
                code: 'BRANCH_NOT_SELECTED',
                sourceNodeId: item.nodeId,
                selectedBranch,
                skippedHandle: edge.sourceHandle ?? null,
                message: `Branch ${String(edge.sourceHandle ?? '(default)')} was not selected by ${item.nodeId}; selected branch: ${selectedBranch || '(none)'}.`,
              })
            }
          }

          if (fatalBranch) {
            const { data: failureCheckpoint, error: failureError } = await supabaseAdmin.rpc('fail_node_and_execution', {
              p_execution_id: executionId,
              p_node_execution_id: fatalBranch.item.nodeExecutionId,
              p_worker_id: workerLeaseId,
              p_node_error: encodeSensitiveField('node_executions', 'error', { ...fatalBranch.error, message: sanitizeErrorMessage(fatalBranch.error.message) }),
              p_output: encodeSensitiveField('node_executions', 'output', fatalBranch.output),
              p_duration_ms: fatalBranch.durationMs,
              p_execution_error: encodeSensitiveField('executions', 'error', {
                message: sanitizeErrorMessage(fatalBranch.error.message),
                code: fatalBranch.error.code || 'NODE_EXECUTION_FAILED',
                retryable: fatalBranch.error.retryable ?? false,
              }),
            })
            if (failureError) throw failureError
            if (failureCheckpoint !== true) { clearExecutionCredentialCache(executionId); return }
            hasError = true
            // Event subscriptions: the run ended in a branch-node failure.
            void emitExecutionTerminalEvent({ executionId, orgId: executionOrgId, projectId, status: 'failed' })
          }
          continue
        }
        const { data: waveStarted, error: waveStartError } = await supabaseAdmin.rpc('begin_parallel_node_executions', {
          p_execution_id: executionId,
          p_worker_id: workerLeaseId,
          p_node_ids: wave.map(item => item.nodeId),
          p_node_execution_ids: wave.map(item => item.nodeExecutionId),
          p_node_types: wave.map(item => item.node.type),
          p_node_inputs: wave.map(item => encodeSensitiveField('node_executions', 'input', item.resolvedData)),
        })
        if (waveStartError) throw waveStartError
        if (waveStarted !== true) { clearExecutionCredentialCache(executionId); return }
        queueHead = waveCursor

        const waveContext = context
        const waveResults = await Promise.all(wave.map(async item => {
          try {
            const result = await executeNodeWithSafeRetries(
              { ...item.node, data: item.resolvedData },
              waveContext,
              undefined,
              effectiveTimeoutMs,
              executionAbortController.signal,
              executionId,
              item.nodeExecutionId,
              executionOrgId,
              projectId,
              [...new Set(edges.filter(edge => edge.target === item.nodeId).map(edge => edge.source))],
            )
            return result
          } catch (error) {
            return {
              output: {},
              error: {
                message: error instanceof Error ? sanitizeErrorMessage(error.message) : 'Parallel pure-node execution failed',
                code: 'EXECUTION_ERROR',
                retryable: true,
              },
              durationMs: Date.now() - item.startedAt,
            }
          }
        }))

        const markUncommittedWaveNodes = async (fromIndex: number, code: string, message: string): Promise<boolean> => {
          for (let index = fromIndex; index < wave.length; index += 1) {
            const item = wave[index]
            const { data: saved, error: saveError } = await updateNodeExecution(item.nodeExecutionId, {
              status: 'error',
              output: encodeSensitiveField('node_executions', 'output', {}),
              error: encodeSensitiveField('node_executions', 'error', { code, message, retryable: true, outcome: 'not_committed' }),
              finished_at: new Date().toISOString(),
              duration_ms: Date.now() - item.startedAt,
            }).eq('status', 'running').select('id').maybeSingle()
            if (saveError) throw saveError
            if (!saved && workerLeaseId) return false
          }
          return true
        }

        if (executionAbortController.signal.aborted) {
          const marked = await markUncommittedWaveNodes(0, 'PARALLEL_WAVE_ABORTED', 'Pure node wave was aborted before checkpoint commit; no external provider writes were started.')
          if (!marked) { clearExecutionCredentialCache(executionId); return }
          clearExecutionCredentialCache(executionId)
          return
        }

        const firstFailureIndex = waveResults.findIndex(result => Boolean(result.error))
        for (let index = 0; index < wave.length; index += 1) {
          const item = wave[index]
          const result = waveResults[index]
          if (index > firstFailureIndex && firstFailureIndex >= 0) {
            const marked = await markUncommittedWaveNodes(index, 'PARALLEL_WAVE_NOT_COMMITTED', 'A sibling pure node failed; this result was not committed and is safe to recompute.')
            if (!marked) { clearExecutionCredentialCache(executionId); return }
            break
          }

          if ((result.retryCount || 0) > 0) {
            const { data: retrySaved, error: retryError } = await updateNodeExecution(item.nodeExecutionId, {
              retry_count: result.retryCount,
            }).eq('status', 'running').select('id').maybeSingle()
            if (retryError) throw retryError
            if (!retrySaved) { clearExecutionCredentialCache(executionId); return }
          }

          if (result.error) {
            const marked = await markUncommittedWaveNodes(index + 1, 'PARALLEL_WAVE_NOT_COMMITTED', 'A sibling pure node failed; this result was not committed and is safe to recompute.')
            if (!marked) { clearExecutionCredentialCache(executionId); return }
            hasError = true
            const { data: failureCheckpoint, error: failureError } = await supabaseAdmin.rpc('fail_node_and_execution', {
              p_execution_id: executionId,
              p_node_execution_id: item.nodeExecutionId,
              p_worker_id: workerLeaseId,
              p_node_error: encodeSensitiveField('node_executions', 'error', { ...result.error, message: sanitizeErrorMessage(result.error.message) }),
              p_output: encodeSensitiveField('node_executions', 'output', result.output || {}),
              p_duration_ms: result.durationMs,
              p_execution_error: encodeSensitiveField('executions', 'error', {
                message: sanitizeErrorMessage(result.error.message),
                code: result.error.code || 'NODE_EXECUTION_FAILED',
                retryable: result.error.retryable ?? false,
              }),
            })
            if (failureError) throw failureError
            if (failureCheckpoint !== true) { clearExecutionCredentialCache(executionId); return }
            clearExecutionCredentialCache(executionId)
            break
          }

          const nextContext = mergeWorkflowNodeOutput(context, item.nodeId, result.output)
          const contextBytes = Buffer.byteLength(JSON.stringify(nextContext), 'utf8')
          if (contextBytes > 4 * 1024 * 1024) {
            const marked = await markUncommittedWaveNodes(index + 1, 'PARALLEL_WAVE_NOT_COMMITTED', 'A sibling pure node exceeded the context limit; this result was not committed and is safe to recompute.')
            if (!marked) { clearExecutionCredentialCache(executionId); return }
            hasError = true
            const { data: sizeFailure, error: sizeError } = await supabaseAdmin.rpc('fail_node_and_execution', {
              p_execution_id: executionId,
              p_node_execution_id: item.nodeExecutionId,
              p_worker_id: workerLeaseId,
              p_node_error: encodeSensitiveField('node_executions', 'error', { code: 'CONTEXT_TOO_LARGE', message: 'Execution context exceeds the 4 MiB safety limit', retryable: false }),
              p_output: encodeSensitiveField('node_executions', 'output', {}),
              p_duration_ms: result.durationMs,
              p_execution_error: encodeSensitiveField('executions', 'error', { code: 'CONTEXT_TOO_LARGE', message: 'Execution context exceeds the 4 MiB safety limit', retryable: false }),
            })
            if (sizeError) throw sizeError
            if (sizeFailure !== true) { clearExecutionCredentialCache(executionId); return }
            clearExecutionCredentialCache(executionId)
            break
          }

          const { data: successCheckpoint, error: successError } = await supabaseAdmin.rpc('checkpoint_node_success', {
            p_execution_id: executionId,
            p_node_execution_id: item.nodeExecutionId,
            p_worker_id: workerLeaseId,
            p_output: encodeSensitiveField('node_executions', 'output', result.output),
            p_context: encodeSensitiveField('executions', 'context', nextContext),
            p_duration_ms: result.durationMs,
          })
          if (successError) throw successError
          if (successCheckpoint !== true) { clearExecutionCredentialCache(executionId); return }
          context = nextContext
          completedOrSkipped.add(item.nodeId)

          if (await getExecutionStatus(executionId) === 'cancelled') {
            clearExecutionCredentialCache(executionId)
            return
          }
          const selectedBranch = item.node.type === 'condition'
            ? String(result.output.branch || result.output.route || '')
            : null
          for (const edge of adjList.get(item.nodeId) || []) {
            const edgeIsActive = selectedBranch === null || edge.sourceHandle === selectedBranch
            await propagateResolution(edge.target, edgeIsActive, edgeIsActive ? undefined : {
              code: 'BRANCH_NOT_SELECTED',
              sourceNodeId: item.nodeId,
              selectedBranch,
              skippedHandle: edge.sourceHandle ?? null,
              message: `Branch ${String(edge.sourceHandle ?? '(default)')} was not selected by ${item.nodeId}; selected branch: ${selectedBranch || '(none)'}.`,
            })
          }
        }
        continue
      }
    }

    const nodeId = queue[queueHead++]
    if (completedOrSkipped.has(nodeId)) continue
    if (!(await hasWorkerLease())) {
      clearExecutionCredentialCache(executionId)
      return
    }
    const node = nodeById.get(nodeId)
    if (!node) continue
    // A step set to run once per item is resolved per item (so {{ item.x }} works), not once here.
    const forEachSetting = readForEachSetting(node.data, node.type)
    const forEachBlocked = Boolean(forEachSetting) && !FOR_EACH_ALLOWED_TYPES.has(node.type)
    const resolvedData = forEachSetting ? node.data : resolveWorkflowTemplates(node.data, context)
    const resolvedNode = { ...node, data: applyApprovedSocialCaption(node, resolvedData, nodes, edges, context) }

    const nodeExecId = `ne-${crypto.randomUUID()}`
    const nodeStart = Date.now()

    // Breakpoints pause debug runs only. Before this step starts — so nothing
    // has acted yet — the run parks transactionally (status 'waiting',
    // wait_kind 'breakpoint', lease released, the paused node row recorded)
    // and the step is released from the run's snapshot, so "continue" runs it
    // exactly once. Production runs carry no debug marker and never pause.
    if (shouldPauseAtBreakpoint(node, triggerData)) {
      const { data: breakpointCurrentNode, error: breakpointCurrentNodeError } = await updateExecution({ current_node_id: nodeId }).select('id').maybeSingle()
      if (breakpointCurrentNodeError) throw breakpointCurrentNodeError
      if (workerLeaseId && !breakpointCurrentNode) { clearExecutionCredentialCache(executionId); return }
      const { data: breakpointPauseResult, error: breakpointPauseError } = await supabaseAdmin.rpc('pause_execution_for_breakpoint', {
        p_execution_id: executionId,
        p_node_execution_id: nodeExecId,
        p_node_id: nodeId,
        p_node_type: node.type,
        p_node_input: encodeSensitiveField('node_executions', 'input', resolvedNode.data),
        p_org_id: executionOrgId,
        p_worker_id: workerLeaseId || null,
      })
      if (breakpointPauseError) throw breakpointPauseError
      if (!breakpointPauseResult || typeof breakpointPauseResult !== 'object' || !('wait' in breakpointPauseResult)) {
        const breakpointReason = breakpointPauseResult && typeof breakpointPauseResult === 'object' && 'error' in breakpointPauseResult
          ? String(breakpointPauseResult.error)
          : 'unknown_error'
        throw new Error(`Could not pause the debug run at its breakpoint: ${breakpointReason}`)
      }
      clearExecutionCredentialCache(executionId)
      return
    }

    if (node.type === 'human_approval' || node.type === 'manual_handoff') {
      const isManualHandoff = node.type === 'manual_handoff'
      const { data: currentNode, error: currentNodeError } = await updateExecution({ current_node_id: nodeId }).select('id').maybeSingle()
      if (currentNodeError) throw currentNodeError
      if (workerLeaseId && !currentNode) { clearExecutionCredentialCache(executionId); return }
      const expiresRaw = Number(resolvedNode.data.expiresInMinutes || 1440)
      const expiresMinutes = Number.isFinite(expiresRaw) ? Math.max(5, Math.min(Math.trunc(expiresRaw), 10080)) : 1440
      const approvalId = 'apr-' + crypto.randomUUID()
      const nodeExecId = 'ne-' + crypto.randomUUID()
      const downstreamActions = isManualHandoff ? [] : buildDownstreamApprovalActions(nodes, edges, nodeId, context)
      // Revision loop: when the approval node carries a rejected edge, a
      // rejection resumes the run (up to the node's revision cap) instead of
      // cancelling it. The cap travels with the approval so the resolver RPC
      // can enforce it atomically with the decision.
      const rejectedLoop = edges.some(edge => edge.source === nodeId && edge.sourceHandle === 'rejected')
        ? { maxIterations: readLoopMaxIterations(resolvedNode.data) }
        : undefined
      const manualPreview = isManualHandoff ? buildManualHandoffPreview(resolvedNode, context) : undefined
      const socialAction = manualPreview || downstreamActions.find(action => action.socialPreview)?.socialPreview
      const previewMetadata = socialAction && socialAction.caption.trim() ? {
        approval_id: approvalId,
        run_id: executionId,
        node_id: socialAction.nodeId,
        platform: socialAction.platform,
        account_handle: socialAction.accountHandle,
        editable_fields: { caption: socialAction.caption, media_url: socialAction.mediaUrl },
        constraints: { max_chars: socialAction.maxChars, aspect_ratio_valid: socialAction.aspectRatioValid },
      } : undefined
      const appUrl = (process.env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/+$/, '')
      const approvalUrl = appUrl ? appUrl + '/app?handoff=' + encodeURIComponent(approvalId) : ''
      const handoffUrl = appUrl ? appUrl + '/handoff/' + encodeURIComponent(approvalId) : approvalUrl
      const manualHandoffData = manualPreview ? {
        type: 'social',
        platform: manualPreview.platform,
        action: manualPreview.action || '',
        recipient: manualPreview.recipient || '',
        instructions: manualPreview.instructions || '',
        account_handle: manualPreview.accountHandle || '',
        caption: manualPreview.caption || '',
        media_url: manualPreview.mediaUrl || '',
        deep_link: manualPreview.deepLink || '',
        approval_url: approvalUrl,
      } : undefined
      const { data: pauseResult, error: pauseError } = await supabaseAdmin.rpc('pause_execution_for_approval', {
        p_execution_id: executionId,
        p_node_execution_id: nodeExecId,
        p_node_id: nodeId,
        p_node_input: encodeSensitiveField('node_executions', 'input', resolvedNode.data),
        p_approval_id: approvalId,
        p_org_id: executionOrgId,
        p_requested_by: isManualHandoff ? null : executionCreatedById,
        p_message: isManualHandoff
          ? ('Manual hand-off: ' + String(manualPreview?.action || 'Complete this social action') + ' on ' + String(manualPreview?.platform || 'social') + '. Complete it in the platform, then mark it as posted to resume.')
          : String(resolvedNode.data.message || 'Approval required').slice(0, 2000),
        p_request_data: { nodeId, executionId, downstreamActions, ...(rejectedLoop ? { rejected_loop: rejectedLoop } : {}), ...(previewMetadata ? { preview_metadata: previewMetadata } : {}), ...(manualHandoffData ? { manual_handoff: manualHandoffData } : {}) },
        p_expires_at: new Date(Date.now() + expiresMinutes * 60_000).toISOString(),
        p_worker_id: workerLeaseId || null,
      })
      if (pauseError) throw pauseError
      if (!pauseResult || typeof pauseResult !== 'object' || !('approval' in pauseResult)) {
        const reason = pauseResult && typeof pauseResult === 'object' && 'error' in pauseResult
          ? String(pauseResult.error)
          : 'unknown_error'
        throw new Error('Could not pause execution for human approval: ' + reason)
      }
      clearExecutionCredentialCache(executionId)
      if (manualPreview && handoffUrl && executionCreatedById) {
        const { data: creator } = await supabaseAdmin.from(TABLES.profiles).select('email').eq('id', executionCreatedById).maybeSingle()
        const recipient = typeof creator?.email === 'string' ? creator.email : ''
        if (recipient) {
          const sent = await sendManualHandoffEmail({
            to: recipient,
            platform: manualPreview.platform,
            action: manualPreview.action || '',
            recipient: manualPreview.recipient || '',
            instructions: manualPreview.instructions || '',
            accountHandle: manualPreview.accountHandle || '',
            caption: manualPreview.caption || '',
            mediaUrl: manualPreview.mediaUrl || '',
            deepLink: manualPreview.deepLink || '',
            handoffUrl,
            expiresMinutes,
          })
          if (!sent) logger.warn({ executionId, nodeId }, 'Manual hand-off email was not delivered; the pending item remains in the approval inbox')
        }
      }
      return
    }
    if (node.type === 'delay') {
      // A delay above the in-process threshold becomes a durable wait: the
      // transactional pause RPC validates the lease and current_node_id
      // before persisting the pause, exactly like the approval pause above.
      const rawDelaySeconds = Number(resolvedNode.data.seconds)
      if (Number.isFinite(rawDelaySeconds) && rawDelaySeconds > DURABLE_DELAY_THRESHOLD_SECONDS) {
        const durableSeconds = Math.min(Math.max(Math.trunc(rawDelaySeconds), DURABLE_DELAY_THRESHOLD_SECONDS), DURABLE_DELAY_MAX_SECONDS)
        const { data: waitCurrentNode, error: waitCurrentNodeError } = await updateExecution({ current_node_id: nodeId }).select('id').maybeSingle()
        if (waitCurrentNodeError) throw waitCurrentNodeError
        if (workerLeaseId && !waitCurrentNode) { clearExecutionCredentialCache(executionId); return }
        const resumeAt = new Date(Date.now() + durableSeconds * 1000).toISOString()
        const { data: waitPauseResult, error: waitPauseError } = await supabaseAdmin.rpc('pause_execution_for_wait', {
          p_execution_id: executionId,
          p_node_execution_id: nodeExecId,
          p_node_id: nodeId,
          p_node_type: node.type,
          p_node_input: encodeSensitiveField('node_executions', 'input', resolvedNode.data),
          p_org_id: executionOrgId,
          p_worker_id: workerLeaseId || null,
          p_resume_at: resumeAt,
        })
        if (waitPauseError) throw waitPauseError
        if (!waitPauseResult || typeof waitPauseResult !== 'object' || !('wait' in waitPauseResult)) {
          const waitReason = waitPauseResult && typeof waitPauseResult === 'object' && 'error' in waitPauseResult
            ? String(waitPauseResult.error)
            : 'unknown_error'
          throw new Error(`Could not pause execution for its delay: ${waitReason}`)
        }
        clearExecutionCredentialCache(executionId)
        return
      }
    }

    if (workerLeaseId) {
      // The lease check, current-node update, and node-execution insert must be
      // atomic. This closes the TOCTOU window where a stale worker could pass a
      // lease check and start a provider side effect after another worker took over.
      const { data: nodeStarted, error: nodeStartError } = await supabaseAdmin.rpc('begin_node_execution', {
        p_execution_id: executionId,
        p_node_execution_id: nodeExecId,
        p_node_id: nodeId,
        p_node_type: node.type,
        p_node_input: encodeSensitiveField('node_executions', 'input', resolvedNode.data),
        p_worker_id: workerLeaseId,
      })
      if (nodeStartError) throw nodeStartError
      if (nodeStarted !== true) { clearExecutionCredentialCache(executionId); return }
    } else {
      // Legacy direct-engine tests have no worker lease; production workers
      // always use the fenced transactional path above.
      const { error: currentNodeError } = await updateExecution({ current_node_id: nodeId })
      if (currentNodeError) throw currentNodeError
      const { error: nodeInsertError } = await supabaseAdmin.from(TABLES.node_executions).insert({
        id: nodeExecId,
        execution_id: executionId,
        node_id: nodeId,
        node_type: node.type,
        status: 'running',
        input: encodeSensitiveField('node_executions', 'input', resolvedNode.data),
        output: encodeSensitiveField('node_executions', 'output', {}),
        started_at: new Date().toISOString(),
        retry_count: 0,
        max_retries: 3,
      })
      if (nodeInsertError) throw nodeInsertError
    }

    // Resolve credentials for this node if a credentialId is configured
    let credentialVault: Record<string, unknown> | undefined
    if (projectId) {
      credentialVault = await resolveNodeCredential(executionId, projectId, resolvedNode.data, executionOrgId)
    }

    // Workflow AI nodes must consume the same organization budget as direct AI API routes.
    // Reserve before any provider work; if the ledger is unavailable, fail closed.
    const aiReservationType = resolvedNode.type === 'ai_agent' && resolvedNode.data.knowledgeBaseId !== undefined
      ? 'rag_query'
      : resolvedNode.type
    const aiReservationTokens = estimateWorkflowAiNodeBudget(resolvedNode.type, resolvedNode.data, context)
    const aiReservationId = `${executionId}:${nodeExecId}`
    const localAiTestProvider = Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL)
      && ['openai_completion', 'rag_query', 'format_social'].includes(aiReservationType)
    const aiReservationProvider = aiReservationType === 'ai_agent'
      ? String(resolvedNode.data.provider || 'openai')
      : ['openai_completion', 'rag_query', 'format_social'].includes(aiReservationType) ? (localAiTestProvider ? 'local' : 'openai') : null
    const aiReservationModel = normalizeAiModelId(aiReservationProvider || 'openai', String(resolvedNode.data.model || defaultAiModelId(aiReservationProvider)))
    let result: { output: Record<string, unknown>; error?: { message: string; code?: string; stack?: string; retryable?: boolean }; durationMs: number; retryCount?: number }
    let aiBudgetReserved = false
    if (forEachSetting && !forEachBlocked && FOR_EACH_AI_TYPES.has(node.type)) {
      // An AI step that repeats: check the day's remaining budget for the whole list first (nothing is
      // spent if it cannot fit), then every item reserves and settles its own share.
      const incomingIds = [...new Set(edges.filter(edge => edge.target === nodeId).map(edge => edge.source))]
      const itemData = (item: unknown, index: number, total: number) => {
        const itemCtx = itemContext(context, item, index, total)
        return { itemCtx, data: resolveWorkflowTemplates(withoutForEach(node.data), itemCtx) as Record<string, unknown> }
      }
      const runAiItem = async (stepNode: { id: string; type: string; data: Record<string, unknown> }, stepContext: Record<string, unknown>): Promise<NodeExecutionResult & { retryCount?: number }> => {
        const type = stepNode.type === 'ai_agent' && stepNode.data.knowledgeBaseId !== undefined ? 'rag_query' : stepNode.type
        // A pinned decision (deterministic-replacement proposal) makes no
        // provider call: skip the model gate and the token reservation and
        // finalization entirely — the estimator already charges zero.
        const pinnedDecision = stepNode.data?.deterministicOutput
        if (pinnedDecision && typeof pinnedDecision === 'object' && !Array.isArray(pinnedDecision)) {
          return executeNodeWithSafeRetries(stepNode, stepContext, credentialVault, effectiveTimeoutMs, executionAbortController.signal, executionId, nodeExecId, executionOrgId, projectId, incomingIds)
        }
        const tokenEstimate = estimateWorkflowAiNodeTokenEstimate(stepNode.type, stepNode.data, stepContext)
        const tokens = estimateWorkflowAiNodeBudget(stepNode.type, stepNode.data, stepContext)
        const local = Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL) && ['openai_completion', 'rag_query'].includes(type)
        const provider = type === 'ai_agent' ? String(stepNode.data.provider || 'openai') : (local ? 'local' : 'openai')
        const model = normalizeAiModelId(provider, String(stepNode.data.model || defaultAiModelId(provider)))
        const reservationId = `${executionId}:${nodeExecId}:${String(stepContext.index)}`
        try {
          const gate = await gateAiModel({ orgId: executionOrgId, provider, model, estimatedInputTokens: tokenEstimate?.estimatedInputTokens ?? 327_680, maxOutputTokens: tokenEstimate?.maxOutputTokensPerCall ?? tokens, task: type === 'ai_agent' ? 'agent' : type === 'rag_query' ? 'rag' : 'workflow' })
          if (!gate.ok) return { output: {}, error: { message: gate.message, code: gate.code, retryable: false }, durationMs: 0 }
          const reservation = await reserveAiRunBudget(executionOrgId, reservationId, tokens, { operation: `workflow_node:${type}`, provider, model })
          if (!reservation.allowed) return { output: {}, error: { message: reservation.message ?? `Organization daily AI token budget exceeded (${reservation.used_tokens}/${reservation.daily_limit} tokens used or reserved).`, code: reservation.reason === 'monthly_plan' ? 'AI_PLAN_LIMIT_REACHED' : 'AI_DAILY_BUDGET_EXCEEDED', retryable: false }, durationMs: 0 }
        } catch (error) {
          return { output: {}, error: { message: error instanceof Error ? error.message : 'AI usage budget could not be reserved', code: 'AI_BUDGET_UNAVAILABLE', retryable: false }, durationMs: 0 }
        }
        const itemResult = await executeNodeWithSafeRetries(stepNode, stepContext, credentialVault, effectiveTimeoutMs, executionAbortController.signal, executionId, nodeExecId, executionOrgId, projectId, incomingIds)
        const failed = Boolean(itemResult.error) || executionAbortController.signal.aborted
        try {
          await finalizeAiRunBudget(executionOrgId, reservationId, failed ? tokens : reportedWorkflowAiUsageTokens(itemResult.output, tokens), failed ? 'failed' : 'completed', extractAiUsageDetails(itemResult.output))
        } catch (error) {
          // The provider call already returned; keep its result and leave the reservation for reconciliation.
          logger.error({ executionId, nodeId, budgetRunId: reservationId, error }, 'Workflow AI usage finalization failed for a repeated step; preserving the item outcome and reserved budget for reconciliation')
        }
        return itemResult
      }
      result = await runForEachStep(resolvedNode, forEachSetting, context, runAiItem, executionAbortController.signal, async items => {
        try {
          const need = items.reduce<number>((sum, item, index) => { const { itemCtx, data } = itemData(item, index, items.length); return sum + estimateWorkflowAiNodeBudget(node.type, data, itemCtx) }, 0)
          const budget = await peekAiBudgetRemaining(executionOrgId)
          const monthly = await getAiMonthlyUsage(executionOrgId)
          if (monthly.remaining !== null && need > monthly.remaining) return { message: `This step would need about ${need} AI tokens for ${items.length} item${items.length === 1 ? '' : 's'}. ${aiMonthlyMessage(monthly)} Nothing was run.`, code: 'AI_PLAN_LIMIT_REACHED', retryable: false }
          if (need > budget.remainingTokens) return { message: `This step would need about ${need} AI tokens for ${items.length} item${items.length === 1 ? '' : 's'}, but only ${budget.remainingTokens} are left in today's budget. Nothing was run. Use a shorter list or try again after the daily limit resets.`, code: 'AI_DAILY_BUDGET_EXCEEDED', retryable: false }
          return null
        } catch (error) {
          return { message: error instanceof Error ? error.message : 'AI usage budget could not be checked', code: 'AI_BUDGET_UNAVAILABLE', retryable: false }
        }
      })
    } else if (aiReservationTokens > 0 && !forEachBlocked) {
      try {
        // Org model policy and task budgets are checked before any token budget is reserved.
        const tokenEstimate = estimateWorkflowAiNodeTokenEstimate(resolvedNode.type, resolvedNode.data, context)
        const task = resolvedNode.type === 'ai_agent' && resolvedNode.data.knowledgeBaseId !== undefined ? 'rag' : aiReservationType === 'ai_agent' ? 'agent' : aiReservationType === 'rag_query' ? 'rag' : 'workflow'
        const gate = await gateAiModel({ orgId: executionOrgId, provider: aiReservationProvider || 'openai', model: aiReservationModel, estimatedInputTokens: tokenEstimate?.estimatedInputTokens ?? 327_680, maxOutputTokens: tokenEstimate?.maxOutputTokensPerCall ?? aiReservationTokens, task })
        if (!gate.ok) {
          result = { output: {}, error: { message: gate.message, code: gate.code, retryable: false }, durationMs: 0 }
        } else {
        const reservation = await reserveAiRunBudget(executionOrgId, aiReservationId, aiReservationTokens, { operation: `workflow_node:${aiReservationType}`, provider: aiReservationProvider || 'unknown_provider', model: aiReservationModel })
        if (!reservation.allowed) {
          result = { output: {}, error: { message: reservation.message ?? `Organization daily AI token budget exceeded (${reservation.used_tokens}/${reservation.daily_limit} tokens used or reserved).`, code: reservation.reason === 'monthly_plan' ? 'AI_PLAN_LIMIT_REACHED' : 'AI_DAILY_BUDGET_EXCEEDED', retryable: false }, durationMs: 0 }
        } else {
          aiBudgetReserved = true
          result = node.type === 'sub_workflow'
            ? await executeSubWorkflow(resolvedNode, context, executionId, projectId, executionCreatedById, executionOrgId, effectiveTimeoutMs, executionAbortController.signal, workerLeaseId)
            : await executeNodeWithSafeRetries(resolvedNode, context, credentialVault, effectiveTimeoutMs, executionAbortController.signal, executionId, nodeExecId, executionOrgId, projectId, [...new Set(edges.filter(edge => edge.target === nodeId).map(edge => edge.source))])
        }
        }
      } catch (error) {
        result = { output: {}, error: { message: error instanceof Error ? error.message : 'AI usage budget could not be reserved', code: 'AI_BUDGET_UNAVAILABLE', retryable: false }, durationMs: 0 }
      }
    } else if (forEachBlocked) {
      result = { output: {}, error: { message: `A ${node.type} step cannot run once per item yet. Remove "Run once per item" from it.`, code: 'FOR_EACH_NOT_SUPPORTED', retryable: false }, durationMs: 0 }
    } else if (forEachSetting) {
      const incomingIds = [...new Set(edges.filter(edge => edge.target === nodeId).map(edge => edge.source))]
      const runOne = (stepNode: { id: string; type: string; data: Record<string, unknown> }, stepContext: Record<string, unknown>) =>
        stepNode.type === 'sub_workflow'
          ? executeSubWorkflow(stepNode, stepContext, executionId, projectId, executionCreatedById, executionOrgId, effectiveTimeoutMs, executionAbortController.signal, workerLeaseId, Number(stepContext.index))
          : executeNodeWithSafeRetries(stepNode, stepContext, credentialVault, effectiveTimeoutMs, executionAbortController.signal, executionId, nodeExecId, executionOrgId, projectId, incomingIds)
      const list = resolveForEachList(forEachSetting, context)
      if (!list.ok) {
        result = { output: {}, error: { message: list.message, code: list.code, retryable: false }, durationMs: 0 }
      } else if (list.items.length > FOR_EACH_DURABLE_THRESHOLD) {
        // Long lists run through the checkpointed iterator: items are persisted
        // as they settle and the loop pauses for its next slice before this
        // attempt's time budget runs out, so thousands of records can go
        // through one step without repeating a side effect or blowing the
        // context cap. A paused return leaves the step's checkpoint unwritten —
        // the sweep re-queues the execution and the engine continues the loop.
        const durable = await runDurableForEachStep({
          executionId,
          nodeId,
          nodeExecutionId: nodeExecId,
          workflowId: executionWorkflowId,
          projectId,
          orgId: executionOrgId,
          node: resolvedNode,
          setting: forEachSetting,
          items: list.items,
          context,
          runOne,
          signal: executionAbortController.signal,
          deadlineAt: start + effectiveTimeoutMs,
          workerLeaseId: workerLeaseId ?? null,
          store: getDurableIteratorStore(),
        })
        if ('paused' in durable) { clearExecutionCredentialCache(executionId); return }
        result = durable
      } else {
        result = await runForEachStep(resolvedNode, forEachSetting, context, runOne, executionAbortController.signal)
      }
    } else {
      result = node.type === 'sub_workflow'
        ? await executeSubWorkflow(resolvedNode, context, executionId, projectId, executionCreatedById, executionOrgId, effectiveTimeoutMs, executionAbortController.signal, workerLeaseId)
        : await executeNodeWithSafeRetries(resolvedNode, context, credentialVault, effectiveTimeoutMs, executionAbortController.signal, executionId, nodeExecId, executionOrgId, projectId, [...new Set(edges.filter(edge => edge.target === nodeId).map(edge => edge.source))])
    }
    if ((result.retryCount || 0) > 0) {
      const retryUpdate = updateNodeExecution(nodeExecId, { retry_count: result.retryCount }).eq('status', 'running').select('id').maybeSingle()
      const { data: retrySaved, error: retrySaveError } = await retryUpdate
      if (retrySaveError) throw retrySaveError
      if (!retrySaved && workerLeaseId) { clearExecutionCredentialCache(executionId); return }
    }

    if (aiBudgetReserved) {
      const budgetStatus = result.error || executionAbortController.signal.aborted ? 'failed' : 'completed'
      const chargedTokens = budgetStatus === 'completed'
        ? reportedWorkflowAiUsageTokens(result.output, aiReservationTokens)
        : aiReservationTokens
      try {
        await finalizeAiRunBudget(executionOrgId, aiReservationId, chargedTokens, budgetStatus, extractAiUsageDetails(result.output))
      } catch (error) {
        // The provider operation has already returned. A ledger-finalization
        // outage must not discard the in-memory result before its node
        // checkpoint: doing so would make recovery repeat a billable call.
        // The reservation remains durable and can be reconciled separately.
        logger.error({
          executionId,
          nodeId,
          nodeExecutionId: nodeExecId,
          budgetRunId: aiReservationId,
          budgetStatus,
          error,
        }, 'Workflow AI usage finalization failed; preserving node outcome and reserved budget for reconciliation')
      }
    }

    // Abort can arrive while a provider call is in flight. Even if the provider
    // returns success after the abort signal, do not checkpoint it or run later
    // nodes: the external side effect may have committed while the worker's
    // lease/cancellation state became uncertain. Preserve that ambiguity for
    // explicit review instead of labelling it skipped or silently continuing.
    if (executionAbortController.signal.aborted) {
      const { error: abortedNodePersistError } = await updateNodeExecution(nodeExecId, {
        status: 'error',
        output: {},
        error: {
          message: 'The node was interrupted after its operation began. An external side effect may have completed; review the provider before retrying.',
          code: 'EXECUTION_OUTCOME_UNKNOWN',
          retryable: false,
        },
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - nodeStart,
      })
      if (abortedNodePersistError) throw abortedNodePersistError
      clearExecutionCredentialCache(executionId)
      return
    }

    const errorRoute = result.error
      ? resolveErrorRoute(node.type, node.data, result.error, hasConnectedErrorPort(adjList.get(nodeId) || [], nodeId))
      : 'fail'
    if (result.error && errorRoute !== 'fail') {
      const failedOutput = failedStepOutput(result.error, result.output && typeof result.output === 'object' ? result.output : {}, readStepFallback(node.data))
      if (errorRoute === 'error-port') {
        // The step's failure travels down its connected error port: the step
        // is marked error (so the canvas shows the red path) while the run
        // continues from the error edge instead of stopping.
        const { error: routedPersistError } = await updateNodeExecution(nodeExecId, {
          status: 'error',
          output: failedOutput,
          error: { message: sanitizeErrorMessage(result.error.message), code: result.error.code || 'NODE_EXECUTION_FAILED', retryable: result.error.retryable ?? false },
          finished_at: new Date().toISOString(),
          duration_ms: result.durationMs ?? Date.now() - nodeStart,
        })
        if (routedPersistError) throw routedPersistError
        context = mergeWorkflowNodeOutput(context, nodeId, failedOutput)
        completedOrSkipped.add(nodeId)
        for (const edge of adjList.get(nodeId) || []) {
          const edgeIsActive = edge.sourceHandle === ERROR_PORT_HANDLE
          await propagateResolution(edge.target, edgeIsActive, edgeIsActive ? undefined : {
            code: 'ERROR_PORT_SELECTED',
            sourceNodeId: nodeId,
            message: `Step ${nodeId} failed and routed its error down the error port, so this downstream step was not eligible to run.`,
          })
        }
        clearExecutionCredentialCache(executionId)
        continue
      }
      // No error port connected: keep the established behavior — the error
      // becomes the step's output and the run continues from the normal edge.
      result = { ...result, output: failedOutput, error: undefined }
    }

    if (result.error) {
      const latestStatus = await getExecutionStatus(executionId)
      if (latestStatus === 'cancelled' || executionAbortController.signal.aborted) {
        const { error: cancellationNodeError } = await updateNodeExecution(nodeExecId, {
          status: 'skipped',
          output: {},
          error: { message: 'Execution cancelled', code: 'EXECUTION_CANCELLED', retryable: false },
          finished_at: new Date().toISOString(),
          duration_ms: Date.now() - nodeStart,
        })
        if (cancellationNodeError) throw cancellationNodeError
        clearExecutionCredentialCache(executionId)
        return
      }
      hasError = true
      const { data: failureCheckpoint, error: failureCheckpointError } = await supabaseAdmin.rpc('fail_node_and_execution', {
        p_execution_id: executionId, p_node_execution_id: nodeExecId, p_worker_id: workerLeaseId || null,
        p_node_error: encodeSensitiveField('node_executions', 'error', { ...result.error, message: sanitizeErrorMessage(result.error.message) }),
        // Structured failures carry their diagnostics in result.output (e.g.
        // a failed sub-workflow persists the child execution reference, the
        // child's terminal status and its error details). Persist them — the
        // historical hardcoded {} erased exactly what executeSubWorkflow
        // deliberately built for the run log and the API consumer.
        p_output: encodeSensitiveField('node_executions', 'output', result.output && typeof result.output === 'object' && !Array.isArray(result.output) ? result.output : {}),
        p_duration_ms: result.durationMs,
        p_execution_error: encodeSensitiveField('executions', 'error', { message: sanitizeErrorMessage(result.error.message), code: result.error.code || 'NODE_EXECUTION_FAILED', retryable: result.error.retryable ?? false }),
      })
      if (failureCheckpointError) throw failureCheckpointError
      if (failureCheckpoint !== true && workerLeaseId) throw new Error('Execution lease lost while persisting node failure')
      // Event subscriptions: the run ended in a node failure.
      void emitExecutionTerminalEvent({ executionId, orgId: executionOrgId, projectId, status: 'failed' })
      clearExecutionCredentialCache(executionId)
      return
    }

    const nextContext = mergeWorkflowNodeOutput(context, nodeId, result.output)
    const MAX_CONTEXT_BYTES = 4 * 1024 * 1024
    let contextBytes = 0
    try {
      contextBytes = Buffer.byteLength(JSON.stringify(nextContext), 'utf8')
    } catch {
      hasError = true
      const { error: serializationError } = await updateNodeExecution(nodeExecId, {
        status: 'error',
        output: {},
        error: { message: 'Node output could not be serialized safely', code: 'CONTEXT_SERIALIZATION_ERROR', retryable: false },
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - nodeStart,
      })
      if (serializationError) throw serializationError
      throw new Error('Node output could not be serialized safely')
    }
    if (contextBytes > MAX_CONTEXT_BYTES) {
      hasError = true
      const { error: sizeError } = await updateNodeExecution(nodeExecId, {
        status: 'error',
        output: {},
        error: { message: 'Execution context exceeds the 4 MiB safety limit', code: 'CONTEXT_TOO_LARGE', retryable: false },
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - nodeStart,
      })
      if (sizeError) throw sizeError
      const { error: executionSizeError } = await updateExecution({
        status: 'failed',
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - start,
        current_node_id: nodeId,
        error: { message: 'Execution context exceeds the 4 MiB safety limit', code: 'CONTEXT_TOO_LARGE', retryable: false },
      })
      if (executionSizeError) throw executionSizeError
      return
    }
    context = nextContext

    const { data: successCheckpoint, error: successCheckpointError } = await supabaseAdmin.rpc('checkpoint_node_success', {
      p_execution_id: executionId, p_node_execution_id: nodeExecId, p_worker_id: workerLeaseId || null,
      p_output: encodeSensitiveField('node_executions', 'output', result.output),
      p_context: encodeSensitiveField('executions', 'context', context),
      p_duration_ms: result.durationMs,
    })
    if (successCheckpointError) throw successCheckpointError
    if (successCheckpoint !== true && workerLeaseId) { clearExecutionCredentialCache(executionId); return }

    if ((await getExecutionStatus(executionId)) === 'cancelled') {
      clearExecutionCredentialCache(executionId)
      return
    }

    completedOrSkipped.add(nodeId)
    const selectedBranch = (node.type === 'condition' || node.type === 'router') ? String(result.output.branch || result.output.route || '') : null
    for (const edge of adjList.get(nodeId) || []) {
      const edgeIsActive = selectedBranch === null || edge.sourceHandle === selectedBranch
      await propagateResolution(edge.target, edgeIsActive, edgeIsActive ? undefined : {
        code: 'BRANCH_NOT_SELECTED',
        sourceNodeId: nodeId,
        selectedBranch,
        skippedHandle: edge.sourceHandle ?? null,
        message: `Branch ${String(edge.sourceHandle ?? '(default)')} was not selected by ${nodeId}; selected branch: ${selectedBranch || '(none)'}.`,
      })
    }
    // Retry loops: a step that asked for another pass re-opens its loop
    // target under the per-node iteration cap. Approval rejections resolve
    // across a resume, so their loop edges activate during replay instead.
    const nodeLoopEdges = loopEdgesBySource.get(nodeId) || []
    if (nodeLoopEdges.length > 0 && result.output && typeof result.output === 'object') {
      const iteration = readLoopIteration(context, nodeId)
      const maxIterations = readLoopMaxIterations(node.data)
      for (const loopEdge of nodeLoopEdges) {
        if (!isLoopSourceHandle(loopEdge.sourceHandle)) continue
        if (!loopEdgeIsActive(loopEdge.sourceHandle, node.type, result.output)) continue
        if (!loopReopenAllowed(iteration + 1, maxIterations)) continue
        context = withLoopIteration(context, nodeId, iteration + 1)
        reopenClosure(loopEdge.target)
      }
    }
  }

  if (!hasError) {
    if ((await getExecutionStatus(executionId)) === 'cancelled') {
      clearExecutionCredentialCache(executionId)
      return
    }
    const processedNodes = completedOrSkipped.size
    if (processedNodes !== nodes.length) {
      const { data: failed, error: incompletePersistError } = await updateExecution({
        status: 'failed',
        error: { message: 'Workflow graph could not be fully resolved', code: 'DAG_EXECUTION_INCOMPLETE' },
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - start,
      }).eq('status', 'running').select('id').maybeSingle()
      if (incompletePersistError) throw incompletePersistError
      if (!failed?.id) {
        const latestStatus = await getExecutionStatus(executionId)
        if (latestStatus === 'cancelled') { clearExecutionCredentialCache(executionId); return }
        if (latestStatus !== 'failed') throw new Error('Execution failure state changed unexpectedly')
      } else {
        void emitExecutionTerminalEvent({ executionId, orgId: executionOrgId, projectId, status: 'failed' })
      }
    } else {
      const { data: completed, error: completionPersistError } = await updateExecution({
        status: 'completed',
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - start,
        current_node_id: null,
      }).eq('status', 'running').select('id').maybeSingle()
      if (completionPersistError) throw completionPersistError
      // Do not let a worker overwrite a concurrent cancellation (or another
      // terminal transition) after its final pre-completion status check.
      if (!completed?.id) {
        const finalStatus = await getExecutionStatus(executionId)
        if (finalStatus === 'cancelled') {
          clearExecutionCredentialCache(executionId)
          return
        }
        if (finalStatus !== 'completed') {
          throw new Error('Execution completion state changed unexpectedly')
        }
      }
      // Event subscriptions: the run completed successfully.
      void emitExecutionTerminalEvent({ executionId, orgId: executionOrgId, projectId, status: 'completed' })
    }
  }

  } finally {
    clearExecutionCredentialCache(executionId)
    executionAbortControllers.delete(executionId)
  }
}

export type { ExecutionStatus }
