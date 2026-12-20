import { badRequest, createHandlers, ok, requireOrgRole, notFound, serverError } from '@/lib/api-handler'
import { getFormPasscodeStatusForOrg, setFormPasscodeForOrg, type PasscodeAdminResult } from '@/services/form-passcodes'

function cleanPath(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function respond(result: PasscodeAdminResult) {
  if (result.ok) return ok({ configured: result.configured })
  if (result.status === 404) return notFound(result.message)
  if (result.status === 400) return badRequest(result.message)
  return serverError(result.message)
}

export const { GET, PUT } = createHandlers({
  // GET ?path=... — whether a passcode is set. The passcode itself is never returned.
  async GET(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const path = cleanPath(new URL(req.url).searchParams.get('path'))
    if (!path) return badRequest('path is required')
    return respond(await getFormPasscodeStatusForOrg(ctx.orgId, path))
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
    return respond(await setFormPasscodeForOrg(ctx.orgId, path, passcode))
  },
})
