import { createHandlers, ok, serverError, getOrgProjectIds, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { getAllCircuitBreakerStats } from '@/services/circuit-breaker'
import { buildConnectorHealth, type ContractSnapshot, type CredentialHealthInput } from '@/services/connector-health'
import snapshot from '@/services/connector-contract-snapshot.json'

/**
 * GET /api/v1/integrations/health
 *
 * Verification status of the priority connectors plus the health of this organization's own credentials.
 * The contract results come from a committed snapshot (the checks replace global fetch while they run, so they
 * are never run inside the server). No credential value, token or raw provider error is returned: only a fixed
 * vocabulary of problems. Owner/admin only, because it maps which accounts are failing.
 */
const handlers = createHandlers({
  async GET(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const log = requestLogger(req, ctx)

    const projectIds = await getOrgProjectIds(ctx.orgId)
    let credentials: CredentialHealthInput[] = []
    if (projectIds.length > 0) {
      const { data, error } = await supabaseAdmin
        .from(TABLES.credentials)
        .select('id, integration_id, name, is_valid, last_tested_at, last_error, token_expires_at, token_refresh_error')
        .in('project_id', projectIds)
        .limit(1000)
      if (error) {
        log.error({ error }, 'Failed to load credentials for connector health')
        return serverError('Failed to load connector health')
      }
      credentials = (data || []) as CredentialHealthInput[]
    }

    const recentFailures: Record<string, number> = {}
    for (const [key, stat] of Object.entries(getAllCircuitBreakerStats())) {
      const integration = key.split('.')[0]
      recentFailures[integration] = (recentFailures[integration] ?? 0) + stat.failures
    }

    const connectors = buildConnectorHealth({ snapshot: snapshot as ContractSnapshot, credentials, recentFailures })
    return ok({ connectors, contractCheckedAt: (snapshot as ContractSnapshot).generatedAt })
  },
})

export const { GET } = handlers
