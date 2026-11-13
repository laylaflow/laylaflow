import { NextResponse } from 'next/server'
import { createHandlers, ok, notFound, serverError, safeSingle } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { resolveBuiltinTemplate } from '@/services/builtin-templates'

/**
 * The steps of one built-in template. Premium templates are only sent when the
 * caller's organization is on a plan that includes them (or the template is one
 * of the free premium ones). The plan is read here, never taken from the client.
 */
export const { GET } = createHandlers({
  async GET(_req, ctx, params) {
    const { data, error } = await safeSingle<{ plan: string }>(
      supabaseAdmin.from(TABLES.organizations).select('plan').eq('id', ctx.orgId),
    )
    if (error) return serverError('Could not check your plan')
    const result = resolveBuiltinTemplate(params.id, data?.plan)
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
