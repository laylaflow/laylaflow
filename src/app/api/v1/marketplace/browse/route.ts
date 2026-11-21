import { createHandlers, ok } from '@/lib/api-handler'
import { browseMarketplace } from '@/services/marketplace-service'
import { boundedInt } from '@/lib/postgrest-search'

/**
 * GET /api/v1/marketplace/browse
 *
 * Browse published marketplace listings. Supports category filter and
 * search via query params: ?category=X&search=Y&limit=Z&offset=W
 *
 * Strictly additive: a new route. No existing route is modified.
 */

const handlers = createHandlers({
  async GET(req, _ctx) {
    const url = new URL(req.url)
    const category = url.searchParams.get('category') ?? undefined
    const search = url.searchParams.get('search') ?? undefined
    const limit = boundedInt(url.searchParams.get('limit'), 50, 1, 100)
    const offset = boundedInt(url.searchParams.get('offset'), 0, 0, 100000)

    const result = await browseMarketplace({ category, search, limit, offset })
    return ok(result)
  },
})

export const { GET } = handlers
