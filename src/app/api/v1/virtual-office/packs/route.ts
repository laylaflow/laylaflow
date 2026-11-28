import { createHandlers, ok, badRequest } from '@/lib/api-handler'
import { listOfficePacks } from '@/services/office-packs'

/**
 * GET /api/v1/virtual-office/packs
 *
 * Returns the available starter office packs for 1-click onboarding.
 * Any authenticated member can browse the packs.
 */
const handlers = createHandlers({
  async GET() {
    const packs = listOfficePacks()
    return ok({ packs })
  },
})

export const { GET } = handlers
