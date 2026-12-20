import { NextRequest, NextResponse } from 'next/server'
import { rateLimitSubject } from '@/lib/rate-limit-subject'
import { readBoundedRequestJson } from '@/services/http-utils'
import { FORM_LIMITS } from '@/lib/form-trigger'
import { checkFormRateLimits, getPublicForm, submitForm, type UploadedFile } from '@/services/form-handler'
import { formUnlockCookieName } from '@/lib/form-passcode'

/** Read a request body as bytes, refusing anything over the cap before it is all in memory. */
async function readBoundedBytes(req: NextRequest, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get('content-length') || '0')
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('size limit')
  if (!req.body) throw new Error('empty')
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) { await reader.cancel().catch(() => undefined); throw new Error('size limit') }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.byteLength }
  return out
}

// Public on purpose: anyone with the link can load and submit the form.
const PATH_PATTERN = /^[a-zA-Z0-9_-]{1,200}$/
const NO_STORE = { 'Cache-Control': 'no-store' }

type Ctx = { params: Promise<{ path: string }> }

export async function GET(_req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params
  if (!PATH_PATTERN.test(path)) return NextResponse.json({ success: false, message: 'This form is not available' }, { status: 404, headers: NO_STORE })
  const result = await getPublicForm(path, _req.cookies.get(formUnlockCookieName(path))?.value)
  if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status, headers: NO_STORE })
  return NextResponse.json({ success: true, form: result.form }, { headers: NO_STORE })
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params
  if (!PATH_PATTERN.test(path)) return NextResponse.json({ success: false, message: 'This form is not available' }, { status: 404, headers: NO_STORE })
  let body: unknown
  const uploads: Record<string, UploadedFile> = {}
  // Unresolved client address: one per-IP bucket per form instead of one shared by every form.
  const subject = rateLimitSubject(req.headers, path).key
  const isMultipart = (req.headers.get('content-type') || '').toLowerCase().startsWith('multipart/form-data')
  // An upload is up to 5 MB, so the limits are applied before any of it is read into memory.
  if (isMultipart) {
    const refused = await checkFormRateLimits(path, subject, true)
    if (refused) return NextResponse.json({ success: false, message: refused.message }, { status: refused.status, headers: NO_STORE })
  }
  try {
    if (isMultipart) {
      const bytes = await readBoundedBytes(req, FORM_LIMITS.uploadBodyMaxBytes)
      const form = await new Response(bytes as unknown as BodyInit, { headers: { 'content-type': req.headers.get('content-type')! } }).formData()
      const rawValues = form.get('values')
      const rawWebsite = form.get('website')
      // Text parts are plain strings only, and as small as a form without uploads.
      if ((rawValues !== null && typeof rawValues !== 'string') || (rawValues && rawValues.length > FORM_LIMITS.bodyMaxBytes)) throw new Error('bad values')
      let values: unknown = {}
      try { values = JSON.parse(rawValues ?? '{}') } catch { throw new Error('bad values') }
      body = { values, website: typeof rawWebsite === 'string' ? rawWebsite : '' }
      for (const [name, entry] of form.entries()) {
        if (typeof entry === 'string' || name === 'values' || name === 'website') continue
        if (Object.keys(uploads).length >= FORM_LIMITS.maxFileFields) throw new Error('too many files')
        const file = entry as unknown as { name: string; arrayBuffer(): Promise<ArrayBuffer> }
        uploads[name] = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }
      }
    } else {
      body = await readBoundedRequestJson(req, FORM_LIMITS.bodyMaxBytes)
    }
  } catch (err) {
    const tooLarge = err instanceof Error && err.message.includes('size limit')
    return NextResponse.json({ success: false, message: tooLarge ? 'Submission is too large' : 'Invalid submission' }, { status: tooLarge ? 413 : 400, headers: NO_STORE })
  }
  const result = await submitForm(path, subject, body, uploads, isMultipart, req.cookies.get(formUnlockCookieName(path))?.value)
  return NextResponse.json(
    result.ok ? { success: true, message: result.message } : { success: false, message: result.message, errors: result.errors },
    { status: result.status, headers: NO_STORE },
  )
}
