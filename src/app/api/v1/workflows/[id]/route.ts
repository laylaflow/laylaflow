import { NextRequest, NextResponse } from 'next/server'
import { checkActiveWorkflowLimit, clearPlanPauseFlag } from '@/lib/plan-limits'
import { createHandlers, serverError, ok, notFound, badRequest, verifyOrgAccess, requireOrgRole, serviceUnavailable, type AuthContext } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, UpdateWorkflowSchema, WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import { emitWorkflowPublished } from '@/services/event-emitter'
import { buildDraftReview } from '@/services/ai/draft-review'
import { evaluatePublishGate, type PublishGateDenial } from '@/services/workflow-publish-gate'
import { loadManagedConnectionMap, type ManagedConnectionMap } from '@/services/managed-connections'
import { stripBreakpoints } from '@/services/execution-breakpoints'
import { verifiedFactorIds, verifyTotp } from '@/lib/mfa'
import { writeAuditLog } from '@/services/audit-log'
import type { WorkflowDefinition } from '@/lib/types'

/**
 * Persist the failure-handling settings after a successful metadata/revision
 * update. `nextSettings` is the already-validated settings object (null =
 * nothing to change). The update is scoped by project_id as defense in
 * depth, matching the DELETE handler's pattern: verifyOrgAccess already
 * proved the row belongs to the caller's org via its project, so a racing
 * re-key can only ever update nothing, never another org's row.
 */
async function persistWorkflowSettings(
  workflowId: string,
  projectId: string,
  nextSettings: Record<string, unknown> | null,
): Promise<ReturnType<typeof serverError> | null> {
  if (!nextSettings) return null
  const { error } = await supabaseAdmin
    .from(TABLES.workflows)
    .update({ settings: nextSettings, updated_at: new Date().toISOString() })
    .eq('id', workflowId)
    .eq('project_id', projectId)
  if (error) {
    return serverError('Failed to save the failure settings')
  }
  return null
}

/**
 * Render a publish-gate denial as the API error the client sees: the code
 * tells a programmatic client which proof is missing, the message explains
 * it, and the write lists let the UI show exactly what needs confirming or
 * what the step-up protects.
 */
