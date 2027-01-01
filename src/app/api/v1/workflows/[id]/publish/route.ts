import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { createHandlers, ok, notFound, badRequest, serverError, verifyOrgAccess, requireOrgRole, forbidden } from '@/lib/api-handler'
import { TABLES } from '@/lib/db'
import { validateInput, PublishWorkflowSchema, WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import { checkActiveWorkflowLimit } from '@/lib/plan-limits'
import { NextResponse } from 'next/server'
import { definitionForPublishGate, enforcePublishGate, publishWorkflowRow, announceWorkflowPublished, provisionTriggersForPublish } from '@/services/workflow-publish'
import type { WorkflowDefinition } from '@/lib/types'

/**
 * POST /api/v1/workflows/{id}/publish — promote the saved draft to the
 * snapshot production serves.
 *
 * The draft / publish model (migration 0226) keeps `workflows.definition` as
 * the canvas's working draft while webhooks, schedules, event triggers,
 * forms, chat, sub-workflows, API tokens and MCP runs execute the published
 * snapshot. Saving never changes what production runs; this endpoint is the
 * deliberate moment it does:
 *
 *   1. the saved draft is re-validated server-side (schema + DAG) — an
 *      invalid draft is refused, never promoted;
 *   2. the publish gate runs the deterministic review and demands the proofs
 *      the definition calls for (explicit confirmation for unguarded
 *      external writes, a fresh authenticator code for money-movement
 *      workflows) — failing closed on every lookup error;
 *   3. the `publish_workflow` RPC promotes the draft under the workflow's
 *      row lock: published_definition/published_version/published_at/
 *      published_by are stamped and `is_active` flips true in one statement;
 *   4. the `workflow.published` platform event announces the version.
 *
 * Owner/admin only; the workflow is org-scoped via verifyOrgAccess. Safe to
 * call repeatedly: re-publishing an unchanged draft re-stamps the promotion
 * without any other effect.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const log = requestLogger(req, ctx)
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.workflows, id, ctx.orgId)
    if (!(await tokenMayUseWorkflow(ctx, id))) return forbidden('This API token is not allowed to use this workflow')
    if (!resource) {
      log.warn({ id }, 'Workflow not found for publish')
      return notFound('Workflow not found')
    }

    let body: Record<string, unknown> = {}
    try {
      // The body only carries the publish-gate proofs, but req.json()
      // buffers an unbounded payload first; keep the byte limit consistent
      // with the other workflow routes (see knowledge-base/route.ts).
      body = await readBoundedRequestJson(req, 4 * 1024 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const parsed = validateInput(PublishWorkflowSchema, body)
    if ('error' in parsed) {
      log.warn({ id, issues: parsed.issues }, 'Publish request validation failed')
      return badRequest(parsed.error)
    }

    // The draft is what gets promoted, so validate exactly what is stored —
    // not what the client claims. A malformed or invalid draft is refused.
    const parsedDefinition = WorkflowDefinitionSchema.safeParse(resource.definition)
    if (!parsedDefinition.success) {
      return badRequest('The saved workflow definition is malformed — re-save the workflow before publishing')
    }
    const definition = parsedDefinition.data as WorkflowDefinition

    // A marketplace-installed workflow cannot be published until every node
    // that arrived needing a credential actually has one bound: publishing
    // would start runs that fail at the first credential spend.
    const marketplaceSetup = (resource as { settings?: { marketplace?: { requiredCredentials?: Array<{ nodeRef: string; label?: string }> } } }).settings?.marketplace
    if (marketplaceSetup?.requiredCredentials?.length) {
      const nodes = Array.isArray(definition.nodes) ? definition.nodes as Array<{ id?: unknown; data?: Record<string, unknown> }> : []
      const unbound = marketplaceSetup.requiredCredentials
        .filter(required => {
          const node = nodes.find(n => typeof n.id === 'string' && n.id === required.nodeRef)
          const data = node?.data ?? {}
          const bound = Boolean(data.credentialId ?? data.credential_id ?? data.vaultRef ?? data.vault_ref)
          return !bound
        })
      if (unbound.length > 0) {
        const label = unbound[0].label || unbound[0].nodeRef
        return badRequest(`Setup required: ${unbound.length} credential node${unbound.length === 1 ? '' : 's'} still need${unbound.length === 1 ? 's' : ''} a connection (starting with "${label}"). Connect them in the setup checklist, then publish.`)
      }
    }

    const validation = validateWorkflowDAG(definition)
    if (!validation.isValid) {
      return badRequest(`Cannot publish an invalid workflow: ${validation.errors.slice(0, 5).join('; ')}`)
    }

    // Going live consumes an active-workflow seat on the current plan.
    if (!resource.is_active) {
      const planCheck = await checkActiveWorkflowLimit(ctx.orgId)
      if (!planCheck.allowed) return NextResponse.json({ success: false, error: planCheck.reason ?? 'Plan limit reached' }, { status: 402 })
    }

    // The gate judges the draft (breakpoints stripped — they are a
    // debugging-only feature and must never influence the review). Every
    // publish goes live, so every publish is gated.
    const gate = definitionForPublishGate({ success: true, data: { nodes: definition.nodes as unknown[], edges: definition.edges as unknown[] } }, resource)
    if ('error' in gate) return gate.error
    const gateDenial = await enforcePublishGate({
      definition: gate.definition,
      workflowId: id,
      projectId: String(resource.project_id),
      ctx,
      req,
      log,
      confirmPublish: parsed.data.confirmPublish,
      mfaCode: parsed.data.mfaCode,
    })
    if (gateDenial) return gateDenial

    const published = await publishWorkflowRow({ workflowId: id, userId: ctx.userId, isValid: validation.isValid, validationErrors: validation.errors })
    if (!published) {
      log.error({ id }, 'Failed to promote the workflow draft')
      return serverError('Failed to publish the workflow')
    }

    await provisionTriggersForPublish({ workflowId: id, orgId: ctx.orgId, userId: ctx.userId, definition: published.published_definition ?? definition })

    announceWorkflowPublished({
      orgId: ctx.orgId,
      projectId: String(resource.project_id),
      workflowId: id,
      workflowName: String(resource.name ?? ''),
      publishedBy: ctx.userId,
      publishedVersion: typeof published.published_version === 'number' ? published.published_version : Number(resource.version ?? 1),
    })

    log.info({ id, publishedVersion: published.published_version }, 'Workflow draft published')
    return ok(published)
  },
})

export const { POST } = handlers
