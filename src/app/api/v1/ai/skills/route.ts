import { z } from 'zod'
import { createHandlers, badRequest, created, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkRateLimit } from '@/services/rate-limiter'
import { AUDIT_ACTIONS, AUDIT_RESOURCES, writeDomainAuditEvent } from '@/services/audit-domain-events'
import logger from '@/lib/logger'
import { AGENT_SKILL_DESCRIPTION_MAX_CHARS, AGENT_SKILL_INSTRUCTIONS_MAX_CHARS, AGENT_SKILL_NAME_MAX_CHARS } from '@/lib/agent-skill-utils'

const CreateAgentSkillSchema = z.object({
  name: z.string().trim().min(1).max(AGENT_SKILL_NAME_MAX_CHARS),
  description: z.string().trim().max(AGENT_SKILL_DESCRIPTION_MAX_CHARS).default(''),
  instructions: z.string().trim().min(1).max(AGENT_SKILL_INSTRUCTIONS_MAX_CHARS),
}).strict()

const COLUMNS = 'id,name,description,instructions,version,created_by,created_at,updated_at'

export const { GET, POST } = createHandlers({
  async GET(_req, ctx) {
    const { data, error } = await supabaseAdmin.from(TABLES.agent_skills)
      .select('id,name,description,instructions,version,created_by,created_at,updated_at')
      .eq('org_id', ctx.orgId)
      .order('updated_at', { ascending: false })
      .limit(100)
    if (error) return serverError('Failed to load agent skills')
    return ok(data ?? [])
  },

  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denial) return denial
    try {
      const limit = await checkRateLimit(`agent-skill-create:${ctx.userId}`, 20, 60_000)
      if (!limit.allowed) return rateLimited(Math.ceil((limit.resetAt - Date.now()) / 1000))
    } catch {
      return serviceUnavailable('Agent skill rate limiter unavailable')
    }
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = CreateAgentSkillSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid agent skill')

    // This read gives a fast, friendly response in the common case. The database
    // trigger remains authoritative and serializes concurrent inserts per org.
    const { count, error: countError } = await supabaseAdmin.from(TABLES.agent_skills)
      .select('id', { count: 'exact', head: true }).eq('org_id', ctx.orgId)
    if (countError) return serverError('Failed to check agent skill capacity')
    if ((count ?? 0) >= 50) return badRequest('This organization has reached the 50-skill limit')

    const { data, error } = await supabaseAdmin.from(TABLES.agent_skills)
      .insert({ org_id: ctx.orgId, created_by: ctx.userId, ...parsed.data })
      .select(COLUMNS).single()
    if (error) {
      const code = (error as { code?: string }).code
      const message = (error as { message?: string }).message || ''
      if (code === '23505') return badRequest('An agent skill with that name already exists')
      if (code === '23514' && message.includes('Organization agent skill limit reached')) {
        return badRequest('This organization has reached the 50-skill limit')
      }
      logger.error({ orgId: ctx.orgId, error }, 'Agent skill creation failed')
      return serverError('Failed to create agent skill')
    }
    await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.AGENT_SKILL_CREATED, AUDIT_RESOURCES.AGENT_SKILL, String(data.id), { name: data.name, version: data.version })
    return created(data)
  },
})
