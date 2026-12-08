import { createHandlers, ok } from '@/lib/api-handler'
import { isPlatformOperator } from '@/lib/operator'

/** Tells the app whether to show the operator screens. Anyone signed in may ask; the answer is only yes or no. */
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    return ok({ operator: isPlatformOperator(ctx.email) })
  },
})
