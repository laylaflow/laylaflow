import { addWorkflowToTokenAllowlist } from '@/services/token-workflow-allowlist'
import crypto from 'node:crypto'
import { createHandlers, serverError, ok, created, badRequest, forbidden, parseValidatedPagination, paginatedResponse, getOrgProjectIds, requireOrgRole } from '@/lib/api-handler'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateWorkflowSchema, WorkflowDefinitionSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const paginationResult = parseValidatedPagination(req, ['created_at', 'updated_at', 'name', 'status'])
    if ('error' in paginationResult) return badRequest(paginationResult.error)
    const pagination = paginationResult.data
    const page = pagination.page
    const pageSize = pagination.limit

    const projectIds = await getOrgProjectIds(ctx.orgId)
    if (projectIds.length === 0) {
      log.info({ page, pageSize }, 'No projects found in org, returning empty list')
      return ok(paginatedResponse([], page, pageSize, 0))
    }

    const projectId = url.searchParams.get('projectId')

    let query = supabaseAdmin
      .from(TABLES.workflows)
      .select('*', { count: 'exact' })
      .in('project_id', projectIds)
      .order(pagination.sortBy, { ascending: pagination.sort === 'asc' })
      .range((page - 1) * pageSize, page * pageSize - 1)

    if (projectId) {
      if (!projectIds.includes(projectId)) return forbidden('Project not found in your organization')
      query = query.eq('project_id', projectId)
    }
    if (pagination.search) query = query.ilike('name', `%${pagination.search}%`)

    const { data, count, error } = await query
    if (error) {
      log.error({ error }, 'Failed to fetch workflows')
      return serverError('Failed to fetch workflows')
    }

    log.info({ page, pageSize, total: count, projectId: projectId || 'all' }, 'Fetched workflows')
    return ok(paginatedResponse(data || [], page, pageSize, count ?? 0))
  },

  async POST(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: Record<string, unknown>
    try {
      // Schema validation runs later, but req.json() buffers an unbounded body
      // first. Enforce a streaming byte limit so oversized payloads cannot
      // exhaust API memory (see knowledge-base/route.ts for the rationale).
      body = await readBoundedRequestJson(req, 4 * 1024 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    const result = validateInput(CreateWorkflowSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Workflow creation validation failed')
      return badRequest(result.error)
    }

    const { name, description, projectId } = result.data
    const definition = body.definition ?? { nodes: [], edges: [], variables: [] }
    const definitionResult = WorkflowDefinitionSchema.safeParse(definition)
    if (!definitionResult.success) return badRequest('Invalid workflow definition')
    const validation = validateWorkflowDAG(definitionResult.data as import('@/lib/types').WorkflowDefinition)

    // Verify projectId belongs to caller's org
    const orgProjectIds = await getOrgProjectIds(ctx.orgId)
    if (!orgProjectIds.includes(projectId)) {
      log.warn({ projectId }, 'Project not found in organization')
      return forbidden('Project not found in your organization')
    }

    const id = `wf-${crypto.randomUUID()}`
    const { data, error } = await supabaseAdmin.rpc('create_workflow_with_version', {
      p_workflow_id: id,
      p_project_id: projectId,
      p_name: name,
      p_description: description,
      p_definition: definitionResult.data,
      p_is_valid: validation.isValid,
      p_validation_errors: validation.errors,
      p_user_id: ctx.userId,
      p_actor_user_id: ctx.userId,
    })

    if (error || !data) {
      log.error({ error, id }, 'Failed to create workflow atomically')
      return serverError('Failed to create workflow')
    }

    // A token with a workflow allowlist may edit the draft it just created, as it can over MCP.
    if (ctx.apiTokenId && !(await addWorkflowToTokenAllowlist(ctx, id))) {
      log.warn({ id }, 'Workflow created, but the API token allowlist could not be updated')
    }

    log.info({ id, projectId, name }, 'Workflow created atomically')
    return created(data)
  },
})

export const { GET, POST } = handlers
