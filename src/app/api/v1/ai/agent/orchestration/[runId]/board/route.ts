import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { getAgentTaskBoard } from '@/services/agent-tree-board'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/ai/agent/orchestration/{runId}/board
 *
 * Returns the shared task board for a multi-agent run tree. The board
 * is the live view of what every agent in the tree is working on:
 * each task has a creator_run_id (the agent that created it), an
 * owner_run_id (the agent that claimed it), a status (todo |
 * in_progress | done | blocked), and a bounded result string.
 *
 * The UI renders this alongside the agent tree (GET /tree) so the
 * user can see, on the virtual office canvas, which agent owns which
 * task and how the agents are connected via the parent → child
 * delegation tree.
 *
 * Member-and-above. The run is org-scoped via the service's
 * getAgentTaskBoard, which verifies the root run belongs to the
 * caller's org before any data is returned.
 *
 * The returned data is metadata-only: no prompts, no tool arguments,
 * no tool results. The agent_board_tasks table stores only bounded
 * text (title 200, details 1000, result 1000).
 */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const runId = params.runId
    if (!runId || runId.length > 200) return badRequest('Invalid orchestration run id')

    try {
      const board = await getAgentTaskBoard(runId, ctx.orgId)
      if (!board) return notFound('Orchestration run not found or has no task board')
      log.info({ runId, taskCount: board.tasks.length }, 'Agent task board retrieved')
      return ok(board)
    } catch (error) {
      log.error({ error, runId, orgId: ctx.orgId }, 'Could not load agent task board')
      return serverError('Could not load the agent task board')
    }
  },
})

export const { GET } = handlers
