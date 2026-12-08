import { NextRequest, NextResponse } from 'next/server'
import { readBoundedRequestJson } from '@/services/http-utils'
import { FORM_CODE_PATTERN } from '@/services/virtual-office/office-form-rules'
import { findPublicForm, submitOfficeForm } from '@/services/virtual-office/office-intake-form'
import { limitIntakeClient } from '@/services/virtual-office/office-intake-limits'

// Public on purpose: anyone with the link can load and send the office form. It answers the same "not available"
// for a wrong code, a form that is off and an office that does not exist, so links cannot be probed.
const NO_STORE = { 'Cache-Control': 'no-store' }
const MAX_BODY_BYTES = 16 * 1024
type Ctx = { params: Promise<{ code: string }> }

const notAvailable = () => NextResponse.json({ success: false, message: 'This form is not available.' }, { status: 404, headers: NO_STORE })

export async function GET(req: NextRequest, ctx: Ctx) {
  const { code } = await ctx.params
  if (!FORM_CODE_PATTERN.test(code)) return notAvailable()
  const limited = await limitIntakeClient(req.headers, `form:${code}`)
  if (limited) return limited
  const form = await findPublicForm(code)
  if (!form) return notAvailable()
  return NextResponse.json({ success: true, form: { title: form.title, intro: form.intro } }, { headers: NO_STORE })
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { code } = await ctx.params
  if (!FORM_CODE_PATTERN.test(code)) return notAvailable()
  // The caller's address is limited before the body is read.
  const limited = await limitIntakeClient(req.headers, `form:${code}`)
  if (limited) return limited
  let body: unknown
  try {
    body = await readBoundedRequestJson(req, MAX_BODY_BYTES)
  } catch (error) {
    const tooLarge = error instanceof Error && error.message.includes('size limit')
    return NextResponse.json({ success: false, message: tooLarge ? 'Your message is too large.' : 'Invalid submission.' }, { status: tooLarge ? 413 : 400, headers: NO_STORE })
  }
  const answer = await submitOfficeForm(code, body)
  if (answer instanceof Response) return answer
  return NextResponse.json(answer.body, { status: answer.status, headers: NO_STORE })
}
