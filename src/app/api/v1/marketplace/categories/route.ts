import { createHandlers, ok } from '@/lib/api-handler'
import { getMarketplaceCategories } from '@/services/marketplace-service'

/**
 * GET /api/v1/marketplace/categories
 *
 * Returns all marketplace categories that have at least one published
 * listing. Used by the UI to render category tabs.
 */

const handlers = createHandlers({
  async GET() {
    const categories = await getMarketplaceCategories()
    return ok({ categories })
  },
})

export const { GET } = handlers
