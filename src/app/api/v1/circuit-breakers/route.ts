import { createHandlers, ok, requireOrgRole } from '@/lib/api-handler'
import { getAllCircuitBreakerStats } from '@/services/circuit-breaker'

/**
 * GET /api/v1/circuit-breakers
 *
 * Returns the current state of all circuit breakers (CLOSED / OPEN /
 * HALF_OPEN). Used by the canvas overlay to show a ⚡ badge on nodes
 * whose integration has tripped the breaker.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * The circuit breaker state is per-process (in-memory), so this
 * endpoint reflects the state of the API server process, not the
 * worker process. For multi-process setups, the canvas overlay
 * would need to poll both — but for the common single-process or
 * single-replica case, this is sufficient.
 *
 * AUDIT fix (L-3): breaker keys are integration identities and the state is
 * deployment-wide, not org-scoped. Restrict to owner/admin so a plain member
 * cannot map which integrations are failing across the deployment.
 */

const handlers = createHandlers({
  async GET(_req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const stats = getAllCircuitBreakerStats()
    // Filter to only OPEN and HALF_OPEN (CLOSED = normal, no badge).
    const openBreakers: Record<string, { state: string; failures: number; lastFailure: string | null; openedAt: string | null }> = {}
    for (const [key, stat] of Object.entries(stats)) {
      if (stat.state !== 'CLOSED') {
        openBreakers[key] = {
          state: stat.state,
          failures: stat.failures,
          lastFailure: stat.lastFailure,
          openedAt: stat.openedAt,
        }
      }
    }
    return ok({ breakers: openBreakers, total: Object.keys(stats).length })
  },
})

export const { GET } = handlers
