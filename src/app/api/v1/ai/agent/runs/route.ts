import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

const handlers = createHandlers({
  async GET(_req, ctx) {
    try {
      let query = supabaseAdmin.from('agent_runs')
        .select('id, user_id, project_id, provider, model, status, tool_count, enabled_tool_count, prompt_tokens, completion_tokens, total_tokens, error_code, started_at, finished_at, created_at')
        .eq('org_id', ctx.orgId)
        .order('created_at', { ascending: false })
        .limit(25)

      // Organization owners/admins can inspect organization history. Members
      // can only see their own run metadata, never another member's runs.
      if (ctx.role !== 'owner' && ctx.role !== 'admin') query = query.eq('user_id', ctx.userId)
      const { data: runs, error: runsError } = await query
      if (runsError) {
        logger.error({ error: runsError, orgId: ctx.orgId, userId: ctx.userId }, 'Could not load agent run history')
        return serverError('Could not load agent run history')
      }
      if (!runs?.length) return ok([])

      const runIds = runs.map((run) => String(run.id))
      const projectIds = [...new Set(runs.map((run) => run.project_id).filter((id): id is string => typeof id === 'string'))]
      const actionsPromise = supabaseAdmin.from('agent_tool_actions')
        .select('id, run_id, tool_name, integration_id, operation, status, duration_ms, error_code, started_at, finished_at, created_at')
        .eq('org_id', ctx.orgId)
        .in('run_id', runIds)
        .order('created_at', { ascending: true })
        .limit(500)
      const projectsPromise = projectIds.length
        ? supabaseAdmin.from('projects').select('id, name').eq('org_id', ctx.orgId).in('id', projectIds)
        : null
      const actionsResult = await actionsPromise
      const projectsResult = projectsPromise ? await projectsPromise : { data: [], error: null }
      if (actionsResult.error || projectsResult.error) {
        logger.error({ actionsError: actionsResult.error, projectsError: projectsResult.error, orgId: ctx.orgId }, 'Could not load agent run history details')
        return serverError('Could not load agent run history')
      }
      const projectNames = new Map((projectsResult.data || []).map((project) => [String(project.id), String(project.name)]))
      const actionsByRun = new Map<string, Array<Record<string, unknown>>>()
      for (const action of actionsResult.data || []) {
        const runId = String(action.run_id)
        const items = actionsByRun.get(runId) || []
        items.push(action as Record<string, unknown>)
        actionsByRun.set(runId, items)
      }
      return ok(runs.map((run) => ({
        ...run,
        project_name: run.project_id ? projectNames.get(String(run.project_id)) || 'Unavailable project' : null,
        actions: actionsByRun.get(String(run.id)) || [],
      })))
    } catch (error) {
      logger.error({ error, orgId: ctx.orgId, userId: ctx.userId }, 'Agent run history request failed')
      return serverError('Could not load agent run history')
    }
  },
})

export const { GET } = handlers
