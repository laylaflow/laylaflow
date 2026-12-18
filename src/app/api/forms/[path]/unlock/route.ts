import { NextRequest, NextResponse } from 'next/server'
import { rateLimitSubject } from '@/lib/rate-limit-subject'
import { readBoundedRequestJson } from '@/services/http-utils'
import { formUnlockCookieName, FORM_UNLOCK_TTL_MS } from '@/lib/form-passcode'
import { unlockForm } from '@/services/form-handler'

const PATH_PATTERN = /^[a-zA-Z0-9_-]{1,200}$/
const NO_STORE = { 'Cache-Control': 'no-store' }
const SMALL_BODY_BYTES = 1024

type Ctx = { params: Promise<{ path: string }> }

// POST /api/forms/[path]/unlock { passcode } — on success sets a 24-hour, HttpOnly, signed cookie for this form only.
export async function POST(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params
  if (!PATH_PATTERN.test(path)) return NextResponse.json({ success: false, message: 'This form is not available' }, { status: 404, headers: NO_STORE })
  let body: unknown
  try {
    body = await readBoundedRequestJson(req, SMALL_BODY_BYTES)
  } catch {
    return NextResponse.json({ success: false, message: 'Invalid request' }, { status: 400, headers: NO_STORE })
  }
  const passcode = body && typeof body === 'object' ? (body as Record<string, unknown>).passcode : undefined
  const result = await unlockForm(path, rateLimitSubject(req.headers, path).key, passcode)
  if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status, headers: NO_STORE })
  const response = NextResponse.json({ success: true, message: result.message }, { headers: NO_STORE })
  if (result.unlockToken) {
    response.cookies.set(formUnlockCookieName(path), result.unlockToken, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: Math.floor(FORM_UNLOCK_TTL_MS / 1000),
    })
  }
  return response
}
