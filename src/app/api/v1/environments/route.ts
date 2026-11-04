import { createHandlers, ok, badRequest, forbidden, serverError, getOrgProjectIds, verifyOrgAccess, AuthContext, requireOrgRole } from '@/lib/api-handler'
import { getEnvironments, upsertEnvironment, deleteEnvironment } from '@/services/environment-service'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateEnvironmentSchema } from '@/lib/validations'
import logger, { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const projectIds = await getOrgProjectIds(ctx.orgId)
    const url = new URL(req.url)
    const projectId = url.searchParams.get('projectId')
    if (!projectId || !projectIds.includes(projectId)) {
      log.warn({ projectId }, 'Invalid or missing projectId query parameter')
      return badRequest('Valid projectId query parameter required')
    }
    const envs = await getEnvironments(projectId)
    log.info({ projectId, count: envs.length }, 'Fetched environments')
    return ok(envs.map(({ value: _value, ...env }) => env))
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

    const result = validateInput(CreateEnvironmentSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Environment creation validation failed')
      return badRequest(result.error)
    }

    const { projectId, key, value, isSecret, name: providedName } = result.data
    const name = providedName || key

    // Verify projectId belongs to caller's org (IDOR guard)
    const orgProjectIds = await getOrgProjectIds(ctx.orgId)
    if (!orgProjectIds.includes(projectId)) {
      log.warn({ projectId }, 'Project not found in organization')
      return forbidden('Project not found in your organization')
    }

    try {
      const env = await upsertEnvironment({
        projectId,
        name,
        key,
        value,
        isSecret,
      })
      log.info({ projectId, key }, 'Environment variable created')
      const { value: _storedValue, ...safeEnv } = env as typeof env & { value?: string }
      return ok(safeEnv)
    } catch (err) {
      log.error({ error: err, projectId, key }, 'Failed to save environment variable')
      return serverError('Failed to save environment variable')
    }
  },

  async DELETE(req, ctx, _params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const id = url.searchParams.get('id')
    if (!id) return badRequest('id query parameter required')

    // Verify the environment belongs to caller's org via project (IDOR guard)
    const envRecord = await verifyOrgAccess(TABLES.environments, id, ctx.orgId)
    if (!envRecord) {
      log.warn({ id }, 'Environment variable not found in organization')
      return forbidden('Environment variable not found in your organization')
    }

    try {
      await deleteEnvironment(id)
      log.info({ id }, 'Environment variable deleted')
      return ok({ deleted: true })
    } catch (err) {
      log.error({ error: err, id }, 'Failed to delete environment variable')
      return serverError('Failed to delete environment variable')
    }
  },
})

export const { GET, POST, DELETE } = handlers
