import { NextResponse } from 'next/server'
import { createHandlers, ok, notFound, serverError } from '@/lib/api-handler'
import { getEffectivePlan } from '@/lib/plan-limits'
import { resolveBuiltinTemplate } from '@/services/builtin-templates'

/**
 * The steps of one built-in template. Premium templates are only sent when the
 * caller's organization is on a plan that includes them (or the template is one
 * of the free premium ones). The plan is read here, never taken from the client.
 */
export const { GET } = createHandlers({
  async GET(_req, ctx, params) {
    let plan: string
    try { plan = (await getEffectivePlan(ctx.orgId)).plan } catch { return serverError('Could not check your plan') }
    const result = resolveBuiltinTemplate(params.id, plan)
    if (result.kind === 'not_found') return notFound('Template not found')
    if (result.kind === 'upgrade_required') {
      return NextResponse.json(
        { success: false, error: `"${result.name}" is a premium template. Upgrade your plan to use it.`, code: 'UPGRADE_REQUIRED' },
        { status: 403 },
      )
    }
    return ok(result.template)
  },
})
