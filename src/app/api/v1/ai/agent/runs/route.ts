import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

const handlers = createHandlers({
  async GET(_req, ctx) {
    try {
      let query = supabaseAdmin.from('agent_runs')
        .select('id, user_id, project_id, provider, model, status, tool_count, enabled_tool_count, prompt_tokens, completion_tokens, total_tokens, error_code, trace, started_at, finished_at, created_at')
        .eq('org_id', ctx.orgId)
        .order('created_at', { ascending: false })
        .limit(25)

      // Organization owners/admins can inspect organization history. Members
      // can only see their own run metadata, never another member's runs.
      // Everything below (delegations, task boards, actions) is keyed to the
      // runs returned here, so it inherits this visibility boundary.
      if (ctx.role !== 'owner' && ctx.role !== 'admin') query = query.eq('user_id', ctx.userId)
      const { data: runs, error: runsError } = await query
      if (runsError) {
        logger.error({ error: runsError, orgId: ctx.orgId, userId: ctx.userId }, 'Could not load agent run history')
        return serverError('Could not load agent run history')
      }
      if (!runs?.length) return ok([])

      // Parent provenance lives in agent_delegation_runs, not agent_runs.
      // Resolve it in one bounded, tenant-scoped query rather than relying on
      // a column that does not exist on the audit table.
      const runIds = runs.map((run) => String(run.id))
      const [delegationsResult, actionsResult] = await Promise.all([
        supabaseAdmin.from('agent_delegation_runs')
          .select('child_run_id, parent_run_id')
          .eq('org_id', ctx.orgId)
          .in('child_run_id', runIds),
        supabaseAdmin.from('agent_tool_actions')
          .select('id, run_id, tool_name, integration_id, operation, status, duration_ms, error_code, started_at, finished_at, created_at')
          .eq('org_id', ctx.orgId)
          .in('run_id', runIds)
          .order('created_at', { ascending: true })
          .limit(500),
      ])
      if (delegationsResult.error || actionsResult.error) {
        logger.error({ delegationsError: delegationsResult.error, actionsError: actionsResult.error, orgId: ctx.orgId }, 'Could not load agent run history details')
        return serverError('Could not load agent run history')
      }

      const parentByRunId = new Map((delegationsResult.data || []).map((row) => [String(row.child_run_id), String(row.parent_run_id)]))
      const projectIds = [...new Set(runs.map((run) => run.project_id).filter((id): id is string => typeof id === 'string'))]
      const projectsResult = projectIds.length
        ? await supabaseAdmin.from('projects').select('id, name').eq('org_id', ctx.orgId).in('id', projectIds)
        : { data: [] as Array<{ id: string; name: string }>, error: null }
      if (projectsResult.error) {
        logger.error({ projectsError: projectsResult.error, orgId: ctx.orgId }, 'Could not load agent run project names')
        return serverError('Could not load agent run history')
      }

      // Only roots visible in this response can anchor a task-board query.
      const rootRunIds = runs.filter((run) => !parentByRunId.has(String(run.id))).map((run) => String(run.id))
      const boardResult = rootRunIds.length
        ? await supabaseAdmin.from('agent_board_tasks')
          .select('root_run_id,seq,title,details,status,creator_run_id,owner_run_id,result')
          .eq('org_id', ctx.orgId)
          .in('root_run_id', rootRunIds)
          .order('root_run_id', { ascending: true })
          .order('seq', { ascending: true })
          .limit(rootRunIds.length * 30)
        : { data: [] as Array<Record<string, unknown>>, error: null }
      if (boardResult.error) {
        logger.error({ boardError: boardResult.error, orgId: ctx.orgId }, 'Could not load agent task boards')
        return serverError('Could not load agent run history')
      }

      const projectNames = new Map((projectsResult.data || []).map((project) => [String(project.id), String(project.name)]))
      const tasksByRoot = new Map<string, Array<Record<string, unknown>>>()
      for (const task of boardResult.data || []) {
        const rootId = String(task.root_run_id)
        const items = tasksByRoot.get(rootId) || []
        items.push(task as Record<string, unknown>)
        tasksByRoot.set(rootId, items)
      }
      const actionsByRun = new Map<string, Array<Record<string, unknown>>>()
      for (const action of actionsResult.data || []) {
        const runId = String(action.run_id)
        const items = actionsByRun.get(runId) || []
        items.push(action as Record<string, unknown>)
        actionsByRun.set(runId, items)
      }

      return ok(runs.map((run) => {
        const parentRunId = parentByRunId.get(String(run.id)) || null
        return {
          ...run,
          is_root_run: parentRunId === null,
          project_name: run.project_id ? projectNames.get(String(run.project_id)) || 'Unavailable project' : null,
          actions: actionsByRun.get(String(run.id)) || [],
          // Model-authored task text is returned as plain data for React text
          // rendering; run ids are deliberately translated to roles, not exposed.
          task_board: parentRunId === null ? (tasksByRoot.get(String(run.id)) || []).map((task) => ({
            seq: Number(task.seq),
            title: String(task.title),
            details: task.details === null ? null : String(task.details),
            status: String(task.status),
            created_by: String(task.creator_run_id) === String(run.id) ? 'Root agent' : 'Sub-agent',
            owner: task.owner_run_id === null ? null : String(task.owner_run_id) === String(run.id) ? 'Root agent' : 'Sub-agent',
            result: task.result === null ? null : String(task.result),
          })) : [],
        }
      }))
    } catch (error) {
      logger.error({ error, orgId: ctx.orgId, userId: ctx.userId }, 'Agent run history request failed')
      return serverError('Could not load agent run history')
    }
  },
})

export const { GET } = handlers
