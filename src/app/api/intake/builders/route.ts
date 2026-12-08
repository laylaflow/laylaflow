import { NextRequest, NextResponse } from 'next/server'
import logger from '@/lib/logger'
import { rateLimitSubject } from '@/lib/rate-limit-subject'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'

// Public on purpose: the builder-program intake on /builders. Same safety
// posture as the public form ingress: honeypot field, per-IP fail-closed rate
// limit, bounded JSON body, and a service-role-only insert into the waitlist.
const NO_STORE = { 'Cache-Control': 'no-store' }
const BUILD_FIRST = ['Paid Workflow Template / AI Employee Pack', 'Custom App Integration / MCP Server', 'Both'] as const
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const URL_PATTERN = /^https?:\/\/\S+\.\S+/i

function field(input: Record<string, unknown>, name: string, max: number): string {
  const v = input[name]
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

export async function POST(req: NextRequest) {
  try {
    const subject = rateLimitSubject(req.headers, 'builder-intake')
    const limit = await checkRateLimit(`intake:builders:${subject.key}`, 5, 60_000)
    if (!limit.allowed) {
      return NextResponse.json(
        { success: false, message: 'Too many submissions. Please try again in a minute.' },
        { status: 429, headers: NO_STORE },
      )
    }
  } catch (err) {
    logger.error({ err }, 'Builder intake rate limiter unavailable')
    return NextResponse.json({ success: false, message: 'The form is temporarily unavailable' }, { status: 503, headers: NO_STORE })
  }

  let body: Record<string, unknown>
  try {
    body = await readBoundedRequestJson(req, 8 * 1024)
  } catch {
    return NextResponse.json({ success: false, message: 'Invalid submission' }, { status: 400, headers: NO_STORE })
  }
  const input = body.values && typeof body.values === 'object' && !Array.isArray(body.values)
    ? body.values as Record<string, unknown>
    : {}
  // Honeypot: real visitors never see the field. Answer as if it worked so bots learn nothing.
  if (typeof body.website === 'string' && body.website.trim() !== '') {
    return NextResponse.json({ success: true, message: 'Thanks, you are on the list.' }, { headers: NO_STORE })
  }

  const fullName = field(input, 'fullName', 120)
  const email = field(input, 'email', 200)
  const portfolioUrl = field(input, 'portfolioUrl', 300)
  const buildFirst = field(input, 'buildFirst', 120)
  const pitch = field(input, 'pitch', 500)

  const errors: Record<string, string> = {}
  if (!fullName) errors.fullName = 'Tell us your name'
  if (!email) errors.email = 'Your email is required'
  else if (!EMAIL_PATTERN.test(email)) errors.email = 'Enter a valid email address'
  if (!portfolioUrl) errors.portfolioUrl = 'A GitHub, LinkedIn or portfolio link is required'
  else if (!URL_PATTERN.test(portfolioUrl)) errors.portfolioUrl = 'Enter a full URL starting with https://'
  if (!buildFirst) errors.buildFirst = 'Choose what you want to build first'
  else if (!(BUILD_FIRST as readonly string[]).includes(buildFirst)) errors.buildFirst = 'Choose one of the listed options'
  if (Object.keys(errors).length > 0) {
    return NextResponse.json(
      { success: false, message: 'Please fix the highlighted fields', errors },
      { status: 422, headers: NO_STORE },
    )
  }

  const { error } = await supabaseAdmin.from(TABLES.builder_waitlist).insert({
    full_name: fullName,
    email,
    portfolio_url: portfolioUrl,
    build_first: buildFirst,
    pitch,
  })
  if (error) {
    // One application per email: a repeat visit is a success, not an error.
    if (error.code === '23505') {
      return NextResponse.json({ success: true, message: 'You are already on the waitlist. We will be in touch.' }, { headers: NO_STORE })
    }
    logger.error({ error }, 'Builder waitlist insert failed')
    return NextResponse.json({ success: false, message: 'Could not save your application. Please try again.' }, { status: 500, headers: NO_STORE })
  }
  return NextResponse.json(
    { success: true, message: 'Application received. Every profile is reviewed by hand and answered by email.' },
    { headers: NO_STORE },
  )
}
