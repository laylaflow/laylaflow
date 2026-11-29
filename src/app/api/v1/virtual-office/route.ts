import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { loadOfficeSnapshot } from '@/services/virtual-office/floor-store'
import { ensureOfficeGraph, readOfficeGraph } from '@/services/virtual-office/office-node-engine'

// GET /api/v1/virtual-office — the whole office snapshot: rooms, desks,
// AI Employees, archive stations, runs, activity, the Node Studio graph,
// controls, counters and guardrail warnings. Seeds the pre-built floor
// (and the default graph) on first load.
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    try {
      // The graph seeds after the floor; a missing 0186 degrades to an
      // empty graph instead of failing the whole snapshot.
      try {
        await ensureOfficeGraph(ctx.orgId)
      } catch {
        // Migration 0186 not applied yet — the snapshot still renders.
      }
      const { snapshot, floorIssue } = await loadOfficeSnapshot(ctx.orgId, ctx.userId)
      const graph = await readOfficeGraph(ctx.orgId)
      return ok({ ...snapshot, nodes: graph.nodes, connections: graph.connections, agentDesksIssue: floorIssue })
    } catch {
      return serverError('Failed to load the office floor')
    }
  },
})
