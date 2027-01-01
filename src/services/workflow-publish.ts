/**
 * The workflow publish service: the shared back end of every path that
 * promotes a draft to what production serves.
 *
 * The draft / publish model (migration 0226) separates the canvas's working
 * definition (`workflows.definition`) from the snapshot production serves
 * (`workflows.published_definition`). Promotion — "publish" — is the single
 * moment external writes go live, so every caller funnels through here:
 *
 *   - `enforcePublishGate` — the deterministic review (buildDraftReview) plus
 *     the pure gate decision (`evaluatePublishGate`): explicit confirmation
 *     for unguarded external writes, a fresh authenticator code for
 *     money-movement definitions, managed-connection policy checks. Fails
 *     closed on every lookup error.
 *   - `definitionForPublishGate` — the definition the gate judges: the new
 *     (breakpoint-stripped) draft when a revision ships, the stored published
 *     snapshot for a metadata-only re-activation.
 *   - `publishWorkflowRow` — the atomic promotion itself: the
 *     `publish_workflow` RPC copies the draft into the published columns and
 *     flips `is_active`, then the `workflow.published` platform event and the
 *     plan-pause flag clear follow.
 *
 * Both API entry points — the workflow update route's activation branch and
 * POST /workflows/:id/publish — call these, so what the user saw before
 * publishing and what the server enforces can never disagree.
 */

import { NextRequest, NextResponse } from 'next/server'
import { serverError, serviceUnavailable, type AuthContext } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger, { requestLogger } from '@/lib/logger'
import { syncScheduleTriggerForWorkflow } from '@/services/schedule-trigger-sync'
import { syncEventTriggerForWorkflow } from '@/services/event-trigger-sync'
import { emitWorkflowPublished } from '@/services/event-emitter'
import { buildDraftReview } from '@/services/ai/draft-review'
import { evaluatePublishGate, type PublishGateDenial } from '@/services/workflow-publish-gate'
import { loadManagedConnectionMap, type ManagedConnectionMap } from '@/services/managed-connections'
import { stripBreakpoints } from '@/services/execution-breakpoints'
import { clearPlanPauseFlag } from '@/lib/plan-limits'
import { verifiedFactorIds, verifyTotp } from '@/lib/mfa'
import { writeAuditLog } from '@/services/audit-log'
import type { WorkflowDefinition } from '@/lib/types'

/**
 * Render a publish-gate denial as the API error the client sees: the code
 * tells a programmatic client which proof is missing, the message explains
 * it, and the write lists let the UI show exactly what needs confirming or
 * what the step-up protects.
 */
export function publishGateDenialResponse(denial: PublishGateDenial): NextResponse {
  return NextResponse.json(
    {
      success: false,
      error: denial.message,
      code: denial.code,
      ...(denial.unapprovedWrites.length ? { unapprovedWrites: denial.unapprovedWrites } : {}),
      ...(denial.mfaStepUpWrites.length ? { mfaStepUpWrites: denial.mfaStepUpWrites } : {}),
      ...(denial.managedConnectionViolations.length ? { managedConnectionViolations: denial.managedConnectionViolations } : {}),
    },
    { status: denial.httpStatus },
  )
}

/**
 * The definition the gate judges: the new one (breakpoints stripped — they
 * are a debugging-only feature and must never influence the review) when the
 * publish ships a revision, the stored published snapshot when activation is
 * a metadata-only re-activation of what production already serves. Stored
 * definitions are objects written through validated paths (the table default
 * is `{nodes:[],edges:[],variables:[]}`), but the gate still reads them
 * defensively: absent definition = nothing to classify; a definition without
 * array nodes/edges is refused rather than guessed about.
 */
export function definitionForPublishGate(
  parsedDefinition: { success: true; data: { nodes: unknown[]; edges: unknown[] } } | { success: false } | null,
  resource: Record<string, unknown>,
): { definition: Pick<WorkflowDefinition, 'nodes' | 'edges'> } | { error: NextResponse } {
  if (parsedDefinition?.success) {
    const def = parsedDefinition.data as Pick<WorkflowDefinition, 'nodes' | 'edges'>
    return { definition: stripBreakpoints({ ...def, variables: [] }) as Pick<WorkflowDefinition, 'nodes' | 'edges'> }
  }
  const stored = (resource.published_definition ?? resource.definition) as unknown
  if (stored === undefined || stored === null) {
    return { definition: { nodes: [], edges: [] } }
  }
  if (typeof stored !== 'object') {
    return { error: serverError('The published workflow snapshot is malformed — publish the workflow again') }
  }
  const nodes = (stored as Record<string, unknown>).nodes
  const edges = (stored as Record<string, unknown>).edges
  if ((nodes !== undefined && !Array.isArray(nodes)) || (edges !== undefined && !Array.isArray(edges))) {
    return { error: serverError('The published workflow snapshot is malformed — publish the workflow again') }
  }
  return { definition: { nodes: (nodes || []) as Pick<WorkflowDefinition, 'nodes'>['nodes'], edges: (edges || []) as Pick<WorkflowDefinition, 'edges'>['edges'] } }
}

