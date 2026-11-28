import { NextRequest, NextResponse } from 'next/server'
import { rateLimitSubject } from '@/lib/rate-limit-subject'
import { readBoundedRequestJson } from '@/services/http-utils'
import { FORM_LIMITS } from '@/lib/form-trigger'
import { getPublicForm, submitForm } from '@/services/form-handler'

// Public on purpose: anyone with the link can load and submit the form.
const PATH_PATTERN = /^[a-zA-Z0-9_-]{1,200}$/
const NO_STORE = { 'Cache-Control': 'no-store' }

type Ctx = { params: Promise<{ path: string }> }

export async function GET(_req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params
  if (!PATH_PATTERN.test(path)) return NextResponse.json({ success: false, message: 'This form is not available' }, { status: 404, headers: NO_STORE })
  const result = await getPublicForm(path)
  if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status, headers: NO_STORE })
  return NextResponse.json({ success: true, form: result.form }, { headers: NO_STORE })
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params
  if (!PATH_PATTERN.test(path)) return NextResponse.json({ success: false, message: 'This form is not available' }, { status: 404, headers: NO_STORE })
  let body: unknown
  try {
    body = await readBoundedRequestJson(req, FORM_LIMITS.bodyMaxBytes)
  } catch (err) {
    const tooLarge = err instanceof Error && err.message.includes('size limit')
    return NextResponse.json({ success: false, message: tooLarge ? 'Submission is too large' : 'Invalid submission' }, { status: tooLarge ? 413 : 400, headers: NO_STORE })
  }
  // Unresolved client address: one per-IP bucket per form instead of one shared by every form.
  const result = await submitForm(path, rateLimitSubject(req.headers, path).key, body)
  return NextResponse.json(
    result.ok ? { success: true, message: result.message } : { success: false, message: result.message, errors: result.errors },
    { status: result.status, headers: NO_STORE },
  )
}
