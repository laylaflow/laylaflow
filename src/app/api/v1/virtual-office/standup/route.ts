import { createHandlers, ok, serverError, requireOrgRole } from '@/lib/api-handler'
import { buildStandupDigest } from '@/services/office-standup-digest'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/virtual-office/standup
 *
 * Returns the end-of-day standup digest for the org — a plain-English
 * summary of what the office accomplished today. The UI renders this
 * as a formatted card; a scheduled workflow can also send it via
 * Slack/WhatsApp/Email using the existing notification nodes.
 *
 * Owner/admin only — the digest reveals org-level agent activity.
 */
const handlers = createHandlers({
  async GET(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)

    const digest = await buildStandupDigest(ctx.orgId)
    if (!digest) return serverError('Failed to build the standup digest')

    log.info({ orgId: ctx.orgId, runs: digest.agentRunsTotal }, 'Standup digest generated')
    return ok(digest)
  },
})

export const { GET } = handlers
