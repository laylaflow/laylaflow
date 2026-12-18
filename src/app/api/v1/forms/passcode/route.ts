import { badRequest, createHandlers, ok, requireOrgRole, notFound, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { passcodeProblem } from '@/lib/form-passcode'
import { loadFormPasscode, setFormPasscode } from '@/services/form-passcodes'

// Looks up the active webhook for this path inside the caller's organization. Returns null otherwise.
async function formWebhookForOrg(path: string, orgId: string): Promise<{ id: string } | null> {
  const { data } = await supabaseAdmin
    .from(TABLES.webhooks)
    .select('id, is_active, projects!inner(org_id)')
    .eq('path', path)
    .eq('is_active', true)
    .eq('projects.org_id', orgId)
    .maybeSingle()
  const row = data as Record<string, unknown> | null
  return row ? { id: String(row.id) } : null
}

function cleanPath(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export const { GET, PUT } = createHandlers({
  // GET ?path=... — whether a passcode is set. The passcode itself is never returned.
  async GET(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const path = cleanPath(new URL(req.url).searchParams.get('path'))
    if (!path) return badRequest('path is required')
    const webhook = await formWebhookForOrg(path, ctx.orgId)
    if (!webhook) return notFound('Form not found')
    const { data, error } = await loadFormPasscode(webhook.id)
    if (error) return serverError('Could not load the passcode status')
    return ok({ configured: data !== null })
  },

  // PUT { path, passcode } — set or rotate the passcode. passcode: null removes it. Rotating ends earlier unlocks.
  async PUT(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid JSON body')
    const input = body as Record<string, unknown>
    const path = cleanPath(input.path)
    if (!path) return badRequest('path is required')
    const passcode = input.passcode === null ? null : input.passcode
    if (passcode !== null) {
      const problem = passcodeProblem(passcode)
      if (problem) return badRequest(problem)
    }
    const webhook = await formWebhookForOrg(path, ctx.orgId)
    if (!webhook) return notFound('Form not found')
    try {
      await setFormPasscode(webhook.id, passcode as string | null)
    } catch {
      return serverError('Could not save the passcode')
    }
    return ok({ configured: passcode !== null })
  },
})
