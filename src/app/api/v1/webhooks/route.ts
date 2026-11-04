import crypto from 'node:crypto'
import { createHandlers, serverError, ok, badRequest, created, forbidden, parseValidatedPagination, paginatedResponse, getOrgProjectIds, safeSingle, AuthContext } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { generateWebhookSecret } from '@/services/webhook-handler'
import { encryptCredential } from '@/services/credential-vault'
import { validateInput, CreateWebhookSchema } from '@/lib/validations'
import logger, { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const paginationResult = parseValidatedPagination(req, ['created_at', 'updated_at', 'last_triggered_at', 'path'])
    if ('error' in paginationResult) return badRequest(paginationResult.error)
    const pagination = paginationResult.data
    const page = pagination.page
    const pageSize = pagination.limit

    const projectIds = await getOrgProjectIds(ctx.orgId)
    if (projectIds.length === 0) {
      log.info('No projects found in org, returning empty list')
      return ok(paginatedResponse([], page, pageSize, 0))
    }

    let query = supabaseAdmin
      .from(TABLES.webhooks)
      .select('id, project_id, workflow_id, path, integration_id, signature_type, event_types, is_active, last_triggered_at, trigger_count, created_at, updated_at, projects!inner(org_id)', { count: 'exact' })
      .in('project_id', projectIds)
      .order(pagination.sortBy, { ascending: pagination.sort === 'asc' })
      .range((page - 1) * pageSize, page * pageSize - 1)

    if (pagination.search) query = query.ilike('path', `%${pagination.search}%`)

    const { data, count, error } = await query
    if (error) {
      log.error({ error }, 'Failed to fetch webhooks')
      return serverError('Failed to fetch webhooks')
    }

    log.info({ page, pageSize, total: count }, 'Fetched webhooks')
    return ok(paginatedResponse(data || [], page, pageSize, count ?? 0))
  },

  async POST(req, ctx, _params) {
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Insufficient organization permissions')
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }

    const result = validateInput(CreateWebhookSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Webhook creation validation failed')
      return badRequest(result.error)
    }

    const { workflowId, projectId, path, provider, signingSecret, eventTypes } = result.data

    // Verify projectId belongs to caller's org (IDOR guard)
    const orgProjectIds = await getOrgProjectIds(ctx.orgId)
    if (!orgProjectIds.includes(projectId)) {
      log.warn({ projectId }, 'Project not found in organization')
      return forbidden('Project not found in your organization')
    }

    // Verify workflowId also belongs to the same org
    const { data: wf, error: wfError } = await safeSingle(
      supabaseAdmin
        .from(TABLES.workflows)
        .select('id, project_id, is_active, is_valid, projects!inner(org_id)')
        .eq('id', workflowId)
        .eq('projects.org_id', ctx.orgId),
    )
    if (wfError || !wf) {
      log.warn({ workflowId }, 'Workflow not found in organization')
      return forbidden('Workflow not found in your organization')
    }
    if ((wf.project_id as string) !== projectId) {
      log.warn({ workflowId, projectId, workflowProjectId: wf.project_id }, 'Workflow does not belong to requested project')
      return forbidden('Workflow does not belong to the requested project')
    }

    if (!wf.is_active) return badRequest('Webhook workflows must be active')
    if (!wf.is_valid) return badRequest('Webhook workflows must be valid')

    // AUDIT-FOLLOWUP fix: same Date.now()-collision issue as the credential
    // ID generation above — add a random suffix.
    const id = `wh-${crypto.randomUUID()}`
    const externalProvider = provider !== 'generic'
    const secret = externalProvider ? signingSecret! : generateWebhookSecret()

    const { data, error } = await safeSingle(
      supabaseAdmin
        .from(TABLES.webhooks)
        .insert({
          id,
          workflow_id: workflowId,
          project_id: projectId,
          path,
          integration_id: provider === 'generic' ? null : provider,
          signature_type: provider === 'generic' ? 'hmac_sha256' : provider,
          event_types: eventTypes,
          secret: null,
          secret_encrypted: encryptCredential({ value: secret }),
          is_active: true,
        })
        .select('id, project_id, workflow_id, path, integration_id, signature_type, event_types, is_active, last_triggered_at, trigger_count, created_at, updated_at'),
    )

    if (error || !data) {
      log.error({ error, id }, 'Failed to create webhook')
      return serverError('Failed to create webhook')
    }

    log.info({ id, projectId, workflowId, path }, 'Webhook created')
    // Provider secrets are supplied by the customer and must never be echoed back.
    // Generic HMAC secrets are generated by FlowPilot and shown once.
    return created(externalProvider ? { ...data, secretConfigured: true } : { ...data, secret })
  },
})

export const { GET, POST } = handlers
