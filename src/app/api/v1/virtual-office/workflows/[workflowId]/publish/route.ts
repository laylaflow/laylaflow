import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import crypto from 'node:crypto'
import { validateOfficeWorkflowDefinition, type OfficeWorkflowSnapshot } from '@/services/virtual-office-runtime'
import { nextCronOccurrence, validateCron } from '@/services/cron'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    if (ctx.apiTokenId) return forbidden('Publishing office workflows requires an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Request body must be an object')
    const expectedVersion = Number((body as Record<string, unknown>).expectedVersion)
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return badRequest('expectedVersion is required')

    const { data: workflow, error: lookupError } = await supabaseAdmin.from('virtual_office_workflows')
      .select('id,org_id,name,description,definition,version,status')
      .eq('id', params.workflowId).eq('org_id', ctx.orgId).maybeSingle()
    if (lookupError) {
      log.error({ error: lookupError, workflowId: params.workflowId }, 'Office workflow publish lookup failed')
      return serverError('Could not load office workflow')
    }
    if (!workflow) return notFound('Office workflow not found')
    if (Number(workflow.version) !== expectedVersion) return badRequest('Office workflow changed in another session. Reload before publishing.')

    const definition = workflow.definition as OfficeWorkflowSnapshot['definition']
    const validation = validateOfficeWorkflowDefinition(definition)
    if (!validation.isValid) return badRequest(validation.errors.join(' '))

    const nodes = definition.nodes as Array<{ id: string; type: string; label: string; config: Record<string, unknown> }>
    const roleIds = [...new Set(nodes
      .filter(node => ['ai_agent', 'ai_assistant', 'classifier'].includes(node.type))
      .map(node => typeof node.config?.roleId === 'string' ? node.config.roleId.trim() : '')
      .filter(Boolean))]
    if (nodes.some(node => ['ai_agent', 'ai_assistant', 'classifier'].includes(node.type) && !roleIds.includes(String(node.config?.roleId || '')))) {
      return badRequest('Every AI Employee node must select an active Office Agent role.')
    }
    if (roleIds.length > 0) {
      const { data: roles, error: rolesError } = await supabaseAdmin.from('office_agent_roles')
        .select('id').eq('org_id', ctx.orgId).eq('status', 'active').in('id', roleIds)
      if (rolesError) {
        log.error({ error: rolesError, workflowId: workflow.id }, 'Office Agent role validation failed during publish')
        return serverError('Could not validate Office Agent roles')
      }
      const activeRoleIds = new Set((roles || []).map(role => String(role.id)))
      const missingRole = roleIds.find(roleId => !activeRoleIds.has(roleId))
      if (missingRole) return badRequest('An AI Employee node refers to a missing or disabled Office Agent role.')
    }

    const scheduleNodes = nodes.filter(node => node.type === 'schedule_trigger' || node.type === 'rss_trigger')
    if (scheduleNodes.length > 20) return badRequest('A Virtual Office workflow can have at most 20 schedule triggers.')
    const schedules: Array<{ id: string; nodeId: string; cronExpression: string; timezone: string; nextRunAt: string }> = []
    try {
      for (const node of scheduleNodes) {
        let cron: string
        const timezone = 'UTC'
        if (node.type === 'rss_trigger') {
          const intervalMinutes = Number(node.config.intervalMinutes)
          const cronByInterval: Record<string, string> = {
            '15': '*/15 * * * *',
            '30': '*/30 * * * *',
            '60': '0 * * * *',
            '120': '0 */2 * * *',
            '240': '0 */4 * * *',
            '720': '0 */12 * * *',
            '1440': '0 0 * * *',
          }
          cron = cronByInterval[String(intervalMinutes)] || ''
          if (!cron) return badRequest(`RSS trigger "${node.label}" needs a poll interval of 15, 30, 60, 120, 240, 720 or 1440 minutes.`)
          const feedUrl = typeof node.config.feedUrl === 'string' ? node.config.feedUrl.trim() : ''
          if (!/^https:\/\//i.test(feedUrl) || feedUrl.length > 2000) return badRequest(`RSS trigger "${node.label}" needs an HTTPS feed URL.`)
        } else {
          cron = typeof node.config.cron === 'string' ? node.config.cron.trim() : ''
          const nodeTimezone = typeof node.config.timezone === 'string' && node.config.timezone.trim() ? node.config.timezone.trim() : 'UTC'
          if (!validateCron(cron)) return badRequest(`Schedule trigger "${node.label}" needs a valid five-field cron expression.`)
          const nextRunAt = nextCronOccurrence(cron, nodeTimezone, new Date())
          const id = `ofs-${crypto.createHash('sha256').update(workflow.id + ':' + node.id).digest('hex').slice(0, 32)}`
          schedules.push({ id, nodeId: node.id, cronExpression: cron, timezone: nodeTimezone, nextRunAt: nextRunAt.toISOString() })
          continue
        }
        const nextRunAt = nextCronOccurrence(cron, timezone, new Date())
        const id = `ofs-${crypto.createHash('sha256').update(workflow.id + ':' + node.id).digest('hex').slice(0, 32)}`
        schedules.push({ id, nodeId: node.id, cronExpression: cron, timezone, nextRunAt: nextRunAt.toISOString() })
      }
    } catch (error) {
      return badRequest(error instanceof Error ? error.message : 'Schedule configuration is invalid.')
    }

    const { data, error } = await supabaseAdmin.rpc('publish_virtual_office_workflow', {
      p_workflow_id: params.workflowId,
      p_org_id: ctx.orgId,
      p_expected_version: expectedVersion,
      p_actor_user_id: ctx.userId,
      p_schedules: schedules.map(schedule => ({
        id: schedule.id, nodeId: schedule.nodeId,
        cronExpression: schedule.cronExpression, timezone: schedule.timezone,
        nextRunAt: schedule.nextRunAt,
      })),
    })
    if (error) {
      if (error.code === '22023') return badRequest('Office schedule configuration is invalid.')
      log.error({ error, workflowId: workflow.id }, 'Atomic Virtual Office publish failed')
      return serverError('Could not publish office workflow')
    }
    const published = Array.isArray(data) ? data[0] : data
    if (!published) return badRequest('Office workflow changed in another session. Reload before publishing.')
    return ok({
      id: published.id, name: published.name, status: published.status,
      version: published.version, updated_at: published.updated_at,
    })
  },
})

export const { POST } = handlers
