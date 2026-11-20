import { NextResponse } from 'next/server'
import { checkActiveWorkflowLimit } from '@/lib/plan-limits'
import { createHandlers, serverError, ok, notFound, badRequest, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, UpdateWorkflowSchema, WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import { emitWorkflowPublished } from '@/services/event-emitter'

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
      nextSettings = { onFailure: onFailure ?? {} }
    }

    if (parsedDefinition?.success) {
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

      log.info({ id }, 'Workflow revision updated atomically')
      return ok(data)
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