/**
 * The publish gate — runs at the moment a draft is promoted, before anything
 * is persisted. The requirements come from buildDraftReview, the same
 * deterministic review the AI builder surfaces, so what the user saw before
 * publishing and what this gate enforces can never disagree. Money-movement
 * definitions demand a fresh authenticator code (verified against the
 * person's own factor, in this same request); definitions whose external
 * writes are not guarded by a human_approval node demand confirmPublish:
 * true. Both proofs fail closed: an API token or a person without an
 * enrolled factor cannot publish a money-movement workflow, and a factor
 * lookup failure refuses the publish rather than waving it through.
 */
export async function enforcePublishGate(params: {
  definition: Pick<WorkflowDefinition, 'nodes' | 'edges'>
  workflowId: string
  projectId: string
  ctx: AuthContext
  req: NextRequest
  log: ReturnType<typeof requestLogger>
  confirmPublish: boolean | undefined
  mfaCode: string | undefined
}): Promise<NextResponse | null> {
  const { ctx, log } = params

  // Managed-connection designations are part of the evidence: a draft that
  // points a designated app at a non-company connection must be refused here,
  // the same rule the runtime enforces during executions. A lookup failure is
  // not a free pass — refuse the publish until the policy can be read.
  let managedConnections: ManagedConnectionMap | undefined
  try {
    managedConnections = await loadManagedConnectionMap(ctx.orgId)
  } catch (error) {
    log.error({ error, workflowId: params.workflowId }, 'Managed connection lookup failed during publish gate')
    return serviceUnavailable('Could not verify managed connection policy; try publishing again')
  }

  // Org/project-scoped evidence for the review — the same scoped shape the
  // AI review endpoint uses (credentials by project, connectors by org,
  // workflows by project).
  const [credentialsResult, connectorsResult, workflowsResult] = await Promise.all([
    supabaseAdmin.from(TABLES.credentials)
      .select('id,integration_id,name,auth_type,is_valid')
      .eq('project_id', params.projectId),
    supabaseAdmin.from(TABLES.custom_connectors)
      .select('id,name,base_url,auth_type,status,operations')
      .eq('org_id', ctx.orgId),
    supabaseAdmin.from(TABLES.workflows)
      .select('id,name,is_active,is_valid')
      .eq('project_id', params.projectId),
  ])
  if (credentialsResult.error || connectorsResult.error || workflowsResult.error) {
    return serverError('Unable to load the publish review evidence')
  }

  const review = buildDraftReview(params.definition, {
    credentials: credentialsResult.data || [],
    customConnectors: connectorsResult.data || [],
    workflows: workflowsResult.data || [],
    excludeWorkflowId: params.workflowId,
    localRagProvider: Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL),
    managedConnections,
  })
  const requirements = review.publishRequirements

  // Factor resolution is impure and may fail — treat a lookup failure as
  // "cannot prove" and refuse the publish (fail closed).
  let verifiedFactors: string[] = []
  if (requirements.requiresMfaStepUp && !ctx.apiTokenId) {
    try {
      verifiedFactors = await verifiedFactorIds(ctx.userId)
    } catch (error) {
      log.error({ error, workflowId: params.workflowId }, 'Two-factor status check failed during publish gate')
      return serviceUnavailable('Could not verify two-factor status')
    }
  }

  const decision = evaluatePublishGate(requirements, {
    confirmPublish: params.confirmPublish,
    mfaCode: params.mfaCode,
    hasVerifiedFactors: verifiedFactors.length > 0,
    isApiToken: Boolean(ctx.apiTokenId),
  })
  if (!decision.ok) return publishGateDenialResponse(decision)

  // The fresh proof: challenge the person's own factor with the code they
  // sent, using their own bearer token. Anything GoTrue rejects maps to a
  // step-up denial — nothing has been persisted at this point.
  if (decision.totpCode) {
    const bearerToken = (params.req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    const proof = await verifyTotp(bearerToken, verifiedFactors[0], decision.totpCode)
    if (!proof.ok) {
      return publishGateDenialResponse({
        ok: false,
        httpStatus: 403,
        code: 'MFA_STEP_UP_INVALID',
        message: 'That authenticator code is not right. Check the app and try again.',
        unapprovedWrites: [],
        mfaStepUpWrites: requirements.mfaStepUpWrites,
        managedConnectionViolations: [],
      })
    }
  }

  // Security trail: gated publishes record what was demanded and what was
  // proven. An audit failure must not block the publish itself.
  if (requirements.requiresMfaStepUp || requirements.requiresExplicitConfirmation) {
    try {
      await writeAuditLog({
        orgId: ctx.orgId,
        userId: ctx.userId,
        action: 'workflow.publish_gate',
        resourceType: 'workflow',
        resourceId: params.workflowId,
        metadata: {
          requiresMfaStepUp: requirements.requiresMfaStepUp,
          requiresExplicitConfirmation: requirements.requiresExplicitConfirmation,
          mfaStepUpWrites: requirements.mfaStepUpWrites.length,
          unapprovedWrites: requirements.unapprovedWrites.length,
          confirmedByUser: params.confirmPublish === true,
          totpVerified: Boolean(decision.totpCode),
        },
      })
    } catch (error) {
      log.error({ error, workflowId: params.workflowId }, 'Failed to write the publish gate audit record')
    }
  }

  return null
}

