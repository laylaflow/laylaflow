import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { getAgentTree } from '@/services/agent-tree-board'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/ai/agent/orchestration/{runId}/tree
 *
 * Returns the agent delegation tree for a multi-agent run. The tree
 * is the live view of every agent in the run: the root agent run +
 * every delegated child run (depth 1 and 2), with parent → child
 * edges, status, model, tool_calls, and total_tokens.
 *
 * The UI renders this alongside the task board (GET /board) so the
 * user can see, on the virtual office canvas, which agent owns which
 * task and how the agents are connected via the parent → child
 * delegation tree.
 *
 * Member-and-above. The run is org-scoped via the service's
 * getAgentTree, which verifies the root run belongs to the caller's
 * org before any data is returned.
 *
 * The returned data is metadata-only: no prompts, no tool arguments,
 * no tool results. The agent_runs and agent_delegation_runs tables
 * never store those (migration 0034 + 0070).
 */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const runId = params.runId
    if (!runId || runId.length > 200) return badRequest('Invalid orchestration run id')

    try {
      const tree = await getAgentTree(runId, ctx.orgId)
      if (!tree) return notFound('Orchestration run not found')
      log.info({ runId, agentCount: tree.summary.totalAgents }, 'Agent tree retrieved')
      return ok(tree)
    } catch (error) {
      log.error({ error, runId, orgId: ctx.orgId }, 'Could not load agent tree')
      return serverError('Could not load the agent tree')
    }
  },
})

export const { GET } = handlers
