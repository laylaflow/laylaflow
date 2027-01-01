import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { NextResponse } from 'next/server'
import { checkActiveWorkflowLimit, clearPlanPauseFlag } from '@/lib/plan-limits'
import { createHandlers, serverError, ok, notFound, badRequest, verifyOrgAccess, requireOrgRole, forbidden } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, UpdateWorkflowSchema, WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import { definitionForPublishGate, enforcePublishGate, publishWorkflowRow, announceWorkflowPublished, provisionTriggersForPublish } from '@/services/workflow-publish'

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
    if (!(await tokenMayUseWorkflow(ctx, id))) return forbidden('This API token is not allowed to use this workflow')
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

    // ── Activation/publish preconditions ────────────────────────────────────
    // A definition save that asks for activation IS a publish: the draft must
    // be valid, because the promotion snapshot is validated at the moment it
    // is promoted. A metadata-only activation serves the last published
    // snapshot, so it is refused when nothing was ever published or the draft
    // has moved on — promoting the draft is the publish endpoint's job.
    if (result.data.isActive !== undefined) {
      if (result.data.isActive && parsedDefinition?.success && !nextIsValid) return badRequest('Cannot activate an invalid workflow')
      if (result.data.isActive && parsedDefinition === null) {
        if (resource.published_version == null) {
          return badRequest('This workflow has never been published. Save it, then publish it to activate.')
        }
        if (Number(resource.published_version) !== Number(resource.version)) {
          return badRequest('This workflow has unpublished draft changes. Publish them to activate the workflow.')
        }
      }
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
      // Publish gate: an explicit activation ships the revision AND promotes
      // it, so the gate judges the draft (breakpoints stripped) before
      // anything is persisted. A plain definition save never publishes and
      // never needs the gate — production keeps serving the last published
      // snapshot until the draft is promoted.
      if (result.data.isActive === true) {
        const gate = definitionForPublishGate(parsedDefinition, resource)
        if ('error' in gate) return gate.error
        const gateDenial = await enforcePublishGate({
          definition: gate.definition,
          workflowId: id,
          projectId: String(resource.project_id),
          ctx,
          req,
          log,
          confirmPublish: result.data.confirmPublish,
          mfaCode: result.data.mfaCode,
        })
        if (gateDenial) return gateDenial
      }

      const storedVersion = (resource.version as number) || 0
      if (result.data.baseVersion !== undefined && result.data.baseVersion !== storedVersion) {
        return NextResponse.json({
          success: false,
          code: 'VERSION_CONFLICT',
          error: 'Someone else saved this workflow after you opened it.',
          currentVersion: storedVersion,
        }, { status: 409 })
      }
      const nextVersion = storedVersion + 1
      const { data, error } = await supabaseAdmin.rpc('save_workflow_revision', {
        p_workflow_id: id,
        p_definition: parsedDefinition.data,
        p_version: nextVersion,
        p_user_id: ctx.userId,
        p_actor_user_id: ctx.userId,
        // Accepted for signature compatibility; migration 0226 ignores it —
        // a draft revision never changes what production serves.
        p_is_active: Boolean(resource.is_active),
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

      // Explicit activation = publish: promote the revision that just landed.
      // Deactivation rides the metadata RPC below (no draft change needed).
      if (result.data.isActive === true) {
        const published = await publishWorkflowRow({ workflowId: id, userId: ctx.userId, isValid: nextIsValid, validationErrors: nextValidationErrors })
        if (!published) {
          // The draft revision is safely persisted; only the promotion
          // failed. The publish endpoint can retry it.
          log.error({ id }, 'Draft revision saved but the publish failed')
          return serverError('The draft was saved but publishing failed — try Publish again')
        }
        await provisionTriggersForPublish({ workflowId: id, orgId: ctx.orgId, userId: ctx.userId, definition: published.published_definition ?? parsedDefinition.data })
        announceWorkflowPublished({
          orgId: ctx.orgId,
          projectId: String(resource.project_id),
          workflowId: id,
          workflowName: String(resource.name ?? ''),
          publishedBy: ctx.userId,
          publishedVersion: typeof published.published_version === 'number' ? published.published_version : nextVersion,
        })
      } else if (result.data.isActive === false) {
        const { error: deactivateError } = await supabaseAdmin.rpc('update_workflow_metadata', {
          p_workflow_id: id,
          p_actor_user_id: ctx.userId,
          p_name: null,
          p_description: null,
          p_is_active: false,
        })
        if (deactivateError) {
          log.error({ error: deactivateError, id }, 'Draft revision saved but deactivation failed')
          return serverError('The draft was saved but deactivation failed — try again')
        }
      }

      if (result.data.isActive !== undefined) await clearPlanPauseFlag(id)
      log.info({ id }, 'Workflow revision updated atomically')
      return ok(data)
    }

    // Metadata-only activation re-serves the last published snapshot, so the
    // gate judges exactly that snapshot before the flag flips. Nothing is
    // persisted until the requirements are proven. (Never-published and
    // diverged-draft cases were refused above.)
    if (result.data.isActive === true && !resource.is_active) {
      const gate = definitionForPublishGate(null, resource)
      if ('error' in gate) return gate.error
      const gateDenial = await enforcePublishGate({
        definition: gate.definition,
        workflowId: id,
        projectId: String(resource.project_id),
        ctx,
        req,
        log,
        confirmPublish: result.data.confirmPublish,
        mfaCode: result.data.mfaCode,
      })
      if (gateDenial) return gateDenial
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

    // Event subscriptions: activation via a metadata update re-serves the
    // published snapshot; announce the version that went live.
    if (result.data.isActive && !resource.is_active) {
      await provisionTriggersForPublish({ workflowId: id, orgId: ctx.orgId, userId: ctx.userId, definition: resource.published_definition })
      announceWorkflowPublished({
        orgId: ctx.orgId,
        projectId: String(resource.project_id),
        workflowId: id,
        workflowName: String(resource.name ?? ''),
        publishedBy: ctx.userId,
        publishedVersion: resource.published_version == null ? null : Number(resource.published_version),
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
    if (!(await tokenMayUseWorkflow(ctx, id))) return forbidden('This API token is not allowed to use this workflow')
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
