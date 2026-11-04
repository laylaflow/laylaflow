import { createHandlers, ok, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { list as listIntegrations } from '@/services/connector-sdk'

const handlers = createHandlers({
  async GET(_req, ctx, _params) {
    const { orgId } = ctx
    const projectIds = await getOrgProjectIds(orgId)
    const hasProjects = projectIds.length > 0

    const sevenDaysAgo = new Date()
    sevenDaysAgo.setUTCHours(0, 0, 0, 0)
    sevenDaysAgo.setUTCDate(sevenDaysAgo.getUTCDate() - 6)
    const dayStart = new Date()
    dayStart.setUTCHours(0, 0, 0, 0)

    const [workflowsRes, activeRes, executionStatsRes] = await Promise.all([
      supabaseAdmin
        .from(TABLES.workflows)
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds.length ? projectIds : ['__none__']),
      supabaseAdmin
        .from(TABLES.workflows)
        .select('id')
        .in('project_id', projectIds.length ? projectIds : ['__none__'])
        .eq('is_active', true),
      hasProjects
        ? supabaseAdmin.rpc('get_org_execution_stats', {
            p_org_id: orgId,
            p_since: sevenDaysAgo.toISOString(),
            p_day_start: dayStart.toISOString(),
          })
        : Promise.resolve({ data: [{ total_executions: 0, success_count: 0, failures_today: 0, daily_volume: [] }], error: null }),
    ])

    if (workflowsRes.error || activeRes.error || executionStatsRes.error) {
      throw workflowsRes.error || activeRes.error || executionStatsRes.error || new Error('Failed to calculate dashboard statistics')
    }

    const executionStats = (executionStatsRes.data?.[0] || {
      total_executions: 0,
      success_count: 0,
      failures_today: 0,
      daily_volume: [],
    }) as {
      total_executions: number
      success_count: number
      failures_today: number
      daily_volume: Array<{ day: string; executions: number }>
    }

    const totalWorkflows = workflowsRes.count ?? 0
    const totalExecutions = Number(executionStats.total_executions || 0)
    const successCount = Number(executionStats.success_count || 0)
    const failuresToday = Number(executionStats.failures_today || 0)
    const activeWorkflows = activeRes.data?.length ?? 0
    const totalIntegrations = listIntegrations().length

    const daily = new Map<string, number>()
    for (let i = 0; i < 7; i++) {
      const day = new Date(sevenDaysAgo)
      day.setUTCDate(sevenDaysAgo.getUTCDate() + i)
      daily.set(day.toISOString().slice(0, 10), 0)
    }
    for (const row of executionStats.daily_volume || []) {
      const day = String(row.day).slice(0, 10)
      if (daily.has(day)) daily.set(day, Number(row.executions || 0))
    }
    const executionVolume = Array.from(daily.entries()).map(([date, executions]) => ({
      day: new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short' }),
      executions,
    }))

    const successRate = totalExecutions > 0
      ? Math.round((successCount / totalExecutions) * 1000) / 10
      : 100

    return ok({
      totalWorkflows,
      totalExecutions,
      successRate,
      failuresToday,
      activeWorkflows,
      totalIntegrations,
      executionVolume,
    })
  },
})

export const { GET } = handlers
