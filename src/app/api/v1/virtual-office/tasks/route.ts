import { badRequest, createHandlers, ok, requireOrgRole } from '@/lib/api-handler'
import { taskErrorResponse } from '@/services/virtual-office/office-task-http'
import { countTasks } from '@/services/virtual-office/office-task-rules'
import { createTask, listTasks } from '@/services/virtual-office/office-tasks'

// GET /api/v1/virtual-office/tasks?status=&agentId= — tasks, with the live status of each linked run and counts for the board.
export const { GET, POST } = createHandlers({
  async GET(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member', 'viewer'])
    if (denied) return denied
    const url = new URL(req.url)
    try {
      const tasks = await listTasks(ctx.orgId, { status: url.searchParams.get('status') || undefined, agentId: url.searchParams.get('agentId') || undefined })
      return ok({ tasks, counts: countTasks(tasks) })
    } catch (error) {
      return taskErrorResponse(error, 'Tasks could not be loaded')
    }
  },
  // POST /api/v1/virtual-office/tasks { title, description?, acceptanceCriteria?, priority?, dueAt?, assigneeAgentId? }
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    let body: Record<string, unknown>
    try { body = (await req.json()) as Record<string, unknown> } catch { return badRequest('Invalid JSON body') }
    try {
      return ok({ task: await createTask(ctx.orgId, ctx.userId, body) })
    } catch (error) {
      return taskErrorResponse(error, 'The task could not be created')
    }
  },
})
