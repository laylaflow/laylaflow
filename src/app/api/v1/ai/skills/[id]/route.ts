import { z } from 'zod'
import { createHandlers, badRequest, forbidden, notFound, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkRateLimit } from '@/services/rate-limiter'
import { writeAuditLog } from '@/services/audit-log'
import logger from '@/lib/logger'
import { AGENT_SKILL_DESCRIPTION_MAX_CHARS, AGENT_SKILL_INSTRUCTIONS_MAX_CHARS, AGENT_SKILL_NAME_MAX_CHARS } from '@/lib/agent-skill-utils'

const UpdateAgentSkillSchema = z.object({
  version: z.number().int().min(1),
  name: z.string().trim().min(1).max(AGENT_SKILL_NAME_MAX_CHARS).optional(),
  description: z.string().trim().max(AGENT_SKILL_DESCRIPTION_MAX_CHARS).optional(),
  instructions: z.string().trim().min(1).max(AGENT_SKILL_INSTRUCTIONS_MAX_CHARS).optional(),
}).strict().refine(value => value.name !== undefined || value.description !== undefined || value.instructions !== undefined, { message: 'Provide at least one field to update' })

const COLUMNS = 'id,name,description,instructions,version,created_by,created_at,updated_at'

export const { GET, PATCH, DELETE } = createHandlers({
  async GET(_req, ctx, params) {
    const { data, error } = await supabaseAdmin.from(TABLES.agent_skills)
      .select(COLUMNS).eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (error) return serverError('Failed to load agent skill')
    if (!data) return notFound('Agent skill not found')
    return ok(data)
  },

  async PATCH(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denial) return denial
    try {
      const limit = await checkRateLimit(`agent-skill-update:${ctx.userId}`, 30, 60_000)
      if (!limit.allowed) return rateLimited(Math.ceil((limit.resetAt - Date.now()) / 1000))
    } catch {
      return serviceUnavailable('Agent skill rate limiter unavailable')
    }
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = UpdateAgentSkillSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid agent skill update')

    const { data: current, error: readError } = await supabaseAdmin.from(TABLES.agent_skills)
      .select('id,created_by,version').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (readError) return serverError('Failed to load agent skill')
    if (!current) return notFound('Agent skill not found')
    if (String(current.created_by || '') !== ctx.userId && ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only the author or an admin can edit this skill')
    if (Number(current.version) !== parsed.data.version) return badRequest('This skill changed while you were editing it. Reload it and try again.')

    const { version: _version, ...fields } = parsed.data
    const { data, error } = await supabaseAdmin.from(TABLES.agent_skills)
      .update({ ...fields, version: Number(current.version) + 1, updated_at: new Date().toISOString() })
      .eq('id', params.id).eq('org_id', ctx.orgId).eq('version', current.version)
      .select(COLUMNS).maybeSingle()
    if (error) {
      if ((error as { code?: string }).code === '23505') return badRequest('An agent skill with that name already exists')
      logger.error({ orgId: ctx.orgId, skillId: params.id, error }, 'Agent skill update failed')
      return serverError('Failed to update agent skill')
    }
    if (!data) return badRequest('This skill changed while saving. Reload it and try again.')
    await writeAuditLog({ orgId: ctx.orgId, userId: ctx.userId, action: 'agent_skill.updated', resourceType: 'agent_skill', resourceId: params.id, metadata: { version: data.version } })
      .catch(error => logger.error({ orgId: ctx.orgId, error }, 'Agent skill audit write failed'))
    return ok(data)
  },

  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denial) return denial
    try {
      const limit = await checkRateLimit(`agent-skill-delete:${ctx.userId}`, 30, 60_000)
      if (!limit.allowed) return rateLimited(Math.ceil((limit.resetAt - Date.now()) / 1000))
    } catch {
      return serviceUnavailable('Agent skill rate limiter unavailable')
    }
    const { data: current, error: readError } = await supabaseAdmin.from(TABLES.agent_skills)
      .select('id,created_by,name').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (readError) return serverError('Failed to load agent skill')
    if (!current) return notFound('Agent skill not found')
    if (String(current.created_by || '') !== ctx.userId && ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only the author or an admin can delete this skill')
    const { error } = await supabaseAdmin.from(TABLES.agent_skills).delete().eq('id', params.id).eq('org_id', ctx.orgId)
    if (error) return serverError('Failed to delete agent skill')
    await writeAuditLog({ orgId: ctx.orgId, userId: ctx.userId, action: 'agent_skill.deleted', resourceType: 'agent_skill', resourceId: params.id, metadata: { name: current.name } })
      .catch(error => logger.error({ orgId: ctx.orgId, error }, 'Agent skill audit write failed'))
    return ok({ deleted: true })
  },
})