function publishGateDenialResponse(denial: PublishGateDenial): NextResponse {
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
 * The publish gate (Track 3, increment 2) — runs at the moment a workflow
 * goes from inactive to active, before anything is persisted.
 *
 * The requirements come from buildDraftReview — the same deterministic
 * review the AI builder surfaces, so what the user saw before publishing
 * and what this gate enforces can never disagree. Money-movement
 * definitions demand a fresh authenticator code (verified against the
 * person's own factor, in this same request); definitions whose external
 * writes are not guarded by a human_approval node demand confirmPublish:
 * true. Both proofs fail closed: an API token or a person without an
 * enrolled factor cannot publish a money-movement workflow, and a factor
 * lookup failure refuses the publish rather than waving it through.
 */
async function enforcePublishGate(params: {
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
 * The definition the gate judges: the new one when the publish ships a
 * revision, the stored one when activation is a metadata-only toggle.
 * Stored definitions are objects written through validated paths (the table
 * default is `{nodes:[],edges:[],variables:[]}`), but the gate still reads
 * them defensively: absent definition = nothing to classify; a definition
 * without array nodes/edges is refused rather than guessed about.
 */
function definitionForPublishGate(
  parsedDefinition: { success: true; data: { nodes: unknown[]; edges: unknown[] } } | { success: false } | null,
  resource: Record<string, unknown>,
): { definition: Pick<WorkflowDefinition, 'nodes' | 'edges'> } | { error: NextResponse } {
  if (parsedDefinition?.success) {
    // Strip breakpoints before publish — they are a debugging-only
    // feature and must never reach the published workflow.
    const def = parsedDefinition.data as Pick<WorkflowDefinition, 'nodes' | 'edges'>
    return { definition: stripBreakpoints({ ...def, variables: [] }) as Pick<WorkflowDefinition, 'nodes' | 'edges'> }
  }
  const stored = resource.definition as unknown
  if (stored === undefined || stored === null) {
    return { definition: { nodes: [], edges: [] } }
  }
  if (typeof stored !== 'object') {
    return { error: badRequest('The stored workflow definition is malformed — re-save the workflow before activating it') }
  }
  const nodes = (stored as Record<string, unknown>).nodes
  const edges = (stored as Record<string, unknown>).edges
  if ((nodes !== undefined && !Array.isArray(nodes)) || (edges !== undefined && !Array.isArray(edges))) {
    return { error: badRequest('The stored workflow definition is malformed — re-save the workflow before activating it') }
  }
  return { definition: { nodes: (nodes || []) as Pick<WorkflowDefinition, 'nodes'>['nodes'], edges: (edges || []) as Pick<WorkflowDefinition, 'edges'>['edges'] } }
}

const handlers = createHandlers({
  async GET(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.workflows, id, ctx.orgId)
    if (!resource) {
      log.warn({ id }, 'Workflow not found')
      return notFound('Workflow not found')
    }
    log.info({ id }, 'Fetched workflow')
    return ok(resource)
  },

  async PUT(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const log = requestLogger(req, ctx)
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.workflows, id, ctx.orgId)
    if (!resource) {
      log.warn({ id }, 'Workflow not found for update')
      return notFound('Workflow not found')
    }

    let body: Record<string, unknown>
    try {
      // Workflow definitions can legitimately be large, but req.json()
      // buffers an unbounded body first. Enforce a streaming byte limit so
      // oversized payloads cannot exhaust API memory (see
      // knowledge-base/route.ts for the rationale).
      body = await readBoundedRequestJson(req, 4 * 1024 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    const result = validateInput(UpdateWorkflowSchema, body)
    if ('error' in result) {
      log.warn({ id, issues: result.issues }, 'Workflow update validation failed')
      return badRequest(result.error)
    }

    let nextIsValid = Boolean(resource.is_valid)
    let nextValidationErrors = (resource.validation_errors as unknown[]) || []
    if (result.data.name === undefined && result.data.description === undefined && result.data.definition === undefined && result.data.isActive === undefined && result.data.settings === undefined) {
      return badRequest('No workflow fields to update')
    }

    const parsedDefinition = result.data.definition !== undefined
      ? WorkflowDefinitionSchema.safeParse(result.data.definition)
      : null
    if (parsedDefinition && !parsedDefinition.success) return badRequest('Invalid workflow definition')
    if (parsedDefinition?.success) {
      const validation = validateWorkflowDAG(parsedDefinition.data as import('@/lib/types').WorkflowDefinition)
      nextIsValid = validation.isValid
      nextValidationErrors = validation.errors
    }
    if (result.data.isActive !== undefined) {
      if (result.data.isActive && !nextIsValid) return badRequest('Cannot activate an invalid workflow')
      if (result.data.isActive && !resource.is_active) {
        const planCheck = await checkActiveWorkflowLimit(ctx.orgId)
        if (!planCheck.allowed) return NextResponse.json({ success: false, error: planCheck.reason ?? 'Plan limit reached' }, { status: 402 })
      }
    }

    // Failure settings: the referenced error workflow must exist inside this
    // organization and cannot be the workflow itself — a self-reference would
    // react to its own failure by failing the same way, forever.
    let nextSettings: Record<string, unknown> | null = null
    if (result.data.settings !== undefined) {
      const onFailure = result.data.settings.onFailure
      const errorWorkflowId = onFailure?.errorWorkflowId
      if (errorWorkflowId) {
        if (errorWorkflowId === id) return badRequest('A workflow cannot be its own error workflow')
        const { data: errorWorkflow, error: errorWorkflowError } = await supabaseAdmin
          .from(TABLES.workflows)
          .select('id, project_id')
          .eq('id', errorWorkflowId)
          .maybeSingle()
        if (errorWorkflowError) return serverError('Failed to check the error workflow')
        if (!errorWorkflow) return badRequest('The configured error workflow does not exist')
        const { data: errorProject, error: errorProjectError } = await supabaseAdmin
          .from(TABLES.projects)
          .select('org_id')
          .eq('id', String(errorWorkflow.project_id))
          .maybeSingle()
        if (errorProjectError || !errorProject?.org_id) return serverError('Failed to check the error workflow')
        const { data: ownProject, error: ownProjectError } = await supabaseAdmin
          .from(TABLES.projects)
          .select('org_id')
          .eq('id', String(resource.project_id))
          .maybeSingle()
        if (ownProjectError || !ownProject?.org_id) return serverError('Failed to check the workflow\'s organization')
        if (String(errorProject.org_id) !== String(ownProject.org_id)) {
          return badRequest('The error workflow must belong to the same organization')
        }
      }
      nextSettings = { onFailure: onFailure ?? {}, ...(result.data.settings.concurrency ? { concurrency: result.data.settings.concurrency } : {}) }
    }

    if (parsedDefinition?.success) {
      // Publish gate (Track 3): the inactive → active transition is the
      // publish moment. Nothing is persisted until the definition's
      // requirements are proven.
      if (result.data.isActive === true && !resource.is_active) {
        const gate = definitionForPublishGate(parsedDefinition, resource)
        if ('error' in gate) return gate.error
        const denial = await enforcePublishGate({
          definition: gate.definition,
          workflowId: id,
          projectId: String(resource.project_id),
          ctx,
          req,
          log,
          confirmPublish: result.data.confirmPublish,
          mfaCode: result.data.mfaCode,
        })
        if (denial) return denial
      }

      const nextVersion = ((resource.version as number) || 0) + 1
      const { data, error } = await supabaseAdmin.rpc('save_workflow_revision', {
        p_workflow_id: id,
        p_definition: parsedDefinition.data,
        p_version: nextVersion,
        p_user_id: ctx.userId,
        p_actor_user_id: ctx.userId,
        p_is_active: result.data.isActive !== undefined ? Boolean(result.data.isActive) : Boolean(resource.is_active),
        p_is_valid: nextIsValid,
        p_validation_errors: nextValidationErrors,
        p_name: result.data.name ?? null,
        p_description: result.data.description ?? null,
      })
      if (error || !data) {
        log.error({ error, id }, 'Failed to persist workflow revision')
        return serverError('Failed to update workflow')
      }

      const settingsError = await persistWorkflowSettings(id, String(resource.project_id), nextSettings)
      if (settingsError) return settingsError

      // Event subscriptions: activation via a definition revision (publish).
      if (result.data.isActive && !resource.is_active) {
        void emitWorkflowPublished({
          orgId: ctx.orgId,
          projectId: String(resource.project_id),
          workflowId: id,
          workflowName: String(resource.name ?? ''),
          publishedBy: ctx.userId,
        })
      }

      if (result.data.isActive !== undefined) await clearPlanPauseFlag(id)
      log.info({ id }, 'Workflow revision updated atomically')
      return ok(data)
    }

    // Publish gate (Track 3): a metadata-only activation publishes the
    // stored definition — judge exactly that definition before flipping the
    // flag. Nothing is persisted until the requirements are proven.
    if (result.data.isActive === true && !resource.is_active) {
      const gate = definitionForPublishGate(null, resource)
      if ('error' in gate) return gate.error
      const denial = await enforcePublishGate({
        definition: gate.definition,
        workflowId: id,
        projectId: String(resource.project_id),
        ctx,
        req,
        log,
        confirmPublish: result.data.confirmPublish,
        mfaCode: result.data.mfaCode,
      })
      if (denial) return denial
    }

    const { data, error } = await supabaseAdmin.rpc('update_workflow_metadata', {
      p_workflow_id: id,
      p_actor_user_id: ctx.userId,
      p_name: result.data.name ?? null,
      p_description: result.data.description ?? null,
      p_is_active: result.data.isActive ?? null,
    })
    if (error || !data) {
      log.error({ error, id }, 'Failed to update workflow metadata atomically')
      return serverError('Failed to update workflow')
    }

    const settingsError = await persistWorkflowSettings(id, String(resource.project_id), nextSettings)
    if (settingsError) return settingsError

    // Event subscriptions: activation via a metadata update (publish).
    if (result.data.isActive && !resource.is_active) {
      void emitWorkflowPublished({
        orgId: ctx.orgId,
        projectId: String(resource.project_id),
        workflowId: id,
        workflowName: String(resource.name ?? ''),
        publishedBy: ctx.userId,
      })
    }

    if (result.data.isActive !== undefined) await clearPlanPauseFlag(id)
    log.info({ id }, 'Workflow metadata updated atomically')
    return ok(data)
  },

  async DELETE(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.workflows, id, ctx.orgId)
    if (!resource) {
      log.warn({ id }, 'Workflow not found for deletion')
      return notFound('Workflow not found')
    }

    const { error } = await supabaseAdmin
      .from(TABLES.workflows)
      .delete()
      .eq('id', id)
      // Defense in depth: verifyOrgAccess already proved the row belongs to
      // the caller's org via its project, so scope the delete to that same
      // project_id rather than trusting the id alone (a racing re-key, a
      // mis-scoped id, or a query-builder mistake then deletes nothing
      // instead of another org's workflow).
      .eq('project_id', String(resource.project_id))
    if (error) {
      log.error({ error, id }, 'Failed to delete workflow')
      return serverError('Failed to delete workflow')
    }

    log.info({ id }, 'Workflow deleted')
    return ok({ deleted: true })
  },
})

export const { GET, PUT, DELETE } = handlers