/**
 * The atomic promotion: the `publish_workflow` RPC copies the current draft
 * into the published columns and flips `is_active` under the workflow's row
 * lock (migration 0226), then the follow-ups fire. `isValid` /
 * `validationErrors` carry the caller's fresh validation verdict — the RPC
 * refuses an invalid payload so "an active workflow serves a validated
 * snapshot" also holds at the database boundary.
 *
 * Returns the promoted workflow row, or null when the RPC failed (the caller
 * renders the 500; nothing was partially promoted — the RPC is one statement).
 */
export async function publishWorkflowRow(params: {
  workflowId: string
  userId: string
  isValid: boolean
  validationErrors: unknown[]
}): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabaseAdmin.rpc('publish_workflow', {
    p_workflow_id: params.workflowId,
    p_actor_user_id: params.userId,
    p_is_valid: params.isValid,
    p_validation_errors: params.validationErrors,
  })
  if (error || !data) return null
  await clearPlanPauseFlag(params.workflowId)
  return data as Record<string, unknown>
}

/**
 * Announce a promotion on the `workflow.published` platform event so event
 * subscriptions (and the audit trail) see the version that went live.
 */
/**
 * Provision the schedule and event-trigger rows for a workflow that just went live, from the definition that went live.
 *
 * These rows were previously written only by POST /workflows/{id}/validate, which nothing in the product calls on save,
 * publish or activate, so a published schedule_trigger / event_trigger / rss_trigger workflow never started. A failure here
 * must not fail the publish (the workflow is live and the rows can be re-synced by publishing again), so problems are logged
 * and returned as warnings.
 */
export async function provisionTriggersForPublish(params: { workflowId: string; orgId: string; userId: string; definition: unknown }): Promise<string[]> {
  const warnings: string[] = []
  for (const [name, sync] of [['schedule', syncScheduleTriggerForWorkflow], ['event', syncEventTriggerForWorkflow]] as const) {
    try {
      const result = await sync({ workflowId: params.workflowId, orgId: params.orgId, definition: params.definition, userId: params.userId })
      warnings.push(...result.warnings)
    } catch (error) {
      logger.error({ workflowId: params.workflowId, trigger: name, error: error instanceof Error ? error.message : String(error) }, 'Could not provision triggers after publish')
      warnings.push(`The ${name} trigger could not be provisioned. Publish again to retry.`)
    }
  }
  if (warnings.length > 0) logger.warn({ workflowId: params.workflowId, warnings }, 'Trigger provisioning after publish reported warnings')
  return warnings
}

export function announceWorkflowPublished(params: {
  orgId: string
  projectId: string
  workflowId: string
  workflowName: string
  publishedBy: string
  publishedVersion: number | null
}): void {
  void emitWorkflowPublished({
    orgId: params.orgId,
    projectId: params.projectId,
    workflowId: params.workflowId,
    workflowName: params.workflowName,
    publishedBy: params.publishedBy,
    publishedVersion: params.publishedVersion,
  })
}
