import { NextRequest, NextResponse } from 'next/server'
import logger from '@/lib/logger'
import { rateLimitSubject } from '@/lib/rate-limit-subject'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'

// Public on purpose: the partner and investor intake on /invest. Same safety
// posture as the public form ingress: honeypot field, per-IP fail-closed rate
// limit, bounded JSON body, and a service-role-only insert into the pipeline.
const NO_STORE = { 'Cache-Control': 'no-store' }
const COLLABORATION = ['Angel / Starter Funding', 'Infrastructure / Cloud Credits Partner', 'Enterprise Pilot / Custom Deployment', 'Strategic Partnership'] as const
const TICKET_SCOPE = ['Under $2,500', '$2,500-$10,000', '$10,000+', 'Technical / Infrastructure Support'] as const
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function field(input: Record<string, unknown>, name: string, max: number): string {
  const v = input[name]
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

export async function POST(req: NextRequest) {
  try {
    const subject = rateLimitSubject(req.headers, 'investor-intake')
    const limit = await checkRateLimit(`intake:invest:${subject.key}`, 5, 60_000)
    if (!limit.allowed) {
      return NextResponse.json(
        { success: false, message: 'Too many submissions. Please try again in a minute.' },
        { status: 429, headers: NO_STORE },
      )
    }
  } catch (err) {
    logger.error({ err }, 'Investor intake rate limiter unavailable')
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
    return NextResponse.json({ success: true, message: 'Thanks, we received your enquiry.' }, { headers: NO_STORE })
  }

  const nameOrg = field(input, 'nameOrg', 160)
  const email = field(input, 'email', 200)
  const collaboration = field(input, 'collaboration', 80)
  const ticketScope = field(input, 'ticketScope', 80)
  const message = field(input, 'message', 1000)

  const errors: Record<string, string> = {}
  if (!nameOrg) errors.nameOrg = 'Tell us who you are'
  if (!email) errors.email = 'Your work email is required'
  else if (!EMAIL_PATTERN.test(email)) errors.email = 'Enter a valid email address'
  if (!collaboration) errors.collaboration = 'Choose how you would like to collaborate'
  else if (!(COLLABORATION as readonly string[]).includes(collaboration)) errors.collaboration = 'Choose one of the listed options'
  if (ticketScope && !(TICKET_SCOPE as readonly string[]).includes(ticketScope)) errors.ticketScope = 'Choose one of the listed options, or leave it empty'
  if (Object.keys(errors).length > 0) {
    return NextResponse.json(
      { success: false, message: 'Please fix the highlighted fields', errors },
      { status: 422, headers: NO_STORE },
    )
  }

  const { error } = await supabaseAdmin.from(TABLES.investor_pipeline).insert({
    name_org: nameOrg,
    email,
    collaboration,
    ticket_scope: ticketScope,
    message,
  })
  if (error) {
    logger.error({ error }, 'Investor pipeline insert failed')
    return NextResponse.json({ success: false, message: 'Could not save your enquiry. Please try again.' }, { status: 500, headers: NO_STORE })
  }
  return NextResponse.json(
    { success: true, message: 'Enquiry received. A founder reviews every message and replies personally.' },
    { headers: NO_STORE },
  )
}
