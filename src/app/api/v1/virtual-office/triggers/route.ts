import { createHandlers, ok, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

type TriggerNode = {
  id?: string
  type?: string
  label?: string
  config?: Record<string, unknown>
}

const TRIGGER_TYPES = new Set(['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger'])

const handlers = createHandlers({
  async GET(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const log = requestLogger(req, ctx)

    const [workflowResult, webhookResult, scheduleResult] = await Promise.all([
      supabaseAdmin.from('virtual_office_workflows')
        .select('id,name,status,definition,version,updated_at')
        .eq('org_id', ctx.orgId)
        .order('updated_at', { ascending: false })
        .limit(100),
      supabaseAdmin.from('virtual_office_webhooks')
        .select('id,workflow_id,node_id,name,is_active,trigger_count,last_triggered_at,created_at')
        .eq('org_id', ctx.orgId)
        .order('created_at', { ascending: false })
        .limit(200),
      supabaseAdmin.from('virtual_office_schedules')
        .select('id,workflow_id,node_id,cron_expression,timezone,enabled,next_run_at,last_run_at')
        .eq('org_id', ctx.orgId)
        .order('next_run_at', { ascending: true })
        .limit(200),
    ])

    if (workflowResult.error || webhookResult.error || scheduleResult.error) {
      log.error({
        workflowsError: workflowResult.error,
        webhooksError: webhookResult.error,
        schedulesError: scheduleResult.error,
      }, 'Virtual Office trigger inventory lookup failed')
      return serverError('Could not load Virtual Office triggers')
    }

    const workflows = workflowResult.data || []
    const webhooks = webhookResult.data || []
    const schedules = scheduleResult.data || []
    const workflowById = new Map(workflows.map(workflow => [String(workflow.id), workflow]))
    const webhookByNode = new Map<string, typeof webhooks>()
    for (const webhook of webhooks) {
      const key = String(webhook.workflow_id) + ':' + String(webhook.node_id || '')
      webhookByNode.set(key, [...(webhookByNode.get(key) || []), webhook])
    }
    const scheduleByNode = new Map(schedules.map(schedule => [
      String(schedule.workflow_id) + ':' + String(schedule.node_id),
      schedule,
    ]))

    const items = workflows.flatMap(workflow => {
      const definition = workflow.definition && typeof workflow.definition === 'object'
        ? workflow.definition as { nodes?: TriggerNode[] }
        : {}
      const nodes = Array.isArray(definition.nodes) ? definition.nodes : []
      return nodes.filter(node => typeof node.id === 'string' && TRIGGER_TYPES.has(String(node.type))).map(node => {
        const nodeId = String(node.id)
        const type = String(node.type)
        const webhookRows = webhookByNode.get(String(workflow.id) + ':' + nodeId) || []
        const schedule = scheduleByNode.get(String(workflow.id) + ':' + nodeId)
        const config = node.config && typeof node.config === 'object' ? node.config : {}
        return {
          workflowId: String(workflow.id),
          workflowName: String(workflow.name),
          workflowStatus: String(workflow.status),
          workflowVersion: Number(workflow.version),
          nodeId,
          label: String(node.label || type.replaceAll('_', ' ')),
          type,
          enabled: workflow.status === 'active' && (
            type === 'webhook_trigger' ? webhookRows.some(item => item.is_active)
              : type === 'schedule_trigger' ? Boolean(schedule?.enabled)
                : true
          ),
          eventName: type === 'event_trigger' && typeof config.eventName === 'string' ? config.eventName : null,
          cron: type === 'schedule_trigger' && typeof config.cron === 'string' ? config.cron : null,
          timezone: type === 'schedule_trigger' && typeof config.timezone === 'string' ? config.timezone : schedule?.timezone || null,
          schedule: schedule ? {
            enabled: Boolean(schedule.enabled),
            nextRunAt: schedule.next_run_at ? String(schedule.next_run_at) : null,
            lastRunAt: schedule.last_run_at ? String(schedule.last_run_at) : null,
          } : null,
          webhooks: webhookRows.map(item => ({
            id: String(item.id),
            name: String(item.name),
            active: Boolean(item.is_active),
            triggerCount: Number(item.trigger_count || 0),
            lastTriggeredAt: item.last_triggered_at ? String(item.last_triggered_at) : null,
            createdAt: String(item.created_at),
          })),
        }
      })
    })

    return ok({ items, count: items.length, workflowCount: workflows.length })
  },
})

export const { GET } = handlers
