// An office's WhatsApp address: /api/webhooks/office/whatsapp/<private code>. The code identifies the office, and every
// delivery must carry a valid Meta signature made with that office's own app secret.
import { NextRequest, NextResponse } from 'next/server'
import { readRawBodyWithLimit } from '@/services/http-utils'
import { limitIntakeClient } from '@/services/virtual-office/office-intake-limits'
import { answerWhatsappHandshake, receiveWhatsapp } from '@/services/virtual-office/office-whatsapp'

const MAX_BODY_BYTES = 256 * 1024
const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const limited = await limitIntakeClient(req.headers, `whatsapp:${code.slice(0, 8)}`)
  if (limited) return limited
  const challenge = await answerWhatsappHandshake(code, new URL(req.url).searchParams)
  if (challenge === null) return NextResponse.json({ success: false, message: 'Verification failed.' }, { status: 403, headers: NO_STORE })
  return new NextResponse(challenge, { status: 200, headers: { 'Content-Type': 'text/plain', ...NO_STORE } })
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const limited = await limitIntakeClient(req.headers, `whatsapp:${code.slice(0, 8)}`)
  if (limited) return limited
  let raw: string
  try {
    raw = await readRawBodyWithLimit(req, MAX_BODY_BYTES)
  } catch {
    return NextResponse.json({ success: false, message: 'Payload too large.' }, { status: 413, headers: NO_STORE })
  }
  try {
    const answer = await receiveWhatsapp(code, raw, req.headers.get('x-hub-signature-256'))
    if (answer instanceof Response) return answer
    return NextResponse.json(answer.body, { status: answer.status, headers: NO_STORE })
  } catch {
    return NextResponse.json({ success: false, message: 'Temporarily unavailable.' }, { status: 503, headers: NO_STORE })
  }
}
