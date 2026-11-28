import { createHandlers, ok, requireOrgRole } from '@/lib/api-handler'
import { getEncryptionStatus } from '@/services/data-encryption'

/**
 * GET /api/v1/encryption/status
 *
 * Returns the encryption-at-rest status of all sensitive database
 * columns. Used by admins to verify which columns are encrypted and
 * which are still plaintext (pending migration).
 *
 * AUDIT fix (L-3): restrict to owner/admin — the response enumerates
 * the platform's sensitive-column inventory, which is not member-level
 * information.
 *
 * Strictly additive: a new route. No existing route is modified.
 */

const handlers = createHandlers({
  async GET(_req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const status = getEncryptionStatus()
    return ok(status)
  },
})

export const { GET } = handlers
