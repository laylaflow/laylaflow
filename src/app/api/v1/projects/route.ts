import crypto from 'node:crypto'
import { createHandlers, serverError, ok, badRequest, created, parseValidatedPagination, paginatedResponse, safeSingle, AuthContext, forbidden } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateProjectSchema } from '@/lib/validations'
import logger, { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const paginationResult = parseValidatedPagination(req, ['created_at', 'updated_at', 'name'])
    if ('error' in paginationResult) return badRequest(paginationResult.error)
    const pagination = paginationResult.data
    const page = pagination.page
    const pageSize = pagination.limit

    let query = supabaseAdmin
      .from(TABLES.projects)
      .select('*, workflows(count)', { count: 'exact' })
      .eq('org_id', ctx.orgId)
      .order(pagination.sortBy, { ascending: pagination.sort === 'asc' })
      .range((page - 1) * pageSize, page * pageSize - 1)

    if (pagination.search) query = query.ilike('name', `%${pagination.search}%`)

    const { data, count, error } = await query
    if (error) {
      log.error({ error }, 'Failed to fetch projects')
      return serverError('Failed to fetch projects')
    }

    log.info({ page, pageSize, total: count }, 'Fetched projects')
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

    const result = validateInput(CreateProjectSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Project creation validation failed')
      return badRequest(result.error)
    }

    const { name, description } = result.data
    // AUDIT-FOLLOWUP fix: same Date.now()-collision issue found in
    // credentials/webhooks — add a random suffix.
    const id = `proj-${crypto.randomUUID()}`
    const { data, error } = await safeSingle(
      supabaseAdmin
        .from(TABLES.projects)
        .insert({
          id,
          name,
          description,
          org_id: ctx.orgId,
        })
        .select('id, name, description, org_id, settings, created_at, updated_at'),
    )

    if (error || !data) {
      log.error({ error, id }, 'Failed to create project')
      return serverError('Failed to create project')
    }

    log.info({ id, name }, 'Project created')
    return created(data)
  },
})

export const { GET, POST } = handlers
