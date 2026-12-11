/**
 * SCIM 2.0 endpoint: /api/scim/v2/Users, /ServiceProviderConfig, /ResourceTypes, /Schemas.
 * Authenticated with an organization's SCIM token (see services/scim.ts), not a user session, so it is
 * on the public allowlist in scripts/check-route-guards.mjs. All logic and limits live in the handler.
 */
import type { NextRequest } from 'next/server'
import { handleScimRequest, scimError } from '@/services/scim'
import { createSupabaseScimStore } from '@/services/scim-store'

export const dynamic = 'force-dynamic'

function baseUrl(req: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '')
  return configured || new URL(req.url).origin
}

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await ctx.params
  if (!Array.isArray(path) || path.length > 2) return scimError(404, 'Not found')
  return handleScimRequest(req, path.map(decodeURIComponent), { store: createSupabaseScimStore(), baseUrl: baseUrl(req) })
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE }
