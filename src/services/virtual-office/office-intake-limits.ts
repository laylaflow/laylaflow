// ===== Virtual Office — how much one sender may send into an office =====
//
// The office intake address is open to anyone who holds the private URL, and the office email address to anyone who
// can send mail. Each request costs database work before a run is even considered, so there are three limits:
//   per client address   the caller flooding the address
//   per office           everything arriving at one office, whoever sends it
//   per email sender     one mailbox flooding the office
// A limit answers "too many requests" with the seconds to wait. If the limiter itself is down, nothing is let in.

import { createHash } from 'node:crypto'
import logger from '@/lib/logger'
import { checkRateLimit } from '@/services/rate-limiter'
import { rateLimitSubject, UNRESOLVED_CLIENT_CEILING_PER_MIN } from '@/lib/rate-limit-subject'

export const INTAKE_PER_CLIENT_PER_MIN = 120
export const INTAKE_PER_OFFICE_PER_MIN = 600
export const EMAIL_PER_SENDER_PER_HOUR = 30
const MINUTE = 60_000
const HOUR = 60 * MINUTE

type Row = Record<string, unknown>

function tooMany(resetAt: number): Response {
  const retryAfter = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))
  return Response.json({ success: false, error: `Too many requests. Try again in ${retryAfter} second${retryAfter === 1 ? '' : 's'}.` }, { status: 429, headers: { 'Retry-After': String(retryAfter) } })
}

function unavailable(error: unknown): Response {
  logger.error({ error: error instanceof Error ? error.message : 'unknown' }, 'Office intake rate limiter unavailable')
  return Response.json({ success: false, error: 'The office intake is temporarily unavailable. Try again in a moment.' }, { status: 503 })
}

/** One mailbox, whatever its case or spacing, as a short key that is safe to store and log. */
export function senderKey(address: unknown): string | null {
  if (typeof address !== 'string') return null
  const normalized = address.trim().toLowerCase()
  if (!normalized || normalized.length > 320) return null
  return createHash('sha256').update(normalized).digest('hex').slice(0, 24)
}

/** Before anything is read: the caller's address, with one bucket per intake path when the address cannot be trusted. */
export async function limitIntakeClient(headers: { get(name: string): string | null }, path: string): Promise<Response | null> {
  try {
    const subject = rateLimitSubject(headers, path)
    let result = await checkRateLimit(`rl:office-intake:client:${subject.key}`, INTAKE_PER_CLIENT_PER_MIN, MINUTE)
    if (result.allowed && subject.unresolved) result = await checkRateLimit('rl:office-intake:unresolved-ceiling', UNRESOLVED_CLIENT_CEILING_PER_MIN * 4, MINUTE)
    return result.allowed ? null : tooMany(result.resetAt)
  } catch (error) {
    return unavailable(error)
  }
}

/** Once the office is known: everything arriving at it, from anyone. */
export async function limitIntakeOffice(orgId: string): Promise<Response | null> {
  try {
    const result = await checkRateLimit(`rl:office-intake:org:${orgId}`, INTAKE_PER_OFFICE_PER_MIN, MINUTE)
    return result.allowed ? null : tooMany(result.resetAt)
  } catch (error) {
    return unavailable(error)
  }
}

/** One mailbox into one office. A payload with no sender address is only held to the office limit. */
export async function limitEmailSender(orgId: string, payload: Row): Promise<Response | null> {
  const key = senderKey(payload.fromAddress)
  if (!key) return null
  try {
    const result = await checkRateLimit(`rl:office-intake:email:${orgId}:${key}`, EMAIL_PER_SENDER_PER_HOUR, HOUR)
    return result.allowed ? null : tooMany(result.resetAt)
  } catch (error) {
    return unavailable(error)
  }
}
