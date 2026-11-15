import { createHandlers, ok } from '@/lib/api-handler'
import { getEncryptionStatus } from '@/services/data-encryption'

/**
 * GET /api/v1/encryption/status
 *
 * Returns the encryption-at-rest status of all sensitive database
 * columns. Used by admins to verify which columns are encrypted and
 * which are still plaintext (pending migration).
 *
 * Strictly additive: a new route. No existing route is modified.
 */

const handlers = createHandlers({
  async GET() {
    const status = getEncryptionStatus()
    return ok(status)
  },
})

export const { GET } = handlers
