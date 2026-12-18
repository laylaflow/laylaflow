import { createHandlers, ok, badRequest, requireOrgRole } from '@/lib/api-handler'
import { getFeatureFlags, setFeatureFlags, FEATURE_FLAGS, DEFAULT_FLAGS } from '@/lib/feature-flags'
import { resolveActiveTripsForOrg } from '@/services/guardian-kill-switch'
import { requestLogger } from '@/lib/logger'

/**
 * GET  /api/v1/feature-flags — returns the org's feature flags
 * POST /api/v1/feature-flags — updates feature flags (owner/admin only)
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * POST body:
 *   { flags: { "flag_name": true/false, ... } }
 *
 * Only flags listed in FEATURE_FLAGS can be set. Unknown flag names
 * in the request body are silently ignored (not stored).
 */

// Allowlist pattern copied from organizations/members/route.ts: only the
// service's own known-safe messages reach the client; any other error
// (unexpected DB failure, driver detail) becomes a generic refusal.
const SAFE_FLAG_ERROR_MESSAGES = new Set([
  'Could not read org settings',
  'Could not update feature flags',
])

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const flags = await getFeatureFlags(ctx.orgId)
    log.info({ orgId: ctx.orgId }, 'Fetched feature flags')
    return ok({ flags, defaults: DEFAULT_FLAGS, available: FEATURE_FLAGS })
  },

  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: Record<string, unknown>
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }

    const flagsRaw = body.flags
    if (!flagsRaw || typeof flagsRaw !== 'object' || Array.isArray(flagsRaw)) {
      return badRequest('Body must include a "flags" object')
    }

    // Filter to only known flag names.
    const knownFlagNames = new Set<string>(Object.values(FEATURE_FLAGS))
    const overrides: Record<string, boolean> = {}
    for (const [key, value] of Object.entries(flagsRaw as Record<string, unknown>)) {
      if (knownFlagNames.has(key) && typeof value === 'boolean') {
        overrides[key] = value
      }
    }

    if (Object.keys(overrides).length === 0) {
      return badRequest('No valid feature flags in the request')
    }

    try {
      await setFeatureFlags(ctx.orgId, overrides)
      if (overrides.execution_enabled === true) {
        // Manual re-enable wins over the guardian: resolve any active
        // kill-switch trips so the audit trail records who unpaused the org.
        try {
          await resolveActiveTripsForOrg(ctx.orgId, ctx.userId)
        } catch (tripError) {
          log.warn({ orgId: ctx.orgId, error: tripError }, 'Feature flags re-enabled but guardian trip resolution failed')
        }
      }
      log.info({ orgId: ctx.orgId, overrides }, 'Updated feature flags')
      const flags = await getFeatureFlags(ctx.orgId)
      return ok({ flags })
    } catch (error) {
      log.error({ error, orgId: ctx.orgId }, 'Failed to update feature flags')
      const message = error instanceof Error ? error.message : ''
      return badRequest(SAFE_FLAG_ERROR_MESSAGES.has(message) ? message : 'Could not update feature flags')
    }
  },
})

export const { GET, POST } = handlers
