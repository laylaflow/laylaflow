import { NextRequest, NextResponse } from 'next/server'
import { rateLimitSubject } from '@/lib/rate-limit-subject'
import { readBoundedRequestJson } from '@/services/http-utils'
import { CHAT_LIMITS } from '@/lib/chat-trigger'
import { getChatReply, getPublicChat, sendChatMessage } from '@/services/chat-handler'

// Public on purpose: anyone with the link can chat. Visitors only ever get the chosen reply step's text.
const PATH_PATTERN = /^[a-zA-Z0-9_-]{1,200}$/
const NO_STORE = { 'Cache-Control': 'no-store' }
const NOT_AVAILABLE = { success: false, message: 'This chat is not available' }

type Ctx = { params: Promise<{ path: string }> }

/** GET /api/chat/{path} gives the chat's look; GET /api/chat/{path}?run=exec-... gives the reply to one message. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params
  if (!PATH_PATTERN.test(path)) return NextResponse.json(NOT_AVAILABLE, { status: 404, headers: NO_STORE })
  const run = req.nextUrl.searchParams.get('run')
  if (run) {
    const reply = await getChatReply(path, rateLimitSubject(req.headers, path).key, run)
    if (!reply.ok) return NextResponse.json({ success: false, message: reply.message }, { status: reply.status, headers: NO_STORE })
    return NextResponse.json({ success: true, done: reply.done, ...(reply.done ? { reply: reply.reply } : {}) }, { headers: NO_STORE })
  }
  const result = await getPublicChat(path)
  if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status, headers: NO_STORE })
  return NextResponse.json({ success: true, chat: result.chat }, { headers: NO_STORE })
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params
  if (!PATH_PATTERN.test(path)) return NextResponse.json(NOT_AVAILABLE, { status: 404, headers: NO_STORE })
  let body: unknown
  try {
    body = await readBoundedRequestJson(req, CHAT_LIMITS.bodyMaxBytes)
  } catch (err) {
    const tooLarge = err instanceof Error && err.message.includes('size limit')
    return NextResponse.json({ success: false, message: tooLarge ? 'Message is too large' : 'Invalid message' }, { status: tooLarge ? 413 : 400, headers: NO_STORE })
  }
  const result = await sendChatMessage(path, rateLimitSubject(req.headers, path).key, body)
  return NextResponse.json(
    result.ok ? { success: true, runId: result.runId } : { success: false, message: result.message },
    { status: result.status, headers: NO_STORE },
  )
}
