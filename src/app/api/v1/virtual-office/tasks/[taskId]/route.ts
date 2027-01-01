import { badRequest, createHandlers, ok, requireOrgRole } from '@/lib/api-handler'
import type { TaskAction } from '@/services/virtual-office/office-task-rules'
import { taskErrorResponse } from '@/services/virtual-office/office-task-http'
import { assignTask, attachArtifact, editTask, escalateTask, getTask, linkRun, transitionTask } from '@/services/virtual-office/office-tasks'

const ACTIONS: ReadonlySet<string> = new Set(['accept', 'start', 'block', 'unblock', 'request_approval', 'return_to_work', 'complete', 'fail', 'retry', 'cancel'])

// GET /api/v1/virtual-office/tasks/[taskId] — the task with its linked run and full history.
// PATCH { action, ... } — one of: a status action (accept, start, block, unblock, request_approval, return_to_work, complete, fail, retry, cancel;
// reason / resultSummary where required), "assign" { agentId | null, reason? }, "escalate" { reason }, "attach_artifact" { artifact },
// "link_run" { runId }, "edit" { title?, description?, acceptanceCriteria?, priority?, dueAt? }.
export const { GET, PATCH } = createHandlers({
  async GET(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member', 'viewer'])
    if (denied) return denied
    const taskId = String(params.taskId || '')
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(taskId)) return badRequest('taskId is not valid')
    try {
      return ok(await getTask(ctx.orgId, taskId))
    } catch (error) {
      return taskErrorResponse(error, 'The task could not be loaded')
    }
  },
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const taskId = String(params.taskId || '')
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(taskId)) return badRequest('taskId is not valid')
    let body: Record<string, unknown>
    try { body = (await req.json()) as Record<string, unknown> } catch { return badRequest('Invalid JSON body') }
    const action = typeof body.action === 'string' ? body.action : ''
    try {
      if (ACTIONS.has(action)) return ok({ task: await transitionTask(ctx.orgId, ctx.userId, taskId, action as TaskAction, { reason: body.reason, resultSummary: body.resultSummary }) })
      if (action === 'assign') {
        if (body.agentId !== null && typeof body.agentId !== 'string') return badRequest('agentId must be an AI employee id or null')
        return ok({ task: await assignTask(ctx.orgId, ctx.userId, taskId, body.agentId as string | null, body.reason) })
      }
      if (action === 'escalate') return ok({ task: await escalateTask(ctx.orgId, ctx.userId, taskId, body.reason) })
      if (action === 'attach_artifact') return ok({ task: await attachArtifact(ctx.orgId, ctx.userId, taskId, body.artifact) })
      if (action === 'link_run') return ok({ task: await linkRun(ctx.orgId, ctx.userId, taskId, typeof body.runId === 'string' ? body.runId : '') })
      if (action === 'edit') return ok({ task: await editTask(ctx.orgId, ctx.userId, taskId, body) })
      return badRequest('Unknown action')
    } catch (error) {
      return taskErrorResponse(error, 'The task could not be updated')
    }
  },
})
